import { constants, type BigIntStats } from "node:fs";
import { link, mkdir, lstat, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, parse } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
} from "baileys";
const posix = process.platform !== "win32";

// NTFS exposes ACLs instead of Unix owner/mode bits. Refuse shared data and
// ancestors that another principal can replace or change permissions on.
async function verifyWindowsDirectory(dir: string) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.SecurityIdentifier]
    $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
      'S-1-5-18', 'S-1-5-32-544',
      'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    $root = [IO.DirectoryInfo]::new($env:KAMAKURA_VERIFY_AUTH_DIR)
    function Verify($item, $private) {
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse point' }
      $acl = $item.GetAccessControl()
      $descriptor = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
      if ($null -eq $descriptor.DiscretionaryAcl) { throw 'missing access restrictions' }
      if ($acl.GetOwner($sid).Value -notin $trusted) { throw 'owner' }
      $mask = if ($private) { 0x1fffff } else { 0xd0040 }
      foreach ($ace in $acl.GetAccessRules($true, $true, $sid)) {
        if ($ace.AccessControlType -eq 'Allow' -and ($private -or !($ace.PropagationFlags -band 2)) -and
            $ace.IdentityReference.Value -notin $trusted -and ($ace.FileSystemRights.value__ -band $mask)) {
          throw 'shared access'
        }
      }
    }
    Verify $root $true
    foreach ($child in $root.EnumerateFileSystemInfos()) { Verify $child $true }
    for ($parent = $root.Parent; $parent; $parent = $parent.Parent) { Verify $parent $false }
  `;
  try {
    await promisify(execFile)(join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script], {windowsHide: true, env: {...process.env, KAMAKURA_VERIFY_AUTH_DIR: dir}});
  } catch { throw new Error("Untrusted auth ancestor"); }
}

async function processIdentity(pid: number) {
  if (process.platform !== "linux") return {};
  const [boot, stat] = await Promise.all([
    readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => ""),
    readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""),
  ]);
  return { bootId: boot.trim() || undefined, startTicks: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] };
}

export async function acquireWhatsAppLock(dir: string) {
  // SQLite's OS locks serialize stale takeover and release, including between
  // handles in this process. A crash releases the reservation automatically.
  const guard = new DatabaseSync(join(dir, "process.guard"));
  const path = join(dir, "process.lock");
  const busy = () => new Error("WhatsApp auth is already in use");
  try {
    try { guard.exec("BEGIN IMMEDIATE"); }
    catch (e) {
      if ((e as {errcode?: number}).errcode === 5) throw busy();
      throw e;
    }
    const token = randomUUID();
    const retryUntil = Date.now() + 2000;
    const owner = { pid: process.pid, token, createdAt: Date.now(), ...await processIdentity(process.pid) };
    for (;;) {
      let raw: string;
      try { raw = await readFile(path, "utf8"); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
        throw e;
      }
      let prior;
      try { prior = JSON.parse(raw); } catch { /* interrupted legacy write */ }
      const pid = prior?.pid ?? prior;
      if (Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff) {
        if (pid !== process.pid) {
          const current = await processIdentity(pid);
          if (!(current.bootId && prior.bootId && current.bootId !== prior.bootId) &&
              !(current.startTicks && prior.startTicks && current.startTicks !== String(prior.startTicks))) {
            let alive = true;
            try { process.kill(pid, 0); }
            catch (e) { alive = (e as NodeJS.ErrnoException).code !== "ESRCH"; }
            if (alive) throw busy();
          }
        }
      } else {
        const age = Math.max(0, Date.now() - (await lstat(path)).mtimeMs);
        if (age < 2000 && Date.now() < retryUntil) { await delay(Math.min(2000 - age, 100)); continue; }
      }
      await unlink(path);
      break;
    }
    const temp = join(dir, ".lock-" + token);
    const file = await open(temp, "wx", 0o600);
    const metadata = JSON.stringify(owner);
    let original: BigIntStats;
    try {
      try {
        original = await file.stat({bigint: true});
        await file.writeFile(metadata);
        await file.sync();
      } finally { await file.close(); }
      await link(temp, path);
    } finally { await unlink(temp); }
    return async () => {
      try {
        const current = await lstat(path, {bigint: true});
        if (current.dev === original.dev && current.ino === original.ino && await readFile(path, "utf8") === metadata) {
          await unlink(path);
        }
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      } finally { guard.close(); }
    };
  } catch (e) { guard.close(); throw e; }
}

/** One atomic snapshot for credentials AND keys. No swallowed corruption, no raw logs. */
export async function privateAuth(
  dir: string,
  allowNew = false,
  options: {
    onFatal?: () => void;
    fault?: (stage: "write" | "fsync" | "rename") => void;
  } = {},
) {
  // Reject symlink ancestors. Deployment must additionally keep this volume out of sandbox mounts.
  let parent = dir;
  while (parent !== parse(parent).root) {
    try {
      const st = await lstat(parent);
      if (posix && (
        ![0, process.getuid?.()].includes(st.uid) ||
        ((st.mode & 0o022) !== 0 &&
          !(parent === "/tmp" && st.uid === 0 && (st.mode & 0o1000) !== 0))
      ))
        throw new Error("Untrusted auth ancestor");
      if (st.isSymbolicLink() || !st.isDirectory())
        throw new Error("Unsafe auth directory");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    parent = dirname(parent);
  }
  const rootStat = await lstat(parse(dir).root);
  if (posix && (rootStat.uid !== 0 || (rootStat.mode & 0o022) !== 0))
    throw new Error("Untrusted root");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (posix && ((st.mode & 0o777) !== 0o700 || st.uid !== process.getuid?.()))
    throw new Error("Auth directory must be private and owned");
  if (!posix) await verifyWindowsDirectory(dir);
  const file = join(dir, "state.json");
  let keys: Record<string, unknown> = {};
  let creds = initAuthCreds();
  let tail = Promise.resolve();
  let closed = false;
  let failed = false;
  const fatalListeners = new Set<() => void>();
  let closing: Promise<void> | undefined;
  const release = await acquireWhatsAppLock(dir);
  try {
    try {
      const handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const s = await handle.stat();
        if (
          (posix && (s.mode & 0o777) !== 0o600) ||
          s.uid !== st.uid ||
          !s.isFile() ||
          s.size > 64 * 1024 * 1024
        )
          throw new Error("Unsafe auth state");
        const data = JSON.parse(
          await handle.readFile("utf8"),
          BufferJSON.reviver,
        );
        creds = data.creds;
        keys = data.keys;
        if (!creds || !keys || typeof keys !== "object")
          throw new Error("Invalid auth snapshot");
      } finally {
        await handle.close();
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" || !allowNew) throw e;
    }
  } catch (e) {
    await release();
    throw e;
  }
  const serialize = (operation: () => Promise<void>) => {
    if (closed || failed) return Promise.reject(new Error("Auth closed"));
    const next = tail.then(operation);
    tail = next;
    void next.catch(() => {
      if (!failed) {
        failed = true;
        try {
          options.onFatal?.();
        } catch {}
        for (const listener of fatalListeners) {
          try {
            listener();
          } catch {}
        }
      }
    });
    return next;
  };
  const persist = async () => {
    const temp = join(dir, ".state-" + randomUUID());
    try {
      const h = await open(temp, "wx", 0o600);
      try {
        options.fault?.("write");
        await h.writeFile(JSON.stringify({ creds, keys }, BufferJSON.replacer));
        options.fault?.("fsync");
        await h.sync();
      } finally {
        await h.close();
      }
      options.fault?.("rename");
      await rename(temp, file);
      if (!posix) return;
      const d = await open(dir, "r");
      try {
        await d.sync();
      } finally {
        await d.close();
      }
    } finally {
      await unlink(temp).catch((e) => {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      });
    }
  };
  const state: AuthenticationState = {
    creds,
    keys: {
      get: async (type, ids) => {
        if (closed || failed) throw new Error("Auth closed");
        await tail;
        const out: Record<string, SignalDataTypeMap[typeof type]> = {};
        for (const id of ids) {
          let v = keys[JSON.stringify([type, id])];
          if (v && type === "app-state-sync-key")
            v = proto.Message.AppStateSyncKeyData.fromObject(
              v as Record<string, unknown>,
            );
          if (v) out[id] = v as SignalDataTypeMap[typeof type];
        }
        return out;
      },
      set: (data: SignalDataSet) =>
        serialize(async () => {
          for (const [type, rows] of Object.entries(data))
            for (const [id, v] of Object.entries(rows ?? {})) {
              const k = JSON.stringify([type, id]);
              if (v == null) delete keys[k];
              else keys[k] = v;
            }
          await persist();
        }),
    },
  };
  return {
    state,
    subscribeFatal: (listener: () => void) => {
      fatalListeners.add(listener);
      if (failed) {
        try {
          listener();
        } catch {}
      }
      return () => {
        fatalListeners.delete(listener);
      };
    },
    saveCreds: () => serialize(persist),
    close: () => {
      if (closing) return closing;
      closed = true;
      closing = (async () => {
        try {
          await tail;
        } finally {
          await release();
        }
      })();
      return closing;
    },
  };
}
