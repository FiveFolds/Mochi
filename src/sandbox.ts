import {transferPath,workspaceReadPython,decodeWorkspaceBytes,workspaceReadRefusal,TRANSFER_MAX_BYTES} from './workspace-bytes.js';
import {parseMediaPost,type PostCaps} from './media-post.js';
import {songAudioPython,parseSongAudio,SONG_WINDOW_SECONDS,type SongAudio} from './song-audio.js';
import {instagramPostURI,youtubeVideoURI,youtubePostURI} from './video-url.js';
import {publisherMetadata,sanitizedVideoError,type PublisherMetadata} from './gemini-video.js';
import {videoArtifacts, type VideoLimits} from './video-link.js';
import {ownerId} from './owner-id.js';
import Docker from 'dockerode';
import {pack} from 'tar-stream';
import { Writable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { checkWorkspace } from './workspace.js';
import { config } from './config.js';
import { EgressGuards, networkName, TAILSCALE_UDP_PORT, tailscaleUdpPort } from './egress.js';
import { logger, errorType } from './logger.js';

/**
 * A box kept, stopped, after a security change, until someone looks. What she was told ("security change needs operator
 * reconciliation") came back to the owner as "my box is erroring", "blocked until my box is reconciled", four times
 * without a word on what to do (Nov 19). Plain, with where to look; the old wording still counts as the same lock.
 */
export const BOX_LOCKED_MESSAGE = 'Sandbox locked after a security change: no command runs until the owner looks at the server (the core log says which setting changed, event egress_guard_changed). Say that in one plain line, without guessing at anything else.';
export const BOX_LOCKED = /Sandbox locked after a security change|operator reconciliation/i;

export function instagramHelperError(output:string):void {
 let v:any;try{v=JSON.parse(output);}catch{throw new Error('Instagram helper returned invalid response');}
 if(v.ok===true)return;
 const allowed=new Set(['instagram_nonvideo_post_unsupported','instagram_rate_limited','instagram_auth_required','instagram_empty_media_response','instagram_http_forbidden','instagram_format_unavailable','instagram_extractor_unavailable','instagram_unknown_duration_protocol_unsupported','native_source_duration_unknown','timeout','transfer_limit','pixel_limit']);
 const code=allowed.has(v.error)?v.error:'instagram_extractor_unavailable';
 const explanations:Record<string,string>={
  instagram_nonvideo_post_unsupported:'Image or image-only carousel has no video; this tool did not inspect images.',
  instagram_auth_required:'Instagram explicitly requires login. No owner-scoped private cookie file configured.',
  instagram_rate_limited:'Instagram rate limited public extraction. No automatic retry.',
  instagram_empty_media_response:'Empty public metadata does not establish a login requirement.',
  instagram_http_forbidden:'HTTP 403 does not establish a login requirement.',
  native_source_duration_unknown:'Source duration could not be verified within bounded local extraction.',
 };
 const secrets=Object.entries(process.env).filter(([key])=>/KEY|TOKEN|PASSWORD|SECRET|COOKIE/i.test(key)).map(([,value])=>value??'');
 const safeMessage=typeof v.safeMessage==='string'?sanitizedVideoError(v.safeMessage,secrets).replace(/@[\w.-]+/g,'[USER]'):undefined;
 const fields={code,safeMessage,stage:typeof v.stage==='string'&&/^[a-z_]{1,80}$/.test(v.stage)?v.stage:'unknown',transferBytes:Number.isSafeInteger(v.transferBytes)&&v.transferBytes>=0?v.transferBytes:undefined};
 logger.info({event:'instagram_helper_failure',...fields},'Instagram public inspection diagnostic');
 throw Object.assign(new Error(code+'. '+(explanations[code]??'Public Instagram extraction failed within the existing media limits.')), {instagramFailure:fields});
}
type Settings = typeof config.sandbox;
const rootCaps = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETGID', 'SETUID', 'SETPCAP', 'NET_BIND_SERVICE'];
export function rootPolicy() {
  const size = process.env.SANDBOX_ROOTFS_SIZE || undefined;
  if (size && !/^[1-9][0-9]*(?:[kKmMgG])?$/.test(size)) throw new Error('Invalid SANDBOX_ROOTFS_SIZE');
  return { writable: true, size };
}
export function assertRootStorage(info: { Driver?: string; DriverStatus?: string[][] }, bounded: boolean) {
  if (bounded && (info.Driver !== 'overlay2' || !info.DriverStatus?.some(([key, value]) => key === 'Backing Filesystem' && value === 'xfs'))) {
    throw new Error('Optional root quota requires classic overlay2 on XFS with project quotas; omit SANDBOX_ROOTFS_SIZE on Docker Desktop (no hard root quota)');
  }
}
/** Safe single path component from an untrusted attachment name, keeping a short extension. */
export function inboxName(filename:string):string {
  const base=(filename.split(/[\\/]/).pop()??'').normalize('NFKC').replace(/[^A-Za-z0-9._ -]+/g,'_').replace(/\s+/g,' ').replace(/^[.\s_-]+/,'').trim();
  const ext=/\.[A-Za-z0-9]{1,8}$/.exec(base)?.[0]??'';
  const stem=base.slice(0,base.length-ext.length).slice(0,100).trim().replace(/\s+/g,'_')||'attachment';
  return stem+ext;
}
export function sandboxNetwork(instance: string) { return { name: networkName(instance) }; }
export function sandboxOptions(userId: string, settings: Settings, workspace: string, guardId: string, tailscalePort = TAILSCALE_UDP_PORT): Docker.ContainerCreateOptions {
  const root = rootPolicy();
  if (!/^[a-f0-9]{64}$/.test(guardId)) throw new Error('A verified egress guard ID is required');
  return {
    Image: settings.image, User: '0:0', WorkingDir: '/work',
    Cmd: ['bash', '/opt/kamakura/start-desktop.sh'], Env: ['HOME=/work', 'TMPDIR=/tmp', 'DISPLAY=:99', 'XAUTHORITY=/tmp/kamakura.Xauthority', `TAILSCALE_UDP_PORT=${tailscalePort}`],
    Labels: { 'kamakura.sandbox': settings.instance, 'kamakura.owner': userId },
    HostConfig: {
      Mounts: [{ Type: 'bind', Source: workspace, Target: '/work', ReadOnly: false, BindOptions: { Propagation: 'rprivate' } }],
      ReadonlyRootfs: false, Privileged: false, CapDrop: ['ALL'],
      CapAdd: rootCaps, SecurityOpt: ['no-new-privileges:true'],
      ...(root.size ? { StorageOpt: { size: root.size } } : {}),
      RestartPolicy: { Name: 'no' },
      Runtime: 'runc', DeviceRequests: [], Devices: [],
      NetworkMode: `container:${guardId}`,
      NanoCpus: Math.round(settings.cpus * 1e9), Memory: settings.memory, MemorySwap: settings.memory,
      PidsLimit: settings.pids, Init: true,
      Tmpfs: {
        '/tmp': 'rw,noexec,nosuid,nodev,size=128m,mode=1777',
        '/run': 'rw,noexec,nosuid,nodev,size=16m,mode=755',
        '/var/tmp': 'rw,noexec,nosuid,nodev,size=16m,mode=1777',
      },
      LogConfig: { Type: 'local', Config: { 'max-size': '5m', 'max-file': '1', compress: 'false' } },
      Ulimits: [{ Name: 'nofile', Soft: 1024, Hard: 1024 }],
    },
  };
}

/**
 * macOS home folders are case-insensitive: /Users/alice/projects/kamakura and /Users/alice/Projects/Kamakura are one
 * folder, but Docker records whichever spelling compose was started from. A plain string compare then
 * refused the owner's existing box ("image, policy or namespace mismatch") after core was started via
 * the lowercase path (2026-10-28). Other hosts keep the exact comparison.
 */
export function sameHostPath(a: string | undefined, b: string): boolean {
  if (a === b) return true;
  return typeof a === 'string' && a.startsWith('/Users/') && b.startsWith('/Users/') && a.toLowerCase() === b.toLowerCase();
}
/** How long a full box check vouches for inspect-only desktop resolution. */
const DESKTOP_VERIFIED_MS = 30000;
export class SandboxManager {
  private readonly docker: Docker;
  private readonly coreDocker: Docker;
  private queues = new Map<string, Promise<unknown>>();
  private creation: Promise<unknown> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private lastUsed = new Map<string, number>();
  /** Owner box id and time it last passed the full container() check. */
  private verifiedBox = new Map<string, { id: string; at: number }>();
  /** Cached soft-quota /work byte usage so back-to-back commands don't re-walk 100k files over VirtioFS every step. */
  private lastQuota = new Map<string, { bytes: number; at: number }>();
  private work = new Map<string, number>();
  private generation = new Map<string, number>();
  private lifecycleEpoch = 0;
  /** Authenticated work lease spans queued model/worker activity between tools. */
  retainWork(userId: string): () => void {
    if (!this.authorized(userId)) return () => {};
    this.generation.set(userId,(this.generation.get(userId)??0)+1);
    this.work.set(userId,(this.work.get(userId)??0)+1);
    this.lastUsed.set(userId,this.clock());
    let released=false;
    return () => {
      if(released)return;released=true;
      const count=(this.work.get(userId)??1)-1;
      if(count>0)this.work.set(userId,count);else this.work.delete(userId);
      this.lastUsed.set(userId,this.clock());
      this.generation.set(userId,(this.generation.get(userId)??0)+1);
    };
  }
  private readonly prefix: string;
  private readonly guards: EgressGuards;
  constructor(private readonly settings: Settings = config.sandbox, docker?: Docker, private readonly workspaceCheck = checkWorkspace, private readonly clock = Date.now) {
    this.docker = docker ?? new Docker({ socketPath: settings.socketPath, timeout: 15000 });
    this.coreDocker = docker ?? new Docker({ socketPath: settings.coreSocketPath, timeout: 15000 });
    this.prefix = `kamakura-${settings.instance}`;
    this.guards = new EgressGuards(this.docker, settings.instance, settings.egressImage);
  }
  authorized(userId: string): boolean {
    // Wildcards are deliberately not accepted for arbitrary shell execution.
    return ownerId(userId) && this.settings.allowed.has(userId);
  }
  private async serial<T>(userId: string, operation: () => Promise<T>, touchActivity = true): Promise<T> {
    if(touchActivity)this.generation.set(userId,(this.generation.get(userId)??0)+1);
    const previous = this.queues.get(userId) ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      if (touchActivity) this.lastUsed.set(userId, this.clock());
      try { return await operation(); }
      finally { if (touchActivity) this.lastUsed.set(userId, this.clock()); }
    });
    this.queues.set(userId, task);
    try { return await task; } finally { if (this.queues.get(userId) === task) this.queues.delete(userId); }
  }
  private fingerprint(userId: string, guardIdentity: string): string {
    const { allowed: _allowed, idleMs: _idleMs, stopIdleMs: _stopIdleMs, ...settings } = this.settings;
    return createHash('sha256').update('sandbox-runtime-v7-root-desktop-nnp').update(guardIdentity).update(JSON.stringify(rootPolicy())).update(JSON.stringify(settings)).digest('hex');
  }
  private async container(userId: string): Promise<Docker.Container> {
    // Serialize owner creation to avoid overlapping lifecycle operations.
    const create = this.creation.catch(() => undefined).then(async () => {
      const root = rootPolicy();
      const runtime = await this.docker.info();
      assertRootStorage(runtime, Boolean(root.size));
      let hostRoot = this.settings.root;
      if (this.settings.rootView) {
        // Docker resolves Compose's relative host path. Never guess /app on host.
        const core = await this.coreDocker.getContainer(hostname()).inspect();
        const mount = core.Mounts?.find(m => m.Type === 'bind' && m.Destination === this.settings.rootView);
        if (!mount?.Source?.startsWith('/')) throw new Error('Core sandbox root bind mount is missing');
        hostRoot = mount.Source;
      }
      const core = this.coreDocker.getContainer(hostname());
      const coreIps = await this.guards.network(core);
      const checked = await this.workspaceCheck(this.settings.rootView ?? hostRoot, userId, this.settings.disk, this.settings.allowSoftQuota);
      const workspace = join(hostRoot, userId);
      const name = `${this.prefix}-u${userId}`;
      const existing = this.docker.getContainer(name);
      const removeOwner = async () => {
        try {
          const info = await existing.inspect();
          if (info.Config.Labels?.['kamakura.sandbox'] !== this.settings.instance || info.Config.Labels?.['kamakura.owner'] !== userId) throw new Error('Sandbox name collision');
          if(info.State.Running) await existing.stop();
          throw new Error(BOX_LOCKED_MESSAGE);
        } catch (error) { if ((error as { statusCode?: number }).statusCode !== 404) throw error; }
      };
      const tailscalePort = tailscaleUdpPort(userId, this.settings.allowed);
      const guard = await this.guards.ready(userId, coreIps, removeOwner, tailscalePort);
      const guardInfo = await guard.container.inspect();
      const guardId = guardInfo.Id;
      const guardNamespace = guard.namespace;
      const verifiedNamespace = async (container: Docker.Container) => {
        // A busy box (Chromium) can miss the 3 s probe; that is no answer, not a different namespace,
        // and stopping the box over it killed the owner's desktop. Only a real answer decides.
        for (const ms of [3000, 10000]) {
          try { const found = await this.processNetworkNamespace(container, ms); if (found !== undefined) return found === guardNamespace; }
          catch { /* retried once, then treated as unverified */ }
        }
        return false;
      };
      const fingerprint = this.fingerprint(userId, guard.identity);
      const {allowed: _allowed, stopIdleMs: _stopIdleMs, ...legacySettings} = this.settings;
      const legacyFingerprint = (identity:string, idleMs:number) => createHash('sha256').update('sandbox-runtime-v7-root-desktop-nnp').update(identity).update(JSON.stringify(rootPolicy())).update(JSON.stringify({...legacySettings,idleMs})).digest('hex');
      const accepted = new Set([fingerprint,
        legacyFingerprint(guard.identity, this.settings.idleMs),
        legacyFingerprint(guard.identity, 1800000),
        ...(guard.legacyIdentity ? [legacyFingerprint(guard.legacyIdentity,this.settings.idleMs),legacyFingerprint(guard.legacyIdentity,1800000)] : [])]);
      // A rebuilt tag must not leave old containers without current helpers.
      const image = await this.docker.getImage(this.settings.image).inspect();
      try {
        const info = await existing.inspect();
        if (info.Config.Labels?.['kamakura.sandbox'] !== this.settings.instance || info.Config.Labels?.['kamakura.owner'] !== userId) throw new Error('Sandbox name collision');
        if (info.Image === image.Id && accepted.has(info.Config.Labels?.['kamakura.config'] ?? '') && info.HostConfig.NetworkMode === `container:${guardId}` && info.Mounts?.some(m => m.Type === 'bind' && sameHostPath(m.Source, workspace) && m.Destination === '/work')) {
          if (info.State.Paused) {
            await existing.unpause();
            info.State.Paused = false; info.State.Running = true;
            if (await verifiedNamespace(existing)) return existing;
          } else if (!info.State.Running) {
            await existing.start();
            info.State.Running = true;
            if (await verifiedNamespace(existing)) return existing;
          } else if (await verifiedNamespace(existing)) return existing;
        }
        if(info.State.Running) await existing.stop();
        throw new Error('Existing owner box retained; image, policy or namespace mismatch');
      } catch (error) { if ((error as { statusCode?: number }).statusCode !== 404) throw error; }
      // Image must be prebuilt/pulled by the operator, never selected by the model.
      await this.docker.getImage(this.settings.image).inspect();
      const opts = sandboxOptions(userId, this.settings, workspace, guardId, tailscalePort);
      opts.Env!.push(`KAMAKURA_DESKTOP_PASSWORD=${randomBytes(32).toString('hex')}`);
      opts.name = name;
      opts.Labels!['kamakura.config'] = fingerprint;
      opts.Labels!['kamakura.quota'] = checked.hard ? 'loopback-ext4' : 'soft';
      const container = await this.docker.createContainer(opts);
      await container.start();
      if (!await verifiedNamespace(container)) {
        await container.stop();
        throw new Error('Owner did not join the verified firewall namespace');
      }
      return container;
    });
    this.creation = create;
    // Every caller of container() gets a box that just passed the full guard/namespace/image check.
    void create.then(container => this.verifiedBox.set(userId, { id: container.id, at: this.clock() }), () => this.verifiedBox.delete(userId));
    return create;
  }
  /**
   * Fast path for consecutive commands inside a worker: within DESKTOP_VERIFIED_MS (30s) of a full container() check,
   * confirm by inspect-only that the exact verified container and its egress guard are still running and unpaused,
   * avoiding two extra python3 netns execs and ~10 Docker API round-trips per step. Any mismatch falls back to container().
   */
  private async fastContainer(userId: string): Promise<Docker.Container> {
    const recent = this.verifiedBox.get(userId);
    if (recent && this.clock() - recent.at < DESKTOP_VERIFIED_MS) {
      try {
        const box = this.docker.getContainer(recent.id);
        const info = await box.inspect();
        const mode = info.HostConfig.NetworkMode;
        if (info.State.Running && !info.State.Paused && info.Config.Labels?.['kamakura.owner'] === userId && info.Config.Labels?.['kamakura.sandbox'] === this.settings.instance && mode?.startsWith('container:')) {
          const guard = await this.docker.getContainer(mode.slice('container:'.length)).inspect();
          if (guard.State.Running) return box;
        }
      } catch { /* fall back to the full container() check */ }
      this.verifiedBox.delete(userId);
    }
    return this.container(userId);
  }
  private async processNetworkNamespace(container: Docker.Container, ms = 3000): Promise<string | undefined> {
    const result = await this.execute(container, '', 128,
      ['python3', '-I', '-c', 'import os; print(os.readlink("/proc/self/ns/net"))'], ms);
    if (result.exitCode !== 0 || result.timedOut || result.truncated) return undefined;
    const namespace = result.output.trim();
    return /^net:\[\d+\]$/.test(namespace) ? namespace : undefined;
  }
  private async execute(container: Docker.Container, command: string, maxOutput = this.settings.maxOutput, argv?: string[], commandMs = this.settings.commandMs): Promise<{ output: string; exitCode: number | null; timedOut: boolean; truncated: boolean }> {
    const exec = await container.exec({ Cmd: ['timeout', '--signal=TERM', '--kill-after=2s', `${Math.ceil(commandMs / 1000)}s`, ...(argv ?? ['bash', '-lc', command])],
      AttachStdout: true, AttachStderr: true, AttachStdin: false, Tty: false, User: '0:0', WorkingDir: '/work' });
    const stream = await exec.start({ hijack: true, stdin: false });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let truncated = false;
    const sink = new Writable({ write: (chunk: Buffer, _encoding, done) => {
      const remaining = maxOutput - bytes;
      if (chunk.length > remaining) truncated = true;
      if (remaining > 0) { const part = chunk.subarray(0, remaining); chunks.push(part); bytes += part.length; }
      done();
    } });
    this.docker.modem.demuxStream(stream, sink, sink);
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const ended = new Promise<void>((resolve, reject) => { stream.once('end', resolve); stream.once('close', resolve); stream.once('error', reject); });
    try {
      await Promise.race([ended, new Promise<void>(resolve => {
        timer = setTimeout(() => { timedOut = true; resolve(); }, commandMs + 3000);
      })]);
    } finally { clearTimeout(timer); }
    // Killing the whole container on timeout also kills children that escape `timeout`.
    if (timedOut) { try { await container.kill(); } finally { stream.destroy(); } }
    const state = await exec.inspect();
    if (state.ExitCode === 124 || state.ExitCode === 137) {
      timedOut = true;
      await container.kill().catch(error => { if (![404, 409].includes((error as { statusCode: number }).statusCode)) throw error; });
    }
    return { output: Buffer.concat(chunks).toString('utf8') + (truncated ? '\n[output truncated]' : ''), exitCode: state.ExitCode ?? null, timedOut, truncated };
  }
  async run(userId: string, command: string) {
    if (!this.authorized(userId)) throw new Error('This Telegram user is not authorized to run commands');
    if (!command.trim() || command.length > 8000 || command.includes('\0')) throw new Error('Command must be 1-8000 characters without NUL');
    return this.serial(userId, async () => {
      this.lastUsed.set(userId, this.clock());
      const container = await this.fastContainer(userId);
      try {
        if (this.settings.allowSoftQuota) {
          const cached = this.lastQuota.get(userId);
          const fresh = cached && this.clock() - cached.at < DESKTOP_VERIFIED_MS && cached.bytes < this.settings.disk * 0.9;
          if (!fresh) {
            const usage = await this.execute(container, 'du -s -B1 /work');
            // GNU `du` exits 1 if a transient temp/part file vanished mid-scan, while still printing the total for /work.
            const bytes = Number(usage.output.match(/^\s*(\d+)\s+\/work\b/m)?.[1] ?? usage.output.match(/^\s*(\d+)/)?.[1]);
            if ((usage.exitCode !== 0 && usage.exitCode !== 1) || !Number.isFinite(bytes)) throw new Error('Cannot check workspace usage');
            this.lastQuota.set(userId, { bytes, at: this.clock() });
            if (bytes >= this.settings.disk) throw new Error('Workspace soft disk limit reached; operator must clean it up');
          }
        }
        const result = await this.execute(container, command);
        if (result.timedOut) { this.verifiedBox.delete(userId); this.lastQuota.delete(userId); }
        return { ...result, workspace: '/work', diskLimit: this.settings.disk, quota: this.settings.allowSoftQuota ? 'soft fallback enabled; can exceed limit on unmounted directories' : 'hard, fixed-size ext4 filesystem' };
      } finally { this.lastUsed.set(userId, this.clock()); }
    });
  }
  async changedWorkspaceFiles(userId:string,started:number):Promise<string[]>{
    if(!this.authorized(userId)||!Number.isSafeInteger(started)||this.clock()-started>120000)return [];
    return this.serial(userId,async()=>{
      const container=await this.fastContainer(userId),info=await container.inspect();
      if(info.Config.Labels?.['kamakura.owner']!==userId)throw new Error('Workspace owner mismatch');
      const code=String.raw`
import os,sys,json,stat,time
start=int(sys.argv[1])*1000000
files=[];visited=0
for root,dirs,names in os.walk('/work',followlinks=False):
 dirs[:]=[d for d in dirs if not d.startswith('.') and not os.path.islink(os.path.join(root,d))]
 if root.count('/')>5:dirs[:]=[]
 visited+=len(dirs)+len(names)
 if visited>256:break
 for name in names[:64]:
  path=os.path.join(root,name)
  try:
   s=os.lstat(path)
   if stat.S_ISREG(s.st_mode) and s.st_mtime_ns>=start and s.st_ctime_ns>=start and 0<s.st_size<=8388608:
    files.append(os.path.relpath(path,'/work'))
    if len(files)>=4:break
  except OSError:pass
 if len(files)>=4:break
print(json.dumps(files))
`;
      const r=await this.execute(container,'',2048,['python3','-I','-c',code,String(started)],5000);
      if(r.exitCode!==0||r.truncated||r.timedOut)return [];
      const v=JSON.parse(r.output);return Array.isArray(v)?v.filter((p:unknown)=>typeof p==='string').slice(0,4):[];
    });
  }
  async workspaceBytes(userId:string,input:string,limit=TRANSFER_MAX_BYTES) {
    if(!this.authorized(userId))throw new Error('Workspace owner unavailable');
    const path=transferPath(input),cap=Math.min(TRANSFER_MAX_BYTES,config.maxMediaBytes,limit);
    if(!Number.isSafeInteger(cap)||cap<1)throw new Error('Transfer cap unavailable');
    return this.serial(userId,async()=>{
      const container=await this.fastContainer(userId);const info=await container.inspect();
      if(info.Config.Labels?.['kamakura.owner']!==userId)throw new Error('Workspace owner mismatch');
      const result=await this.execute(container,'',Math.ceil(cap/3)*4+2048,['python3','-I','-c',workspaceReadPython,path,String(cap)],30000);
      if(result.timedOut)throw new Error('Reading the file timed out while the sandbox was busy. Try send_file once more; do not start a worker for it');
      if(result.exitCode!==0||result.truncated)throw new Error(workspaceReadRefusal(result.output,cap)||'Workspace file read failed');
      return decodeWorkspaceBytes(result.output,path,info.Id,cap);
    });
  }

  /** Owner document attachment into /work/inbox under a fresh unique name. Untrusted content, box-local only. */
  async saveInboxFile(userId:string,filename:string,data:Buffer):Promise<string> {
    if(!this.authorized(userId)||!data.length||data.length>config.maxMediaBytes)throw new Error('Inbox file unavailable or over limit');
    const name=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomBytes(3).toString('hex')+'-'+inboxName(filename);
    return this.serial(userId,async()=>{
      const container=await this.fastContainer(userId);
      const archive=pack(); const done=container.putArchive(archive as unknown as NodeJS.ReadableStream,{path:'/work'});
      archive.entry({name:'inbox/',type:'directory',mode:0o700});
      archive.entry({name:'inbox/'+name,size:data.length,mode:0o600,type:'file'},data);archive.finalize();
      await done;
      return '/work/inbox/'+name;
    });
  }
  async stageVideoUpload(userId:string,data:Buffer) {
    if(!this.authorized(userId)||!data.length||data.length>Math.min(config.maxMediaBytes,32*1024*1024))throw new Error('Video upload unavailable or over limit');
    return this.serial(userId,async()=>{
      const container=await this.container(userId),id=randomBytes(24).toString('hex'),name='kamakura-upload-'+id+'.bin';
      // The box's /tmp is a tmpfs, and the archive API writes beneath a tmpfs mount, so a file put straight into /tmp was
      // invisible inside the box and every uploaded video failed (Nov 8). Stage it in /work, then move it from inside.
      const archive=pack(); const done=container.putArchive(archive as unknown as NodeJS.ReadableStream,{path:'/work'});
      archive.entry({name:'.kamakura-staging/',type:'directory',mode:0o700});
      archive.entry({name:'.kamakura-staging/'+name,size:data.length,mode:0o400,type:'file'},data);archive.finalize();
      await done;
      const moved=await this.execute(container,'',4096,['/bin/mv','-f','/work/.kamakura-staging/'+name,'/tmp/'+name],30000);
      if(moved.timedOut||moved.exitCode!==0){await this.execute(container,'',4096,['/bin/rm','-f','/work/.kamakura-staging/'+name],10000).catch(()=>{});throw new Error('Video upload staging failed');}
      return {id,sha256:createHash('sha256').update(data).digest('hex'),bytes:data.length};
    });
  }
  async removeVideoUpload(userId:string,id:string) {
    if(!this.authorized(userId)||!/^[a-f0-9]{48}$/.test(id))return;
    return this.serial(userId,async()=>{const c=this.docker.getContainer(this.prefix+'-u'+userId);try{await c.inspect();}catch{return;}await this.execute(c,'',1024,['/usr/bin/python3','-I','-c',"import os,sys; p='/tmp/kamakura-upload-'+sys.argv[1]+'.bin'; os.unlink(p) if os.path.lexists(p) else None",id]);});
  }
  async inspectInstagramPost(userId:string,url:string,caps:PostCaps) {
    if(!this.authorized(userId)||!(youtubePostURI(url)??instagramPostURI(url)))throw new Error('Public post owner/URL unavailable');
    return this.serial(userId,async()=>{
      const container=await this.container(userId);
      const bounded={...caps,timeout:Math.min(caps.timeout,Math.max(3,Math.floor(this.settings.commandMs/1000)-2))};
      const payload=Buffer.from(JSON.stringify({url,caps:bounded})).toString('base64');
      const result=await this.execute(container,'',12*1024*1024,['env','-i','HOME=/tmp','PATH=/opt/desktop-venv/bin:/usr/bin:/bin','PYTHONNOUSERSITE=1','YTDLP_NO_PLUGINS=1','/opt/desktop-venv/bin/python','-I','/opt/kamakura/instagram-post.py',payload]);
      if(result.timedOut||result.truncated||result.exitCode!==0)throw new Error('Public media post helper limit');
      return parseMediaPost(result.output,bounded);
    });
  }
  async inspectVideo(userId: string, url: string, limits: VideoLimits, upload?:{id:string;sha256:string;bytes:number}) {
    if (!this.authorized(userId)) throw new Error('Video owner is not authorized');
    return this.serial(userId, async () => {
      this.lastUsed.set(userId, this.clock());
      const container = await this.container(userId);
      // Never copy arbitrary paths or mount credentials. Only helper-generated bounded JSON.
      const bounded = {...limits, timeout: Math.min(limits.timeout, Math.max(3, Math.floor(this.settings.commandMs/1000)-2))};
      const payload = Buffer.from(JSON.stringify({...bounded,...(upload?{upload}: {url})})).toString('base64');
      try {
        const result = await this.execute(container, '', 9*1024*1024, [
          'env','-i','HOME=/tmp','PATH=/opt/desktop-venv/bin:/usr/bin:/bin','PYTHONNOUSERSITE=1','YTDLP_NO_PLUGINS=1',
          '/opt/desktop-venv/bin/python','-I','/opt/kamakura/video-link.py',payload]);
        if(result.timedOut||result.truncated||result.exitCode!==0)throw new Error('Video helper unavailable or exceeded limits');
        if(instagramPostURI(url))instagramHelperError(result.output);
        return videoArtifacts(result.output,instagramPostURI(url)&&bounded.overview?{...bounded,overview:false}:bounded);
      } finally {this.lastUsed.set(userId,this.clock());}
    });
  }
  async nativeVideoMetadata(userId:string,url:string):Promise<number> {return (await this.nativeVideoPublisherMetadata(userId,url)).duration;}
  async nativeVideoPublisherMetadata(userId:string,url:string):Promise<PublisherMetadata> {
    if(!this.authorized(userId))throw new Error('Video owner is not authorized');
    return this.serial(userId,async()=>{
      const container=await this.container(userId);
      const payload=Buffer.from(JSON.stringify({url,nativeMetadata:true,seconds:1,frames:1,bytes:2097152,timeout:20})).toString('base64');
      const r=await this.execute(container,'',32768,['env','-i','HOME=/tmp','PATH=/opt/desktop-venv/bin:/usr/bin:/bin','PYTHONNOUSERSITE=1','YTDLP_NO_PLUGINS=1','/opt/desktop-venv/bin/python','-I','/opt/kamakura/video-link.py',payload],20000);
      let v:any;try{v=JSON.parse(r.output);}catch{throw new Error('Native duration unavailable');}
      if(r.timedOut||r.truncated||r.exitCode!==0||v.ok!==true||!Number.isFinite(v.duration)||v.duration<=0||v.videoDownloadBytes!==0)throw Object.assign(new Error('Native duration unavailable'),{metadataCode:typeof v.error==='string'&&/^[a-z_]{1,80}$/.test(v.error)?v.error:'helper_unavailable'});
      if(typeof v.title!=='string'||typeof v.channel!=='string'||typeof v.description!=='string'||v.title.length>1000||v.channel.length>300||v.description.length>4000)throw new Error('Invalid publisher metadata');
      return publisherMetadata(v,youtubeVideoURI(url)??url);
    });
  }
  async nativeVideoClip(userId:string,url:string,limits:VideoLimits,upload?:{id:string;sha256:string;bytes:number}) {
    if(!this.authorized(userId))throw new Error('Video owner is not authorized');
    return this.serial(userId,async()=>{
      const container=await this.container(userId);
      const bounded={...limits,timeout:Math.min(limits.timeout,60)};
      const payload=Buffer.from(JSON.stringify({...bounded,nativeClip:true,...(upload?{upload}:{url})})).toString('base64');
      const r=await this.execute(container,'',12*1024*1024,['env','-i','HOME=/tmp','PATH=/opt/desktop-venv/bin:/usr/bin:/bin','PYTHONNOUSERSITE=1','YTDLP_NO_PLUGINS=1','/opt/desktop-venv/bin/python','-I','/opt/kamakura/video-link.py',payload],bounded.timeout*1000);
      if(r.timedOut||r.truncated||r.exitCode!==0)throw new Error('Video clip helper unavailable');
      let v:any;try{v=JSON.parse(r.output);}catch{throw new Error('Invalid native clip');}
      if(v.ok!==true){
        if(instagramPostURI(url))instagramHelperError(r.output);
        const code=typeof v.error==='string'&&/^native_[a-z_]+$/.test(v.error)?v.error:'unavailable_or_cap';
        const safe={sourceDuration:v.sourceDuration,requestedCoverage:v.requestedCoverage,processedCap:v.processedCap,minimumProcessedSeconds:v.minimumProcessedSeconds};
        const detail=JSON.stringify(safe);
        const transferred=Number.isInteger(v.transferBytes)&&v.transferBytes>=0&&v.transferBytes<=limits.bytes?v.transferBytes:limits.bytes;
        throw Object.assign(new Error('Native clip blocked: '+code+' '+detail),{nativeTransferBytes:transferred});
      }
      if(v.mime!=='video/mp4'||typeof v.clip!=='string'||v.clip.length>11200000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v.clip))throw new Error('Invalid native clip');
      const data=Buffer.from(v.clip,'base64');
      if(!data.length||data.length>Math.min(limits.bytes,8*1024*1024)||data.toString('ascii',4,8)!=='ftyp'||v.start!==(limits.nativeConfig&&!limits.nativeConfig.explicitRange?0:limits.start)||((!limits.nativeConfig||limits.nativeConfig.explicitRange)&&v.end!==limits.start!+limits.seconds)||v.fingerprint!==createHash('sha256').update(data).digest('hex')||!Number.isInteger(v.transferBytes)||v.transferBytes<0||v.transferBytes>limits.bytes||!Number.isFinite(v.processedSeconds)||v.processedSeconds<limits.seconds||v.processedSeconds>(limits.processedCap??60))throw new Error('Native clip budget/coverage failure');
      if(limits.nativeConfig){
        const c=limits.nativeConfig;
        if(v.mode!==(v.sourceDuration<c.maxShort?'static':'agentic')||v.pipelineVersion!==c.version||v.codec!=='h264'||!Number.isFinite(v.sourceDuration)||v.sourceDuration<=0||!Number.isFinite(v.end)||v.end<=v.start||v.end>v.sourceDuration+0.05||v.end-v.start>(v.sourceDuration<c.maxShort?c.maxShort:(c.maxLong??c.maxShort))||v.fps!==c.fps||![v.width,v.height].every(n=>Number.isInteger(n)&&n>0&&n<=c.dimension)||v.frameCount!==Math.ceil((v.end-v.start)*c.fps-0.00001)||!Number.isFinite(v.encodedDuration)||v.encodedDuration<v.end-v.start-0.15||v.encodedDuration>v.end-v.start+1/c.fps+0.15||!/^([a-f0-9]{64})$/.test(v.sourceFingerprint)||typeof v.fullSource!=='boolean'||(!c.explicitRange&&(!v.fullSource||v.end!==v.sourceDuration)))throw new Error('Native clip verified coverage failure');
      }
      return {mode:v.mode as 'static'|'agentic',sourceDuration:v.sourceDuration as number,fullSource:v.fullSource as boolean,fps:v.fps as number,width:v.width as number,height:v.height as number,frameCount:v.frameCount as number,encodedDuration:v.encodedDuration as number,codec:v.codec as string,pipelineVersion:v.pipelineVersion as string,sourceFingerprint:v.sourceFingerprint as string,data,mime:'video/mp4' as const,start:v.start as number,end:v.end as number,transferBytes:v.transferBytes as number,processedSeconds:v.processedSeconds as number,fingerprint:v.fingerprint as string};
    });
  }
  /** Audio windows for song recognition, from a public link (yt-dlp in the box) or a file in /work. */
  async songAudio(userId:string,source:{url:string}|{path:string},start?:number):Promise<SongAudio> {
    if(!this.authorized(userId))throw new Error('Song recognition owner is not authorized');
    return this.serial(userId,async()=>{
      this.lastUsed.set(userId,this.clock());
      const container=await this.container(userId);
      try {
        const payload=Buffer.from(JSON.stringify({...source,window:SONG_WINDOW_SECONDS,downloadSeconds:60,...(start===undefined?{}:{start})})).toString('base64');
        const r=await this.execute(container,'',3*1024*1024,['env','-i','HOME=/tmp','PATH=/opt/desktop-venv/bin:/usr/bin:/bin','PYTHONNOUSERSITE=1','YTDLP_NO_PLUGINS=1','/usr/bin/python3','-I','-W','ignore','-c',songAudioPython,payload],110000);
        if(r.timedOut)throw new Error('Fetching the audio took too long');
        if(r.truncated)throw new Error('Song audio helper output exceeded its limit');
        return parseSongAudio(r.output);
      } finally {this.lastUsed.set(userId,this.clock());}
    });
  }
  async execPython(userId: string, code: string): Promise<{ text: string; images: string[] }> {
    if (!this.authorized(userId)) throw new Error('This Telegram user is not authorized for computer use');
    if (!code.trim() || code.length > 8000 || code.includes('\0')) throw new Error('Code must be 1-8000 characters without NUL');
    return this.serial(userId, async () => {
      this.lastUsed.set(userId, this.clock());
      const container = await this.fastContainer(userId);
      try {
        const request = Buffer.from(JSON.stringify({ code })).toString('base64');
        const result = await this.execute(container, `/opt/desktop-venv/bin/python /opt/kamakura/desktop-client.py '${request}'`, 6 * 1024 * 1024);
        if (result.timedOut) { this.verifiedBox.delete(userId); this.lastQuota.delete(userId); return { text: 'Desktop execution timed out; container killed, Python session reset on next call.', images: [] }; }
        if (result.exitCode !== 0 || result.truncated) return { text: result.output.slice(0, this.settings.maxOutput), images: [] };
        const parsed: unknown = JSON.parse(result.output);
        if (!parsed || typeof parsed !== 'object') throw new Error('Invalid desktop output');
        const response = parsed as { text?: unknown; images?: unknown };
        if (typeof response.text !== 'string' || !Array.isArray(response.images) || response.images.length > 2 || response.images.some(i => typeof i !== 'string' || i.length > 3 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(i))) throw new Error('Invalid desktop output');
        return { text: response.text.slice(0, this.settings.maxOutput), images: response.images as string[] };
      } finally { this.lastUsed.set(userId, this.clock()); }
    });
  }
  /**
   * The desktop page makes ~60 requests (noVNC modules, icons, websocket). Running the full lifecycle
   * check for each, serialized behind worker commands, took 30+ s and any hiccup denied the page.
   * Within DESKTOP_VERIFIED_MS of a full check, inspect-only resolution confirms the same running,
   * owner-labelled, guard-attached container; otherwise the full check runs as before.
   */
  async desktopTarget(userId: string): Promise<{ url: string; authorization: string; containerId: string }> {
    if (!this.authorized(userId)) throw new Error('Desktop owner is not authorized');
    const recent = this.verifiedBox.get(userId);
    if (recent && this.clock() - recent.at < DESKTOP_VERIFIED_MS) {
      try {
        const target = await this.desktopTargetOf(userId, this.docker.getContainer(recent.id), true);
        this.lastUsed.set(userId, this.clock());
        return target;
      } catch { /* fall back to the full check */ }
    }
    return this.serial(userId, async () => {
      this.lastUsed.set(userId, this.clock());
      return this.desktopTargetOf(userId, await this.container(userId), false);
    });
  }
  private async desktopTargetOf(userId: string, container: Docker.Container, quick: boolean): Promise<{ url: string; authorization: string; containerId: string }> {
    const info = await container.inspect();
    if (quick && (!info.State.Running || info.State.Paused || info.Config.Labels?.['kamakura.owner'] !== userId || info.Config.Labels?.['kamakura.sandbox'] !== this.settings.instance)) throw new Error('Desktop box needs a full check');
    const mode = info.HostConfig.NetworkMode;
    if (!mode?.startsWith('container:')) throw new Error('Desktop is not attached to an egress guard');
    const guard = await this.docker.getContainer(mode.slice('container:'.length)).inspect();
    if (quick && !guard.State.Running) throw new Error('Desktop guard needs a full check');
    const ip = guard.NetworkSettings.Networks?.[sandboxNetwork(this.settings.instance).name]?.IPAddress;
    // Docker normally guarantees k=v, but an entry without "=" (or an empty name) must not be
    // parsed as a credential: skip it and keep values that themselves contain "=".
    let password: string | undefined;
    for (const entry of info.Config.Env ?? []) {
      const eq = entry.indexOf('=');
      if (eq > 0 && entry.slice(0, eq) === 'KAMAKURA_DESKTOP_PASSWORD') { password = entry.slice(eq + 1); break; }
    }
    if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !password || !/^[a-f0-9]{64}$/.test(password)) throw new Error('Desktop network or authentication unavailable');
    return { url: `http://${ip}:6080`, authorization: `Basic ${Buffer.from(`kamakura:${password}`).toString('base64')}`, containerId: info.Id };
  }
  start(): void {
    if (!this.settings.allowed.size) return;
    if (this.settings.allowSoftQuota) logger.warn('SOFT QUOTA FALLBACK: workspace writes can exceed SANDBOX_DISK and fill the host disk');
    logger.info('Hard-quota bind mounts require pre-provisioned ext4 loopback mountpoints on the Linux Docker host; missing mounts fail closed');
    this.timer = setInterval(() => void this.cleanup().catch(error => logger.warn({ err: errorType(error) }, 'sandbox cleanup failed')), 60000);
    this.timer.unref();
    void this.cleanup().catch(error => logger.warn({ err: errorType(error) }, 'sandbox cleanup failed'));
  }
  async cleanup(): Promise<void> {
    const epoch=this.lifecycleEpoch;
    const containers=await this.docker.listContainers({all:true,filters:JSON.stringify({label:[`kamakura.sandbox=${this.settings.instance}`]})});
    if(epoch!==this.lifecycleEpoch)return;
    for(const item of containers){
      const user=item.Labels['kamakura.owner'];
      if(!user||this.queues.has(user)||this.work.has(user))continue;
      const now=this.clock(),stored=this.lastUsed.get(user);
      if(stored===undefined||stored>now){this.lastUsed.set(user,now);continue;}
      const expectedGeneration=this.generation.get(user)??0;
      const stage=(): 'stop'|'pause'|undefined => {
        if(epoch!==this.lifecycleEpoch||this.work.has(user)||(this.generation.get(user)??0)!==expectedGeneration)return;
        const elapsed=Math.max(0,this.clock()-(this.lastUsed.get(user)??this.clock()));
        if(!this.authorized(user)||(this.settings.stopIdleMs>0&&elapsed>=this.settings.stopIdleMs))return 'stop';
        if(this.settings.idleMs>0&&elapsed>=this.settings.idleMs)return 'pause';
      };
      if(!stage())continue;
      await this.serial(user,async()=>{
        if(!stage())return;
        const container=this.docker.getContainer(item.Id);
        let info=await container.inspect();
        const owned=()=>info.Id===item.Id&&info.Config.Labels?.['kamakura.sandbox']===this.settings.instance&&info.Config.Labels?.['kamakura.owner']===user;
        const action=stage();
        if(!owned()||!action)return;
        if(action==='stop'){
          if(!info.State.Running)return;
          // Docker can stop a paused container directly. Never unpause from a timer.
          this.verifiedBox.delete(user);this.lastQuota.delete(user);
          await container.stop();
          info=await container.inspect();
          if(!owned()||info.State.Running||info.State.Paused)throw new Error('Idle stop did not leave the owned container stopped');
        }else if(info.State.Running&&!info.State.Paused){
          this.verifiedBox.delete(user);this.lastQuota.delete(user);
          await container.pause();
        }
      },false);
    }
  }
  stop(): void { this.lifecycleEpoch++; clearInterval(this.timer); }
}
export const sandboxes = new SandboxManager();
