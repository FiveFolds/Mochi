import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { RouteContext, RouteHandler } from './types.js';
import { HttpError } from './types.js';
import { FactsStore } from '../facts.js';
import { LessonsStore, unsafeLesson, lessonKinds, type Lesson } from '../learning.js';
import { SelfLessonStore } from '../self-improve.js';
import { ProfileStore } from '../owner-profile.js';
import { ProceduresStore } from '../procedures.js';
import { HabitsStore } from '../habits.js';
import { storageBackend, sqlite, rows as sqliteRows } from '../sqlite.js';
import { namespace, hash, collection } from '../mongo.js';
import { redactCredentials } from '../credentials.js';

interface HindsightConfig {
  serverMode?: string;
  apiUrl?: string;
  apiToken?: string;
  bankId?: string;
}

function readHindsightConfig(): HindsightConfig {
  const path = process.env.HINDSIGHT_CONFIG || join(homedir(), '.hindsight', 'coding-agent.json');
  try {
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

let hindsightCache: { at: number; value: Record<string, unknown> } | null = null;

async function fetchHindsightStatus(): Promise<Record<string, unknown>> {
  if (hindsightCache && Date.now() - hindsightCache.at < 15000) {
    return hindsightCache.value;
  }
  const cfg = readHindsightConfig();
  const apiUrl = (process.env.HINDSIGHT_API_URL || cfg.apiUrl || '').replace(/\/$/, '');
  const apiToken = process.env.HINDSIGHT_API_TOKEN || cfg.apiToken || '';
  const bankId = cfg.bankId || 'coding-agent::Mochi';
  if (!apiUrl) {
    return { configured: false, connected: false, bankId, pages: [], documentCount: 0 };
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
  try {
    const bankBase = `${apiUrl}/v1/default/banks/${encodeURIComponent(bankId)}`;
    const [treeRes, docsRes] = await Promise.all([
      fetch(`${bankBase}/knowledge-base/tree`, { headers, signal: AbortSignal.timeout(2000) }).catch(() => null),
      fetch(`${bankBase}/documents?limit=25`, { headers, signal: AbortSignal.timeout(2000) }).catch(() => null),
    ]);
    const pages: Array<{ id: string; name: string; folder?: string; description?: string; updatedAt?: string }> = [];
    if (treeRes && treeRes.ok) {
      const tree = (await treeRes.json().catch(() => ({}))) as { roots?: any[] };
      const walk = (nodes: any[], folder?: string) => {
        for (const n of nodes || []) {
          if (!n || typeof n !== 'object') continue;
          if (n.kind === 'page' && n.id && n.name) {
            pages.push({
              id: String(n.id),
              name: String(n.name),
              ...(folder ? { folder } : {}),
              ...(n.description ? { description: String(n.description).slice(0, 240) } : {}),
              ...(n.timestamp ? { updatedAt: String(n.timestamp) } : {}),
            });
          }
          if (Array.isArray(n.children) && n.children.length) {
            walk(n.children, n.kind === 'folder' ? String(n.name) : folder);
          }
        }
      };
      walk(tree.roots ?? []);
    }
    let documentCount = 0;
    let documents: Array<{ id: string; tags?: string[]; timestamp?: string }> = [];
    if (docsRes && docsRes.ok) {
      const d = (await docsRes.json().catch(() => ({}))) as { total?: number; items?: any[] };
      documentCount = typeof d.total === 'number' ? d.total : Array.isArray(d.items) ? d.items.length : 0;
      if (Array.isArray(d.items)) {
        documents = d.items.slice(0, 25).map((it) => ({
          id: String(it.id ?? ''),
          tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
          timestamp: it.timestamp ? String(it.timestamp) : undefined,
        }));
      }
    }
    const result = {
      configured: true,
      connected: Boolean((treeRes && treeRes.ok) || (docsRes && docsRes.ok)),
      serverMode: cfg.serverMode || 'self-hosted',
      apiUrl,
      bankId,
      pages,
      documentCount,
      documents,
    };
    hindsightCache = { at: Date.now(), value: result };
    return result;
  } catch (e) {
    const fallback = {
      configured: true,
      connected: false,
      apiUrl,
      bankId,
      pages: [],
      documentCount: 0,
      error: redactCredentials((e as Error).message || 'Hindsight unreachable'),
    };
    hindsightCache = { at: Date.now(), value: fallback };
    return fallback;
  }
}

interface FactsDoc {
  _id: string;
  ns: string;
  scope: string;
  facts: string[];
  revision: number;
  provenance?: Record<string, { owner?: string; message?: string; at?: number; excerpt?: string }>;
}

async function readOwnerFacts(dataDir: string, owner: string): Promise<Array<{ id: string; text: string; scope: string; at?: number }>> {
  const dir = join(dataDir, 'facts');
  const ns = namespace(dir);
  const candidatePairs: Array<[string, string | undefined, string]> = [
    [`web:${owner}`, undefined, 'web-chat'],
    [`web:${owner}`, owner, 'web-user'],
    [`owner:${owner}`, owner, 'owner'],
    [`owner:${owner}`, undefined, 'owner-shared'],
    [`telegram:${owner}`, owner, 'telegram'],
    [`telegram:${owner}`, undefined, 'telegram-chat'],
  ];
  const scopeLabels = new Map<string, string>();
  for (const [chat, user, label] of candidatePairs) {
    scopeLabels.set(hash(JSON.stringify([chat, user ?? null])), label);
  }

  let docs: FactsDoc[] = [];
  try {
    if (storageBackend() === 'sqlite') {
      sqlite();
      docs = sqliteRows<FactsDoc>('facts', ns);
    } else {
      const coll = await collection<FactsDoc>('facts');
      docs = await coll.find({ ns } as never).toArray();
    }
  } catch {
    docs = [];
  }

  const seen = new Set<string>();
  const out: Array<{ id: string; text: string; scope: string; at?: number }> = [];
  for (const doc of docs) {
    if (!Array.isArray(doc?.facts)) continue;
    const label = scopeLabels.get(doc.scope) || 'stored';
    for (const f of doc.facts) {
      if (typeof f !== 'string' || !f.trim()) continue;
      const clean = redactCredentials(f.trim());
      if (seen.has(clean)) continue;
      seen.add(clean);
      const prov = doc.provenance?.[hash(f)];
      out.push({
        id: `fact:${doc.scope}:${hash(f).slice(0, 16)}`,
        text: clean,
        scope: label,
        ...(prov?.at ? { at: prov.at } : {}),
      });
    }
  }
  return out;
}

async function mutateOwnerFacts(
  dataDir: string,
  owner: string,
  fn: (facts: string[]) => string[],
): Promise<string[]> {
  const store = new FactsStore(join(dataDir, 'facts'));
  await store.ready();
  const ns = namespace(join(dataDir, 'facts'));
  const scope = hash(JSON.stringify([`owner:${owner}`, owner]));
  const _id = `${ns}:${scope}`;

  if (storageBackend() === 'sqlite') {
    const db = sqlite();
    const existingRow = db.prepare('SELECT payload, revision FROM facts WHERE key=?').get(_id) as
      | { payload: string; revision: number }
      | undefined;
    const doc: FactsDoc = existingRow
      ? (JSON.parse(existingRow.payload) as FactsDoc)
      : { _id, ns, scope, facts: [], revision: 0 };
    const nextFacts = fn([...(doc.facts ?? [])]);
    if (nextFacts.length > 100) throw new HttpError(400, 'Fact limit reached (max 100)');
    const nextDoc: FactsDoc = {
      ...doc,
      facts: nextFacts,
      revision: (doc.revision ?? 0) + 1,
    };
    db.prepare(
      'INSERT INTO facts(key,ns,payload,revision) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload,revision=facts.revision+1',
    ).run(_id, ns, JSON.stringify(nextDoc), nextDoc.revision);
    return nextFacts;
  } else {
    const coll = await collection<FactsDoc>('facts');
    const existing = await coll.findOne({ _id } as never);
    const currentFacts = Array.isArray(existing?.facts) ? existing!.facts : [];
    const nextFacts = fn([...currentFacts]);
    if (nextFacts.length > 100) throw new HttpError(400, 'Fact limit reached (max 100)');
    await coll.updateOne(
      { _id } as never,
      { $set: { ns, scope, facts: nextFacts }, $inc: { revision: 1 } } as never,
      { upsert: true },
    );
    return nextFacts;
  }
}

export const routes: RouteHandler = async (ctx: RouteContext) => {
  const { path, method, deps, reply } = ctx;
  if (path !== '/api/memories' && !path.startsWith('/api/memories/')) return false;

  const owner = deps.owner;
  const lessonsStore = new LessonsStore(join(deps.dataDir, 'learned'));
  const selfLessonsStore = new SelfLessonStore(join(deps.dataDir, 'self-lessons.json'));
  const profileStore = new ProfileStore(join(deps.dataDir, 'owner-profiles.json'));
  const proceduresStore = new ProceduresStore(join(deps.dataDir, 'typed-owner-notes-v1'));
  const habitsStore = new HabitsStore(join(deps.dataDir, 'learned-execution-habits-v3'));
  const ownerLessonScope = JSON.stringify(['owner', owner]);
  const webLessonScope = JSON.stringify(['web', owner, owner]);

  try {
    // GET /api/memories/hindsight/pages/:id
    const pageMatch = /^\/api\/memories\/hindsight\/pages\/([^/]+)$/.exec(path);
    if (pageMatch && method === 'GET') {
      const pageId = decodeURIComponent(pageMatch[1]!);
      const cfg = readHindsightConfig();
      const apiUrl = (process.env.HINDSIGHT_API_URL || cfg.apiUrl || '').replace(/\/$/, '');
      const apiToken = process.env.HINDSIGHT_API_TOKEN || cfg.apiToken || '';
      const bankId = cfg.bankId || 'coding-agent::Mochi';
      if (!apiUrl) throw new HttpError(404, 'Hindsight is not configured');
      const headers: Record<string, string> = {};
      if (apiToken) headers.Authorization = `Bearer ${apiToken}`;
      const r = await fetch(
        `${apiUrl}/v1/default/banks/${encodeURIComponent(bankId)}/knowledge-base/pages/${encodeURIComponent(pageId)}`,
        { headers, signal: AbortSignal.timeout(5000) },
      );
      if (!r.ok) throw new HttpError(r.status, `Hindsight page fetch failed (${r.status})`);
      const data = await r.json();
      reply(200, data);
      return true;
    }

    // GET /api/memories
    if (path === '/api/memories' && method === 'GET') {
      const q = (ctx.url.searchParams.get('q') ?? '').trim().toLowerCase();
      const includeHindsight = ctx.url.searchParams.get('hindsight') !== 'false';

      const [facts, ownerLessons, webLessons, versions, procedures, habits, hindsight] = await Promise.all([
        readOwnerFacts(deps.dataDir, owner),
        lessonsStore.list(ownerLessonScope).catch(() => [] as Lesson[]),
        lessonsStore.list(webLessonScope).catch(() => [] as Lesson[]),
        lessonsStore.versions(ownerLessonScope).catch(() => []),
        proceduresStore.list(owner).catch(() => []),
        habitsStore.list(owner).catch(() => []),
        includeHindsight ? fetchHindsightStatus() : Promise.resolve({ configured: false }),
      ]);

      const lessonMap = new Map<string, Lesson>();
      for (const l of [...ownerLessons, ...webLessons]) lessonMap.set(l.id, l);
      const allLessons = [...lessonMap.values()].sort((a, b) => b.at - a.at);
      const selfLessons = selfLessonsStore.list(owner).slice().reverse();
      const ownerProfile = profileStore.get(owner) ?? null;

      const filterText = (t: string) => !q || t.toLowerCase().includes(q);
      const filteredFacts = facts.filter((f) => filterText(f.text) || filterText(f.scope));
      const filteredLessons = allLessons.filter((l) => filterText(l.text) || filterText(l.kind));
      const filteredSelfLessons = selfLessons.filter((l) => filterText(l.text) || filterText(l.evidence));
      const filteredProcedures = procedures.filter((p) => filterText(p.title) || p.steps.some((s) => filterText(s.note) || filterText(s.tool)));
      const filteredHabits = habits.filter((h) => filterText(h.x.intent) || filterText(h.x.tool) || (h.y && (filterText(h.y.intent) || filterText(h.y.tool))));

      reply(200, {
        owner,
        storageBackend: storageBackend(),
        counts: {
          facts: facts.length,
          lessons: allLessons.length,
          selfLessons: selfLessons.length,
          procedures: procedures.length,
          habits: habits.length,
          total: facts.length + allLessons.length + selfLessons.length + procedures.length + habits.length,
        },
        facts: filteredFacts,
        lessons: filteredLessons,
        lessonVersions: versions,
        selfLessons: filteredSelfLessons,
        procedures: filteredProcedures,
        habits: filteredHabits,
        ownerProfile,
        hindsight,
        diagnostics: {
          webTransportNote:
            'Mochi stores memories across 6 stores: Owner Facts (SQLite/Mongo), Learned Lessons (style/preference/correction/procedure), Self-Correction Lessons (self-lessons.json), Typed Procedures (vector-indexed semantic & procedural notes), Execution Habits (pair/time habits), and Owner Rhythm Profile (owner-profiles.json). Automatic chat habit/fact extraction from raw chat turns is gated to direct owner DMs or explicit /memories & Web UI CRUD.',
        },
      });
      return true;
    }

    // POST /api/memories/facts
    if (path === '/api/memories/facts' && method === 'POST') {
      const body = await ctx.readJson();
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 500) throw new HttpError(400, 'Fact text must be 1-500 characters');
      if (unsafeLesson(text)) throw new HttpError(400, 'Fact rejected by safety or credential filter');
      await mutateOwnerFacts(deps.dataDir, owner, (facts) => {
        const filtered = facts.filter((x) => x !== text);
        filtered.push(text);
        return filtered;
      });
      const updated = await readOwnerFacts(deps.dataDir, owner);
      reply(201, { ok: true, text, facts: updated });
      return true;
    }

    // PUT /api/memories/facts
    if (path === '/api/memories/facts' && (method === 'PUT' || method === 'PATCH')) {
      const body = await ctx.readJson();
      const oldText = typeof body?.oldText === 'string' ? body.oldText.trim() : '';
      const newText = typeof body?.newText === 'string' ? body.newText.trim() : '';
      if (!oldText || !newText || newText.length > 500) throw new HttpError(400, 'oldText and newText (1-500 chars) are required');
      if (unsafeLesson(newText)) throw new HttpError(400, 'Fact rejected by safety or credential filter');
      await mutateOwnerFacts(deps.dataDir, owner, (facts) => {
        const idx = facts.indexOf(oldText);
        if (idx >= 0) facts[idx] = newText;
        else facts.push(newText);
        return [...new Set(facts)];
      });
      reply(200, { ok: true, facts: await readOwnerFacts(deps.dataDir, owner) });
      return true;
    }

    // DELETE /api/memories/facts
    if (path === '/api/memories/facts' && method === 'DELETE') {
      const body = await ctx.readJson();
      const text = typeof body?.text === 'string' ? body.text.trim() : (ctx.url.searchParams.get('text') ?? '').trim();
      if (!text) throw new HttpError(400, 'Fact text is required');
      // Remove from all facts docs in namespace
      const dir = join(deps.dataDir, 'facts');
      const ns = namespace(dir);
      if (storageBackend() === 'sqlite') {
        const db = sqlite();
        const docs = sqliteRows<FactsDoc>('facts', ns);
        for (const doc of docs) {
          if (Array.isArray(doc.facts) && doc.facts.includes(text)) {
            const nextFacts = doc.facts.filter((f) => f !== text);
            const nextDoc = { ...doc, facts: nextFacts, revision: (doc.revision ?? 0) + 1 };
            db.prepare('UPDATE facts SET payload=?, revision=? WHERE key=?').run(JSON.stringify(nextDoc), nextDoc.revision, doc._id);
          }
        }
      } else {
        await mutateOwnerFacts(deps.dataDir, owner, (facts) => facts.filter((x) => x !== text));
      }
      reply(200, { ok: true, facts: await readOwnerFacts(deps.dataDir, owner) });
      return true;
    }

    // POST /api/memories/lessons
    if (path === '/api/memories/lessons' && method === 'POST') {
      const body = await ctx.readJson();
      const kind = body?.kind;
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!lessonKinds.includes(kind)) throw new HttpError(400, `kind must be one of: ${lessonKinds.join(', ')}`);
      if (!text || text.length > 600) throw new HttpError(400, 'Lesson text must be 1-600 characters');
      if (unsafeLesson(text)) throw new HttpError(400, 'Lesson rejected by safety or credential filter');
      const saved = await lessonsStore.add(ownerLessonScope, kind, text, 'teaching');
      // Also mirror into self-lessons so Mochi applies it immediately in chat/worker prompts
      selfLessonsStore.add(owner, {
        kind: kind === 'correction' || kind === 'preference' ? 'fact' : 'behavior',
        text,
        evidence: 'Added via Web UI Memories Editor',
      });
      reply(201, { ok: true, ...saved, lessons: await lessonsStore.list(ownerLessonScope) });
      return true;
    }

    // DELETE /api/memories/lessons/:id
    const lessonDel = /^\/api\/memories\/lessons\/([^/]+)$/.exec(path);
    if (lessonDel && method === 'DELETE') {
      const id = decodeURIComponent(lessonDel[1]!);
      await lessonsStore.remove(ownerLessonScope, id).catch(() => {});
      await lessonsStore.remove(webLessonScope, id).catch(() => {});
      reply(200, { ok: true, id });
      return true;
    }

    // POST /api/memories/self-lessons
    if (path === '/api/memories/self-lessons' && method === 'POST') {
      const body = await ctx.readJson();
      const kind = body?.kind === 'fact' ? 'fact' : 'behavior';
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text || text.length < 3 || text.length > 240) throw new HttpError(400, 'Self-lesson text must be 3-240 characters');
      const saved = selfLessonsStore.add(owner, {
        kind,
        text,
        evidence: typeof body?.evidence === 'string' && body.evidence.trim() ? body.evidence.trim() : 'Web UI operator rule',
      });
      if (!saved) throw new HttpError(400, 'Self-lesson refused by safety/credential filter');
      reply(201, { ok: true, lesson: saved, selfLessons: selfLessonsStore.list(owner) });
      return true;
    }

    // DELETE /api/memories/self-lessons/:id
    const selfDel = /^\/api\/memories\/self-lessons\/([^/]+)$/.exec(path);
    if (selfDel && method === 'DELETE') {
      const id = decodeURIComponent(selfDel[1]!);
      const removed = selfLessonsStore.remove(owner, id);
      reply(200, { ok: true, removed });
      return true;
    }

    // PUT /api/memories/profile
    if (path === '/api/memories/profile' && (method === 'PUT' || method === 'PATCH')) {
      const body = await ctx.readJson();
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON object required');
      const existing = profileStore.get(owner) ?? {
        owner,
        updatedAt: Date.now(),
        through: Date.now(),
        rhythm: { tz: typeof body.timezone === 'string' && body.timezone ? body.timezone : 'UTC', busiest: [], topDays: [], perDay: 0 },
        summary: '',
        interests: [],
        projects: [],
        preferences: [],
        recurring: [],
        openLoops: [],
        suggestions: [],
        suppressed: [],
        forgotten: [],
        acted: [],
      };
      if (typeof body.summary === 'string') {
        if (unsafeLesson(body.summary)) throw new HttpError(400, 'Summary rejected by safety filter');
        existing.summary = redactCredentials(body.summary.trim().slice(0, 600));
      }
      if (typeof body.timezone === 'string' && body.timezone.trim()) {
        existing.rhythm.tz = body.timezone.trim();
      }
      const parseItems = (arr: unknown) =>
        Array.isArray(arr)
          ? arr
              .map((x) => (typeof x === 'string' ? { text: x.trim(), evidence: 3, seen: Date.now() } : x && typeof x.text === 'string' ? { text: String(x.text).trim(), evidence: Number(x.evidence) || 3, seen: Date.now() } : null))
              .filter((x): x is { text: string; evidence: number; seen: number } => Boolean(x && x.text && !unsafeLesson(x.text)))
              .slice(0, 12)
          : undefined;
      const interests = parseItems(body.interests);
      if (interests !== undefined) existing.interests = interests;
      const projects = parseItems(body.projects);
      if (projects !== undefined) existing.projects = projects;
      const preferences = parseItems(body.preferences);
      if (preferences !== undefined) existing.preferences = preferences;
      existing.updatedAt = Date.now();
      profileStore.put(existing);
      reply(200, { ok: true, ownerProfile: existing });
      return true;
    }

    // POST /api/memories/import
    if (path === '/api/memories/import' && method === 'POST') {
      const body = await ctx.readJson(1024 * 1024);
      if (!body || typeof body !== 'object') throw new HttpError(400, 'JSON object required');
      let importedFacts = 0;
      let importedLessons = 0;
      let importedSelf = 0;
      if (Array.isArray(body.facts)) {
        const cleanFacts = body.facts
          .map((f: any) => (typeof f === 'string' ? f.trim() : typeof f?.text === 'string' ? f.text.trim() : ''))
          .filter((t: string) => t && t.length <= 500 && !unsafeLesson(t));
        if (cleanFacts.length) {
          await mutateOwnerFacts(deps.dataDir, owner, (curr) => {
            const merged = [...new Set([...curr, ...cleanFacts])].slice(-100);
            importedFacts = merged.length - curr.length;
            return merged;
          });
        }
      }
      if (Array.isArray(body.lessons)) {
        for (const l of body.lessons.slice(0, 32)) {
          const kind = lessonKinds.includes(l?.kind) ? l.kind : 'preference';
          const text = typeof l?.text === 'string' ? l.text.trim() : '';
          if (text && text.length <= 600 && !unsafeLesson(text)) {
            await lessonsStore.add(ownerLessonScope, kind, text, 'teaching').catch(() => {});
            importedLessons++;
          }
        }
      }
      if (Array.isArray(body.selfLessons)) {
        for (const l of body.selfLessons.slice(0, 40)) {
          const kind = l?.kind === 'fact' ? 'fact' : 'behavior';
          const text = typeof l?.text === 'string' ? l.text.trim() : '';
          if (text && text.length <= 240 && !unsafeLesson(text)) {
            if (selfLessonsStore.add(owner, { kind, text, evidence: 'Imported via Web UI' })) importedSelf++;
          }
        }
      }
      reply(200, { ok: true, importedFacts, importedLessons, importedSelf });
      return true;
    }

    return false;
  } catch (e) {
    if (e instanceof HttpError) {
      reply(e.status, { error: e.message });
      return true;
    }
    throw e;
  }
};
