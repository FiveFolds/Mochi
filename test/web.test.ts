import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {promises as fs} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {WebSocket} from 'ws';
import {debugWebConfig, DebugWebTransport, webEvents} from '../src/transports/web.js';
import {SessionsStore} from '../src/sessions.js';
import {chatKey, type IncomingMessage} from '../src/types.js';
import {canWork} from '../src/work-tools.js';

test('debug web is opt-in and remote binds require explicit token',()=>{
 assert.equal(debugWebConfig({}),undefined);
 assert.throws(()=>debugWebConfig({DEBUG_WEBCHAT:'1',DEBUG_WEBCHAT_OWNER_ID:'123',DEBUG_WEBCHAT_HOST:'0.0.0.0'}),/DEBUG_WEBCHAT_TOKEN/);
 assert.throws(()=>debugWebConfig({DEBUG_WEBCHAT:'1',DEBUG_WEBCHAT_OWNER_ID:'123',DEBUG_WEBCHAT_HOST:'0.0.0.0',DEBUG_WEBCHAT_TOKEN:'short'}),/DEBUG_WEBCHAT_TOKEN/);
 const remoteToken='a'.repeat(32);
 assert.equal(debugWebConfig({DEBUG_WEBCHAT:'1',DEBUG_WEBCHAT_OWNER_ID:'123',DEBUG_WEBCHAT_HOST:'0.0.0.0',DEBUG_WEBCHAT_TOKEN:remoteToken})?.token,remoteToken);
 assert.equal(debugWebConfig({DEBUG_WEBCHAT:'1',DEBUG_WEBCHAT_OWNER_ID:'123'})?.host,'127.0.0.1');
 assert.equal(debugWebConfig({DEBUG_WEBCHAT:'1',DEBUG_WEBCHAT_OWNER_ID:'123'})?.token.length,64);
});

test('web accepts text with server-owned separate identity and polls replies',async()=>{
 const probe=createServer();await new Promise<void>(r=>probe.listen(0,'127.0.0.1',r));const port=(probe.address() as {port:number}).port;await new Promise<void>(r=>probe.close(()=>r()));
 const transport=new DebugWebTransport({host:'127.0.0.1',port,owner:'123',token:'secret'},false);let message:IncomingMessage|undefined;
 await transport.start(m=>{message=m;});
 try{
 const base='http://127.0.0.1:'+port;
 assert.equal((await fetch(base+'/messages')).status,401);
 assert.equal((await fetch(base+'/messages',{method:'POST',headers:{Authorization:'Bearer secret','Content-Type':'application/json',Origin:'https://evil.test'},body:'{"text":"bad"}'})).status,403);
 const headers={Authorization:'Bearer secret','Content-Type':'application/json'};
 assert.equal((await fetch(base+'/messages',{method:'POST',headers,body:JSON.stringify({text:'hello',senderId:'999'})})).status,202);
 assert.equal(message?.senderId,'123');assert.equal(chatKey(message!),'web:123');assert.equal(canWork(message!,()=>true),true);
 await transport.send('123','reply https://example.com/image.png');
 const entries=await (await fetch(base+'/messages',{headers})).json() as {text:string}[];assert.equal(entries.length,2);assert.match(entries[1]!.text,/image.png/);
 assert.match(await (await fetch(base)).text(),/meta charset="utf-8"/);
 }finally{await transport.stop();}
});

test('static file serving delivers assets and prevents directory traversal', async () => {
 const testDir = join(tmpdir(), 'mochi-static-test-' + randomUUID());
 await fs.mkdir(testDir, { recursive: true });
 await fs.writeFile(join(testDir, 'index.html'), '<!doctype html><html><body>Test Static HTML</body></html>', 'utf-8');
 await fs.writeFile(join(testDir, 'style.css'), 'body { background: #121212; }', 'utf-8');
 await fs.writeFile(join(testDir, 'app.js'), 'console.log("mochi static app");', 'utf-8');
 await fs.writeFile(join(testDir, 'pixel.png'), Buffer.from([137, 80, 78, 71]));

 // Create an outside file and a symlink inside testDir pointing to it
 const outsideDir = join(tmpdir(), 'mochi-outside-' + randomUUID());
 await fs.mkdir(outsideDir, { recursive: true });
 const outsideFile = join(outsideDir, 'secret-outside.txt');
 await fs.writeFile(outsideFile, 'secret outside data', 'utf-8');
 await fs.symlink(outsideFile, join(testDir, 'symlink-escape.txt'));

 const token = 'static-secret-token';
 const transport = new DebugWebTransport(
  { host: '127.0.0.1', port: 0, owner: '123', token, staticDir: testDir },
  { tunnelEnabled: false, staticDir: testDir }
 );
 await transport.start(() => {});

 try {
  const base = `http://127.0.0.1:${transport.port}`;

  // 1. GET / serves static/index.html with security headers
  const rootRes = await fetch(base + '/');
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(rootRes.headers.get('referrer-policy'), 'no-referrer');
  assert.match(rootRes.headers.get('content-security-policy') || '', /connect-src 'self' ws: wss:/);
  assert.match(await rootRes.text(), /Test Static HTML/);

  // 2. HEAD / returns headers without body
  const headRes = await fetch(base + '/', { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await headRes.text(), '');

  // 3. GET /static/style.css serves css with correct mime and caching
  const cssRes = await fetch(base + '/static/style.css');
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(cssRes.headers.get('cache-control'), 'public, max-age=3600, must-revalidate');
  assert.match(await cssRes.text(), /background: #121212/);

  // 4. GET /static/app.js serves javascript
  const jsRes = await fetch(base + '/static/app.js');
  assert.equal(jsRes.status, 200);
  assert.equal(jsRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
  assert.match(await jsRes.text(), /mochi static app/);

  // 5. Method not allowed for non-GET/HEAD static requests
  const postRes = await fetch(base + '/static/style.css', { method: 'POST' });
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('allow'), 'GET, HEAD');

  // 6. 404 for nonexistent static file
  const notFoundRes = await fetch(base + '/static/nonexistent.css');
  assert.equal(notFoundRes.status, 404);

  // 7. Path traversal attempts return 403 or 400
  const traversal1 = await fetch(base + '/static/%2e%2e%2foutside.txt');
  assert.equal(traversal1.status, 403);
  const traversal2 = await fetch(base + '/static/..%2foutside.txt');
  assert.equal(traversal2.status, 403);
  const nullByteRes = await fetch(base + '/static/foo%00bar.txt');
  assert.equal(nullByteRes.status, 400);

  // 8. Symlink escape returns 403 Forbidden
  const symlinkRes = await fetch(base + '/static/symlink-escape.txt');
  assert.equal(symlinkRes.status, 403);

  // 9. Fallback to embedded page when static/index.html is missing
  const emptyDir = join(tmpdir(), 'mochi-empty-static-' + randomUUID());
  await fs.mkdir(emptyDir, { recursive: true });
  const fallbackTransport = new DebugWebTransport(
   { host: '127.0.0.1', port: 0, owner: '123', token: 'fb-token', staticDir: emptyDir },
   { tunnelEnabled: false, staticDir: emptyDir }
  );
  await fallbackTransport.start(() => {});
  try {
   const fbRes = await fetch(`http://127.0.0.1:${fallbackTransport.port}/`);
   assert.equal(fbRes.status, 200);
   assert.match(await fbRes.text(), /meta charset="utf-8"/);
  } finally {
   await fallbackTransport.stop();
   await fs.rm(emptyDir, { recursive: true, force: true });
  }
 } finally {
  await transport.stop();
  await fs.rm(testDir, { recursive: true, force: true });
  await fs.rm(outsideDir, { recursive: true, force: true });
 }
});

test('session management endpoints handle CRUD, switching and active tracking', async () => {
 const storeDir = join(tmpdir(), 'mochi-sessions-store-' + randomUUID());
 const sessionsStore = new SessionsStore(storeDir);
 const token = 'session-token-xyz';
 const transport = new DebugWebTransport(
  { host: '127.0.0.1', port: 0, owner: '123', token },
  { tunnelEnabled: false, sessions: sessionsStore }
 );
 await transport.start(() => {});

 try {
  const base = `http://127.0.0.1:${transport.port}`;
  const authHeaders = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

  // 1. Unauthorized when token is missing or invalid
  const unauthRes = await fetch(base + '/api/sessions');
  assert.equal(unauthRes.status, 401);
  const badTokenRes = await fetch(base + '/api/sessions', {
   headers: { Authorization: 'Bearer bad-token' }
  });
  assert.equal(badTokenRes.status, 401);

  // 2. Query param authentication works for GET /api/sessions?token=...
  const queryAuthRes = await fetch(base + '/api/sessions?token=' + encodeURIComponent(token));
  assert.equal(queryAuthRes.status, 200);
  const initialSessions = await queryAuthRes.json() as any[];
  assert.deepEqual(initialSessions, []);

  // 3. POST /api/sessions creates a session with title and sets active
  const create1 = await fetch(base + '/api/sessions', {
   method: 'POST',
   headers: authHeaders,
   body: JSON.stringify({ title: 'Topic One' }),
  });
  assert.equal(create1.status, 201);
  const session1 = await create1.json() as { id: string; title: string; createdAt: number };
  assert.ok(session1.id);
  assert.equal(session1.title, 'Topic One');

  // Verify list shows session1 as active
  const list1Res = await fetch(base + '/api/sessions', { headers: authHeaders });
  const list1 = await list1Res.json() as Array<{ id: string; title: string; active: boolean }>;
  assert.equal(list1.length, 1);
  assert.equal(list1[0]!.id, session1.id);
  assert.equal(list1[0]!.active, true);

  // 4. POST /api/sessions creates a second session
  const create2 = await fetch(base + '/api/sessions', {
   method: 'POST',
   headers: authHeaders,
   body: JSON.stringify({ title: 'Topic Two' }),
  });
  assert.equal(create2.status, 201);
  const session2 = await create2.json() as { id: string; title: string; createdAt: number };
  assert.ok(session2.id);

  // Verify session2 is now active
  const list2Res = await fetch(base + '/api/sessions', { headers: authHeaders });
  const list2 = await list2Res.json() as Array<{ id: string; title: string; active: boolean }>;
  assert.equal(list2.length, 2);
  const activeS2 = list2.find(s => s.id === session2.id);
  const inactiveS1 = list2.find(s => s.id === session1.id);
  assert.equal(activeS2?.active, true);
  assert.equal(inactiveS1?.active, false);

  // 5. POST /api/sessions/:id/switch switches active session
  const switchRes = await fetch(base + `/api/sessions/${session1.id}/switch`, {
   method: 'POST',
   headers: authHeaders,
  });
  assert.equal(switchRes.status, 200);
  const switchData = await switchRes.json() as { success: boolean; active: string };
  assert.equal(switchData.success, true);
  assert.equal(switchData.active, session1.id);

  // Switch to nonexistent returns 404
  const switchFail = await fetch(base + '/api/sessions/nonexistent/switch', {
   method: 'POST',
   headers: authHeaders,
  });
  assert.equal(switchFail.status, 404);

  // 6. DELETE /api/sessions/:id deletes active session, falls back to remaining
  const delRes = await fetch(base + `/api/sessions/${session1.id}`, {
   method: 'DELETE',
   headers: authHeaders,
  });
  assert.equal(delRes.status, 200);
  const delData = await delRes.json() as { success: boolean };
  assert.equal(delData.success, true);

  // Remaining session2 is now active
  const list3Res = await fetch(base + '/api/sessions', { headers: authHeaders });
  const list3 = await list3Res.json() as Array<{ id: string; title: string; active: boolean }>;
  assert.equal(list3.length, 1);
  assert.equal(list3[0]!.id, session2.id);
  assert.equal(list3[0]!.active, true);

  // 7. Multi-session message separation
  await fetch(base + '/messages', { method: 'POST', headers: authHeaders, body: JSON.stringify({ text: 'Session 2 message' }) });
  const s2Entries = await (await fetch(base + '/messages', { headers: authHeaders })).json() as any[];
  assert.equal(s2Entries.length, 1);
  assert.equal(s2Entries[0].text, 'Session 2 message');

  // Create session 3 and verify messages in session 3 are empty
  const create3 = await fetch(base + '/api/sessions', {
   method: 'POST',
   headers: authHeaders,
   body: JSON.stringify({ title: 'Topic Three' }),
  });
  const session3 = await create3.json() as { id: string };
  const s3Entries = await (await fetch(base + '/messages', { headers: authHeaders })).json() as any[];
  assert.equal(s3Entries.length, 0);

  // Switch back to session 2 and verify its message is still there
  await fetch(base + `/api/sessions/${session2.id}/switch`, { method: 'POST', headers: authHeaders });
  const s2Reloaded = await (await fetch(base + '/messages', { headers: authHeaders })).json() as any[];
  assert.equal(s2Reloaded.length, 1);
  assert.equal(s2Reloaded[0].text, 'Session 2 message');

  // Delete nonexistent returns 404
  const delFail = await fetch(base + '/api/sessions/nonexistent', {
   method: 'DELETE',
   headers: authHeaders,
  });
  assert.equal(delFail.status, 404);
 } finally {
  await transport.stop();
  await fs.rm(storeDir, { recursive: true, force: true });
 }
});

test('workspace file browser lists directories, reads files, detects binary, and blocks sensitive access', async () => {
 const workspaceDir = join(tmpdir(), 'mochi-workspace-test-' + randomUUID());
 await fs.mkdir(workspaceDir, { recursive: true });

 // Normal folders and files
 await fs.mkdir(join(workspaceDir, 'src'), { recursive: true });
 await fs.writeFile(join(workspaceDir, 'src', 'index.ts'), 'export const greeting = "hello";\n', 'utf-8');
 await fs.writeFile(join(workspaceDir, 'package.json'), '{"name":"test-pkg"}\n', 'utf-8');
 await fs.writeFile(join(workspaceDir, 'secret-creds.txt'), 'authorization: Bearer sk-ant-api03-12345678901234567890123456789012\n', 'utf-8');
 await fs.writeFile(join(workspaceDir, 'binary.bin'), Buffer.from([0, 1, 2, 3, 255]));

 // Sensitive files that must be hidden and blocked
 await fs.mkdir(join(workspaceDir, '.git'), { recursive: true });
 await fs.writeFile(join(workspaceDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf-8');
 await fs.mkdir(join(workspaceDir, 'node_modules'), { recursive: true });
 await fs.writeFile(join(workspaceDir, 'node_modules', 'dummy.js'), 'export default 1;', 'utf-8');
 await fs.writeFile(join(workspaceDir, '.env'), 'API_KEY=sensitive_value\n', 'utf-8');
 await fs.writeFile(join(workspaceDir, '.env.local'), 'LOCAL_SECRET=foo\n', 'utf-8');
 await fs.writeFile(join(workspaceDir, 'server.key'), 'PRIVATE_KEY_BYTES', 'utf-8');
 await fs.writeFile(join(workspaceDir, 'data.sqlite'), 'SQLITE_HEADER', 'utf-8');
 await fs.writeFile(join(workspaceDir, 'persona.local.md'), '# Local persona', 'utf-8');

 // Symlink outside workspace
 const outsideDir = join(tmpdir(), 'mochi-outside-ws-' + randomUUID());
 await fs.mkdir(outsideDir, { recursive: true });
 const outsideSecret = join(outsideDir, 'outside-secret.txt');
 await fs.writeFile(outsideSecret, 'super secret file outside workspace', 'utf-8');
 await fs.symlink(outsideSecret, join(workspaceDir, 'symlink-outside.txt'));

 const token = 'ws-token-123';
 const transport = new DebugWebTransport(
  { host: '127.0.0.1', port: 0, owner: '123', token, workspaceDir },
  { tunnelEnabled: false, workspaceRoot: workspaceDir }
 );
 await transport.start(() => {});

 try {
  const base = `http://127.0.0.1:${transport.port}`;
  const authHeaders = { Authorization: 'Bearer ' + token };

  // 1. GET /api/workspace/files lists workspace root
  const listRes = await fetch(base + '/api/workspace/files', { headers: authHeaders });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json() as { path: string; entries: Array<{ name: string; path: string; isDirectory: boolean; size?: number }> };
  assert.equal(listData.path, '');
  const entryNames = listData.entries.map(e => e.name);
  assert.ok(entryNames.includes('src'));
  assert.ok(entryNames.includes('package.json'));
  assert.ok(entryNames.includes('binary.bin'));
  // Sensitive files must NOT be present
  assert.ok(!entryNames.includes('.git'));
  assert.ok(!entryNames.includes('node_modules'));
  assert.ok(!entryNames.includes('.env'));
  assert.ok(!entryNames.includes('.env.local'));
  assert.ok(!entryNames.includes('server.key'));
  assert.ok(!entryNames.includes('data.sqlite'));
  assert.ok(!entryNames.includes('persona.local.md'));

  // Directories come before files
  const firstDir = listData.entries.findIndex(e => e.isDirectory);
  const firstFile = listData.entries.findIndex(e => !e.isDirectory);
  if (firstDir !== -1 && firstFile !== -1) {
   assert.ok(firstDir < firstFile);
  }

  // 2. Listing sensitive directory returns 403
  const gitListRes = await fetch(base + '/api/workspace/files?path=.git', { headers: authHeaders });
  assert.equal(gitListRes.status, 403);

  // 3. Traversal listing returns 403
  const traversalListRes = await fetch(base + '/api/workspace/files?path=../../', { headers: authHeaders });
  assert.equal(traversalListRes.status, 403);

  // 4. GET /api/workspace/file reads text file with credential redaction
  const fileRes = await fetch(base + '/api/workspace/file?path=secret-creds.txt', { headers: authHeaders });
  assert.equal(fileRes.status, 200);
  const fileData = await fileRes.json() as { path: string; content: string; size: number; isBinary: boolean };
  assert.equal(fileData.path, 'secret-creds.txt');
  assert.equal(fileData.isBinary, false);
  assert.match(fileData.content, /\[credential redacted\]/);
  assert.ok(!fileData.content.includes('sk-ant-api03-12345678901234567890123456789012'));

  // 5. Query param token works for file reading
  const queryFileRes = await fetch(base + '/api/workspace/file?path=src/index.ts&token=' + encodeURIComponent(token));
  assert.equal(queryFileRes.status, 200);
  const queryFileData = await queryFileRes.json() as { content: string };
  assert.match(queryFileData.content, /greeting/);

  // 6. Binary file detection
  const binRes = await fetch(base + '/api/workspace/file?path=binary.bin', { headers: authHeaders });
  assert.equal(binRes.status, 200);
  const binData = await binRes.json() as { isBinary: boolean; content: string };
  assert.equal(binData.isBinary, true);
  assert.equal(binData.content, '(Binary file)');

  // 7. Sensitive files return 403
  assert.equal((await fetch(base + '/api/workspace/file?path=.env', { headers: authHeaders })).status, 403);
  assert.equal((await fetch(base + '/api/workspace/file?path=server.key', { headers: authHeaders })).status, 403);
  assert.equal((await fetch(base + '/api/workspace/file?path=persona.local.md', { headers: authHeaders })).status, 403);
  assert.equal((await fetch(base + '/api/workspace/file?path=.git/HEAD', { headers: authHeaders })).status, 403);

  // 8. Traversal file reading returns 403
  assert.equal((await fetch(base + '/api/workspace/file?path=../../etc/passwd', { headers: authHeaders })).status, 403);

  // 9. Symlink outside workspace returns 403
  assert.equal((await fetch(base + '/api/workspace/file?path=symlink-outside.txt', { headers: authHeaders })).status, 403);

  // 10. Requesting directory as file returns 400
  assert.equal((await fetch(base + '/api/workspace/file?path=src', { headers: authHeaders })).status, 400);

  // 11. Requesting nonexistent file returns 404
  assert.equal((await fetch(base + '/api/workspace/file?path=nonexistent.ts', { headers: authHeaders })).status, 404);

  // 12. Missing path parameter returns 400
  assert.equal((await fetch(base + '/api/workspace/file', { headers: authHeaders })).status, 400);

  // 13. File size ceiling (2MB): files exceeding 2MB return 413
  await fs.writeFile(join(workspaceDir, 'oversized.dat'), Buffer.alloc(2.5 * 1024 * 1024));
  const oversizedRes = await fetch(base + '/api/workspace/file?path=oversized.dat', { headers: authHeaders });
  assert.equal(oversizedRes.status, 413);
  const oversizedData = await oversizedRes.json() as { error: string };
  assert.match(oversizedData.error, /exceeds maximum size/i);
 } finally {
  await transport.stop();
  await fs.rm(workspaceDir, { recursive: true, force: true });
  await fs.rm(outsideDir, { recursive: true, force: true });
 }
});

test('websocket handles authentication, chat message exchange, and tool broadcasts', async () => {
 const token = 'ws-auth-token-456';
 let receivedMessage: IncomingMessage | undefined;
 const transport = new DebugWebTransport(
  { host: '127.0.0.1', port: 0, owner: '123', token },
  false
 );
 await transport.start(m => { receivedMessage = m; });

 const wsUrl = `ws://127.0.0.1:${transport.port}/ws`;

 try {
  // 1. Upgrade authentication via query param ?token=...
  const ws1 = new WebSocket(wsUrl + '?token=' + encodeURIComponent(token));
  const ws1Msg1 = await new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  assert.deepEqual(ws1Msg1, { type: 'auth_ok' });

  // 2. In-band authentication when connecting without token
  const ws2 = new WebSocket(wsUrl);
  await new Promise(r => ws2.once('open', r));
  ws2.send(JSON.stringify({ type: 'auth', token }));
  const ws2Msg1 = await new Promise<any>((resolve, reject) => {
   ws2.once('message', data => resolve(JSON.parse(data.toString())));
   ws2.once('error', reject);
  });
  assert.deepEqual(ws2Msg1, { type: 'auth_ok' });

  // 3. In-band authentication with invalid token fails
  const wsBad = new WebSocket(wsUrl);
  await new Promise(r => wsBad.once('open', r));
  wsBad.send(JSON.stringify({ type: 'auth', token: 'invalid' }));
  const wsBadMsg = await new Promise<any>((resolve, reject) => {
   wsBad.once('message', data => resolve(JSON.parse(data.toString())));
   wsBad.once('error', reject);
  });
  assert.equal(wsBadMsg.type, 'error');
  assert.equal(wsBadMsg.error, 'Invalid token');
  await new Promise(r => wsBad.once('close', r));

  // 4. Client chat message exchange
  const chatPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  ws1.send(JSON.stringify({ type: 'chat', text: 'Hello via WebSocket!' }));
  const broadcastMsg = await chatPromise;
  assert.equal(broadcastMsg.type, 'message');
  assert.equal(broadcastMsg.role, 'user');
  assert.equal(broadcastMsg.text, 'Hello via WebSocket!');
  assert.equal(receivedMessage?.text, 'Hello via WebSocket!');
  assert.equal(receivedMessage?.senderId, '123');

  // 5. Assistant reply broadcast
  const replyPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  await transport.send('123', 'Assistant reply from web transport');
  const replyMsg = await replyPromise;
  assert.equal(replyMsg.type, 'message');
  assert.equal(replyMsg.role, 'assistant');
  assert.equal(replyMsg.text, 'Assistant reply from web transport');

  // 6. Tool event broadcast via webEvents bus
  const toolCallPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  webEvents.emit('tool_call', {
   sessionId: 'test-session',
   id: 'call_123',
   name: 'read_workspace_file',
   args: { path: 'src/index.ts' },
  });
  const toolCallMsg = await toolCallPromise;
  assert.equal(toolCallMsg.type, 'tool_call');
  assert.equal(toolCallMsg.id, 'call_123');
  assert.equal(toolCallMsg.name, 'read_workspace_file');
  assert.deepEqual(toolCallMsg.args, { path: 'src/index.ts' });
  assert.equal(toolCallMsg.status, 'running');

  const toolResultPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  webEvents.emit('tool_result', {
   sessionId: 'test-session',
   id: 'call_123',
   name: 'read_workspace_file',
   output: 'export const foo = 1;',
   status: 'completed',
  });
  const toolResultMsg = await toolResultPromise;
  assert.equal(toolResultMsg.type, 'tool_result');
  assert.equal(toolResultMsg.id, 'call_123');
  assert.equal(toolResultMsg.output, 'export const foo = 1;');
  assert.equal(toolResultMsg.status, 'completed');

  // 7. Token delta broadcast via webEvents bus
  const tokenPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  webEvents.emit('token', { delta: ' streamed text' });
  const tokenMsg = await tokenPromise;
  assert.equal(tokenMsg.type, 'token');
  assert.equal(tokenMsg.delta, ' streamed text');

  // 8. switch_session via WebSocket
  // 8a. Switching to nonexistent session returns error
  const switchFailPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  ws1.send(JSON.stringify({ type: 'switch_session', sessionId: 'nonexistent-session' }));
  const switchFailMsg = await switchFailPromise;
  assert.equal(switchFailMsg.type, 'error');
  assert.equal(switchFailMsg.error, 'Session not found');

  // 8b. Switching to default session '' succeeds
  const switchOkPromise = new Promise<any>((resolve, reject) => {
   ws1.once('message', data => resolve(JSON.parse(data.toString())));
   ws1.once('error', reject);
  });
  ws1.send(JSON.stringify({ type: 'switch_session', sessionId: '' }));
  const switchOkMsg = await switchOkPromise;
  assert.equal(switchOkMsg.type, 'switch_ok');
  assert.equal(switchOkMsg.sessionId, '');

  // 9. Cross-origin WebSocket upgrade rejection
  const wsEvil = new WebSocket(wsUrl + '?token=' + encodeURIComponent(token), {
   headers: { Origin: 'https://evil.test' },
  });
  const evilResult = await new Promise<string>((resolve) => {
   wsEvil.once('error', err => resolve('error:' + (err as any).message));
   wsEvil.once('unexpected-response', (_, res) => resolve('status:' + res.statusCode));
   wsEvil.once('open', () => resolve('opened'));
  });
  assert.match(evilResult, /(status:403|error)/);

  // Clean up sockets
  ws1.close();
  ws2.close();
  wsEvil.close();
 } finally {
  await transport.stop();
 }
});

test('handles non-object and null JSON payloads gracefully on WebSocket and HTTP endpoints without crashing', async () => {
 const storeDir = join(tmpdir(), 'mochi-null-crash-test-' + randomUUID());
 const sessionsStore = new SessionsStore(storeDir);
 const token = 'crash-test-token-789';
 let receivedMessage: IncomingMessage | undefined;
 const transport = new DebugWebTransport(
  { host: '127.0.0.1', port: 0, owner: '123', token },
  { tunnelEnabled: false, sessions: sessionsStore }
 );
 await transport.start(m => { receivedMessage = m; });

 const base = `http://127.0.0.1:${transport.port}`;
 const wsUrl = `ws://127.0.0.1:${transport.port}/ws`;
 const authHeaders = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };

 try {
  // 1. HTTP: POST /api/sessions with non-object / null payloads
  for (const nonObjBody of ['null', '123', 'true', '[1, 2]']) {
   const res = await fetch(base + '/api/sessions', {
    method: 'POST',
    headers: authHeaders,
    body: nonObjBody,
   });
   assert.equal(res.status, 400);
   const data = await res.json() as any;
   assert.equal(data.error, 'Invalid JSON object');
  }

  // 2. HTTP: POST /messages with non-object / null payloads
  for (const nonObjBody of ['null', '123', 'true', '[1, 2]']) {
   const res = await fetch(base + '/messages', {
    method: 'POST',
    headers: authHeaders,
    body: nonObjBody,
   });
   assert.equal(res.status, 400);
   const data = await res.json() as any;
   assert.equal(data.error, 'Invalid JSON object');
  }

  // 3. WebSocket: unauthenticated client sending non-object / null payloads
  const wsUnauth = new WebSocket(wsUrl);
  await new Promise(r => wsUnauth.once('open', r));

  for (const payload of ['null', '123', 'true', '[1, 2]']) {
   const msgPromise = new Promise<any>((resolve, reject) => {
    wsUnauth.once('message', data => resolve(JSON.parse(data.toString())));
    wsUnauth.once('error', reject);
   });
   wsUnauth.send(payload);
   const msg = await msgPromise;
   assert.deepEqual(msg, { type: 'error', error: 'Invalid message format' });
  }

  // Verify unauthenticated client can still authenticate afterwards
  const authOkPromise = new Promise<any>((resolve, reject) => {
   wsUnauth.once('message', data => resolve(JSON.parse(data.toString())));
   wsUnauth.once('error', reject);
  });
  wsUnauth.send(JSON.stringify({ type: 'auth', token }));
  const authOkMsg = await authOkPromise;
  assert.deepEqual(authOkMsg, { type: 'auth_ok' });
  wsUnauth.close();

  // 4. WebSocket: authenticated client sending non-object / null payloads
  const wsAuth = new WebSocket(wsUrl + '?token=' + encodeURIComponent(token));
  await new Promise<any>((resolve, reject) => {
   wsAuth.once('message', data => resolve(JSON.parse(data.toString())));
   wsAuth.once('error', reject);
  });

  for (const payload of ['null', '123', 'true', '[1, 2]']) {
   const msgPromise = new Promise<any>((resolve, reject) => {
    wsAuth.once('message', data => resolve(JSON.parse(data.toString())));
    wsAuth.once('error', reject);
   });
   wsAuth.send(payload);
   const msg = await msgPromise;
   assert.deepEqual(msg, { type: 'error', error: 'Invalid message format' });
  }

  // Verify server and connection are still fully healthy and functional
  const chatPromise = new Promise<any>((resolve, reject) => {
   wsAuth.once('message', data => resolve(JSON.parse(data.toString())));
   wsAuth.once('error', reject);
  });
  wsAuth.send(JSON.stringify({ type: 'chat', text: 'Server is fully healthy' }));
  const chatMsg = await chatPromise;
  assert.equal(chatMsg.type, 'message');
  assert.equal(chatMsg.text, 'Server is fully healthy');
  assert.equal(receivedMessage?.text, 'Server is fully healthy');

  // 5. Subsequent normal HTTP calls still succeed
  const getSessionsRes = await fetch(base + '/api/sessions', { headers: authHeaders });
  assert.equal(getSessionsRes.status, 200);

  wsAuth.close();
 } finally {
  await transport.stop();
  await fs.rm(storeDir, { recursive: true, force: true });
 }
});

test('Hermes 3-panel static frontend assets are served with proper headers and DOM landmarks', async () => {
 const token = 'frontend-test-token';
 const transport = new DebugWebTransport(
  { host: '127.0.0.1', port: 0, owner: '123', token },
  { tunnelEnabled: false }
 );
 await transport.start(() => {});
 try {
  const base = `http://127.0.0.1:${transport.port}`;

  // 1. GET / serves static/index.html
  const rootRes = await fetch(base + '/');
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get('content-type'), 'text/html; charset=utf-8');
  const html = await rootRes.text();
  assert.match(html, /<title>Mochi<\/title>/);

  // Verify all 22 required DOM landmarks and IDs
  const requiredIds = [
   'sidebar', 'btnNewChat', 'sessionSearch', 'sessionList',
   'mainPanel', 'activeSessionTitle', 'sessionStatus', 'btnWorkspacePanelEdgeToggle',
   'messages', 'msgInner', 'scrollToBottomBtn', 'composerWrap', 'chatForm', 'messageInput', 'btnSend',
   'rightPanel', 'btnUpDir', 'btnRefreshFiles', 'breadcrumbBar', 'fileTree', 'previewArea', 'btnBackToTree'
  ];
  for (const id of requiredIds) {
   assert.ok(html.includes(`id="${id}"`), `Missing ID in static/index.html: ${id}`);
  }

  // 2. GET /static/style.css serves Hermes stylesheet
  const cssRes = await fetch(base + '/static/style.css');
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get('content-type'), 'text/css; charset=utf-8');
  const css = await cssRes.text();
  assert.match(css, /--user-bubble-bg/);
  assert.match(css, /--user-bubble-text/);
  assert.match(css, /\.tool-card/);
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /@media \(max-width: 640px\)/);

  // 3. GET /static/app.js serves JavaScript module
  const appRes = await fetch(base + '/static/app.js');
  assert.equal(appRes.status, 200);
  assert.equal(appRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
  const appJs = await appRes.text();
  assert.match(appJs, /connectWebSocket/);
  assert.match(appJs, /fetchWithAuth/);

  // 4. GET /static/sessions.js serves sessions module
  const sessionsRes = await fetch(base + '/static/sessions.js');
  assert.equal(sessionsRes.status, 200);
  assert.equal(sessionsRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
  const sessionsJs = await sessionsRes.text();
  assert.match(sessionsJs, /loadSessions/);
  assert.match(sessionsJs, /createSession/);
  assert.match(sessionsJs, /switchSession/);

  // 5. GET /static/chat.js serves chat module
  const chatRes = await fetch(base + '/static/chat.js');
  assert.equal(chatRes.status, 200);
  assert.equal(chatRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
  const chatJs = await chatRes.text();
  assert.match(chatJs, /handleStreamToken/);
  assert.match(chatJs, /handleToolCall/);
  assert.match(chatJs, /handleToolResult/);
  assert.match(chatJs, /renderMarkdown/);

  // 6. GET /static/workspace.js serves workspace module
  const wsRes = await fetch(base + '/static/workspace.js');
  assert.equal(wsRes.status, 200);
  assert.equal(wsRes.headers.get('content-type'), 'application/javascript; charset=utf-8');
  const wsJs = await wsRes.text();
  assert.match(wsJs, /loadDirectory/);
  assert.match(wsJs, /inspectFile/);
 } finally {
  await transport.stop();
 }
});

test('static/chat.js renderMarkdown correctly handles code blocks, inline code, and URLs with underscores without corruption', async () => {
 const chatModule = await import('../static/chat.js');
 const renderMarkdown = chatModule.renderMarkdown;

 // 1. Fenced code block renders styled container and language badge, no placeholder corruption
 const codeBlockOut = renderMarkdown('```python\nprint(123)\n```');
 assert.ok(codeBlockOut.includes('code-block-wrap'), 'Must include code-block-wrap wrapper');
 assert.ok(codeBlockOut.includes('language-python'), 'Must include language-python class');
 assert.ok(codeBlockOut.includes('print(123)'), 'Must include code content');
 assert.ok(!codeBlockOut.includes('CODE</em>BLOCK'), 'Must not corrupt placeholder with em tags');
 assert.ok(!codeBlockOut.includes('__CODE_BLOCK_'), 'Must not contain raw placeholder');

 // 2. Inline code with underscores preserves underscores and does not trigger italics
 const inlineOut = renderMarkdown('`user_name_id`');
 assert.ok(inlineOut.includes('user_name_id'), 'Must preserve user_name_id verbatim');
 assert.ok(!inlineOut.includes('<em>'), 'Must not convert underscores inside backticks to em tags');

 // 3. Markdown links with underscores in URL preserve URL intact
 const linkOut = renderMarkdown('[Profile](https://example.com/user_profile_123)');
 assert.ok(linkOut.includes('https://example.com/user_profile_123'), 'Must preserve URL with underscores');
 assert.ok(!linkOut.includes('<em>'), 'Must not italicize underscores inside URLs');

 // 4. Combined complex markdown
 const complexMd = [
  '# Test Header',
  'Here is `inline_code_one` and **bold** with _italic_.',
  'Link: [Docs](https://example.com/api_v1_reference?sort_by=id)',
  '```typescript',
  'const test_var: string = "hello_world";',
  '```'
 ].join('\n\n');
 const complexOut = renderMarkdown(complexMd);
 assert.ok(complexOut.includes('<h1>Test Header</h1>'));
 assert.ok(complexOut.includes('<code class="inline-code">inline_code_one</code>'));
 assert.ok(complexOut.includes('<strong>bold</strong>'));
 assert.ok(complexOut.includes('<em>italic</em>'));
 assert.ok(complexOut.includes('href="https://example.com/api_v1_reference?sort_by=id"'));
 assert.ok(complexOut.includes('code-block-wrap'));
 assert.ok(complexOut.includes('const test_var: string = &quot;hello_world&quot;;'));
});

