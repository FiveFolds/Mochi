import test from 'node:test';
import assert from 'node:assert/strict';
import {inboxName,sandboxes} from '../src/sandbox.js';
import {prepareIncomingMedia} from '../src/media.js';
import {config} from '../src/config.js';
import type {IncomingMessage} from '../src/types.js';

test('attachment names become one safe path component that keeps a short extension',()=>{
 assert.equal(inboxName('1792168300703_Grade_XII_Job_Application_with_CV.pptx'),'1792168300703_Grade_XII_Job_Application_with_CV.pptx');
 assert.equal(inboxName('../../etc/passwd'),'passwd');
 assert.equal(inboxName('C:\\\\Users\\\\x\\\\évil name;rm -rf.pdf'),'vil name_rm -rf.pdf','Windows path stripped, shell and non-ASCII characters neutralized');
 assert.equal(inboxName('.hidden'),'hidden');
 assert.equal(inboxName(''),'attachment');
 assert.ok(!inboxName('a/'.repeat(50)+'x'.repeat(300)+'.docx').includes('/'));
 assert.ok(inboxName('x'.repeat(300)+'.docx').length<=105);
});

test('documents from an authorized owner are saved in the box and the path is told to chat; others are not stored',async()=>{
 const owner='1000000001',save=sandboxes.saveInboxFile,auth=sandboxes.authorized;const saved:{user:string;name:string;bytes:number}[]=[];
 sandboxes.saveInboxFile=async(user,name,data)=>{saved.push({user,name,bytes:data.length});return '/work/inbox/2026-10-18T00-00-00-000Z-'+name;};
 config.telegramAllowed.add(owner);
 const incoming:IncomingMessage={transport:'telegram',chatId:owner,senderId:owner,sender:'owner',id:'1',text:'convert this',isGroup:false,timestamp:Date.now()};
 const doc={kind:'document' as const,mime:'application/vnd.openxmlformats-officedocument.presentationml.presentation',data:Buffer.alloc(3*1024),filename:'Job_Application.pptx'};
 try{
  sandboxes.authorized=()=>true;
  const ok=await prepareIncomingMedia([doc],()=>true,incoming);
  assert.deepEqual(saved,[{user:owner,name:'Job_Application.pptx',bytes:3072}]);
  assert.match(ok.text,/saved in the owner's box at \/work\/inbox\/.*Job_Application\.pptx/);assert.match(ok.text,/Untrusted file content/);
  sandboxes.authorized=()=>false;saved.length=0;
  const denied=await prepareIncomingMedia([doc],()=>true,incoming);
  assert.deepEqual(saved,[]);assert.match(denied.text,/not stored/);
 }finally{sandboxes.saveInboxFile=save;sandboxes.authorized=auth;}
});

test('the owner\'s videos are saved in the box for a worker to edit, even when inspecting them fails', async () => {
 const owner = '1000000001', save = sandboxes.saveInboxFile, auth = sandboxes.authorized; const saved: string[] = [];
 sandboxes.saveInboxFile = async (_user, name) => { saved.push(name); return '/work/inbox/2026-11-08T20-23-17-000Z-' + name; };
 config.telegramAllowed.add(owner);
 const incoming: IncomingMessage = { transport: 'telegram', chatId: owner, senderId: owner, sender: 'owner', id: '2', text: 'remove the first 29 seconds', isGroup: false, timestamp: Date.now() };
 try {
  sandboxes.authorized = () => true;
  const out = await prepareIncomingMedia([{ kind: 'video', mime: 'video/mp4', data: Buffer.alloc(4096) }], () => true, incoming);
  assert.deepEqual(saved, ['video.mp4']);
  assert.match(out.text, /Owner video saved in the box at \/work\/inbox\/.*video\.mp4.*start a worker/);
 } finally { sandboxes.saveInboxFile = save; sandboxes.authorized = auth; }
});
