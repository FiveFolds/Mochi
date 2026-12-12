import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface WebAuthSession {
  id: string;
  label: string;
  createdAt: number;
  expiresAt: number;
}

interface StoredWebAuth {
  sessionSecret: string;
  operatorName?: string;
  passwordHash?: { salt: string; hash: string; updatedAt: number };
  sessions: WebAuthSession[];
}

const COOKIE_NAME = 'mochi_session';
const MAX_SESSIONS = 32;
const MAX_FAILURE_ENTRIES = 1024;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export class WebAuthManager {
  private readonly filePath: string;
  private state: StoredWebAuth;
  private readonly loginFailures = new Map<string, { count: number; resetAt: number }>();

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'web-auth.json');
    this.state = this.load();
  }

  private load(): StoredWebAuth {
    try {
      if (existsSync(this.filePath)) {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredWebAuth>;
        if (parsed && typeof parsed === 'object' && typeof parsed.sessionSecret === 'string' && parsed.sessionSecret) {
          return {
            sessionSecret: parsed.sessionSecret,
            operatorName: typeof parsed.operatorName === 'string' ? parsed.operatorName : undefined,
            passwordHash:
              parsed.passwordHash &&
              typeof parsed.passwordHash.salt === 'string' &&
              typeof parsed.passwordHash.hash === 'string'
                ? parsed.passwordHash
                : undefined,
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions.slice(-MAX_SESSIONS) : [],
          };
        }
      }
    } catch {
      /* fall through to fresh state */
    }
    const fresh: StoredWebAuth = {
      sessionSecret: randomBytes(32).toString('hex'),
      sessions: [],
    };
    this.save(fresh);
    return fresh;
  }

  private save(next: StoredWebAuth = this.state): void {
    const tmpPath = `${this.filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const fd = openSync(tmpPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        writeFileSync(fd, JSON.stringify(next, null, 2), 'utf8');
      } finally {
        closeSync(fd);
      }
      renameSync(tmpPath, this.filePath);
    } catch {
      try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
      /* read-only or ephemeral test dir */
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    const before = this.state.sessions.length;
    this.state.sessions = this.state.sessions.filter((s) => s.expiresAt > now);
    if (this.state.sessions.length !== before) this.save();
  }

  public getStatus(cookieHeader: string | undefined) {
    this.pruneExpired();
    return {
      passwordConfigured: Boolean(this.state.passwordHash),
      operatorNameHint: this.state.operatorName || undefined,
      sessionCount: this.state.sessions.length,
      sessionAuthenticated: Boolean(this.verifyCookieHeader(cookieHeader)),
    };
  }

  public setOperatorName(name: string): void {
    const trimmed = name.trim().slice(0, 64);
    this.state.operatorName = trimmed || undefined;
    this.save();
  }

  public revokeAllSessions(): void {
    this.state.sessions = [];
    this.state.sessionSecret = randomBytes(32).toString('hex');
    this.save();
  }

  public setPassword(password: string): void {
    if (password.length < 6 || password.length > 256) {
      throw new Error('Password must be 6..256 characters');
    }
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(password, salt, 64).toString('hex');
    this.state.passwordHash = { salt, hash, updatedAt: Date.now() };
    this.state.sessions = [];
    this.state.sessionSecret = randomBytes(32).toString('hex');
    this.save();
  }

  public clearPassword(): void {
    delete this.state.passwordHash;
    this.state.sessions = [];
    this.state.sessionSecret = randomBytes(32).toString('hex');
    this.save();
  }

  public verifyPassword(candidate: string): boolean {
    const ph = this.state.passwordHash;
    if (!ph || !candidate) return false;
    try {
      const derived = scryptSync(candidate, ph.salt, 64);
      const stored = Buffer.from(ph.hash, 'hex');
      return derived.length === stored.length && timingSafeEqual(derived, stored);
    } catch {
      return false;
    }
  }

  public checkRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
    const now = Date.now();
    const key = ip || 'unknown';
    const entry = this.loginFailures.get(key);
    if (!entry || entry.resetAt <= now) return { allowed: true };
    if (entry.count >= 10) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
    }
    return { allowed: true };
  }

  public recordFailure(ip: string): void {
    const now = Date.now();
    const key = ip || 'unknown';
    if (this.loginFailures.size >= MAX_FAILURE_ENTRIES) {
      for (const [k, v] of this.loginFailures) {
        if (v.resetAt <= now) this.loginFailures.delete(k);
      }
      while (this.loginFailures.size >= MAX_FAILURE_ENTRIES) {
        const oldest = this.loginFailures.keys().next().value;
        if (oldest === undefined) break;
        this.loginFailures.delete(oldest);
      }
    }
    const entry = this.loginFailures.get(key);
    if (!entry || entry.resetAt <= now) {
      this.loginFailures.set(key, { count: 1, resetAt: now + 60_000 });
    } else {
      entry.count += 1;
    }
  }

  public clearFailures(ip: string): void {
    this.loginFailures.delete(ip || 'unknown');
  }

  private signSessionId(id: string, exp: number): string {
    const payload = `${id}.${exp}`;
    const sig = createHmac('sha256', this.state.sessionSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  public createSessionCookie(label: string, keepPaired: boolean, isSecure: boolean): { session: WebAuthSession; setCookie: string } {
    this.pruneExpired();
    const now = Date.now();
    const ttlMs = keepPaired ? THIRTY_DAYS_MS : TWELVE_HOURS_MS;
    const session: WebAuthSession = {
      id: randomBytes(12).toString('hex'),
      label: (label || 'Browser').slice(0, 64),
      createdAt: now,
      expiresAt: now + ttlMs,
    };
    this.state.sessions.push(session);
    if (this.state.sessions.length > MAX_SESSIONS) {
      this.state.sessions = this.state.sessions.slice(-MAX_SESSIONS);
    }
    this.save();

    const signed = this.signSessionId(session.id, session.expiresAt);
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(signed)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      ...(keepPaired ? [`Max-Age=${Math.floor(ttlMs / 1000)}`] : []),
      ...(isSecure ? ['Secure'] : []),
    ];
    return { session, setCookie: parts.join('; ') };
  }

  public verifyCookieHeader(cookieHeader: string | undefined): WebAuthSession | null {
    const raw = parseCookies(cookieHeader)[COOKIE_NAME];
    if (!raw) return null;
    const parts = raw.split('.');
    if (parts.length !== 3) return null;
    const [id, expStr, sig] = parts;
    const exp = Number(expStr);
    if (!id || !Number.isFinite(exp) || exp <= Date.now()) return null;
    const expected = this.signSessionId(id, exp).split('.')[2] || '';
    if (!sig || !safeEqual(sig, expected)) return null;
    return this.state.sessions.find((s) => s.id === id && s.expiresAt > Date.now()) || null;
  }

  public revokeCookieHeader(cookieHeader: string | undefined): string {
    const session = this.verifyCookieHeader(cookieHeader);
    if (session) {
      this.state.sessions = this.state.sessions.filter((s) => s.id !== session.id);
      this.save();
    }
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  public listSessions(): WebAuthSession[] {
    this.pruneExpired();
    return [...this.state.sessions];
  }

  public revokeSession(id: string): boolean {
    const before = this.state.sessions.length;
    this.state.sessions = this.state.sessions.filter((s) => s.id !== id);
    if (this.state.sessions.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
}
