import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {privateAuth} from '../src/whatsapp-auth.js';

// Nov 18: a core crash left process.lock naming pid 6, and every container start runs as pid 6 again, so the stale
// lock looked alive and core crash-looped on "WhatsApp auth is already in use". The directory lives under the checkout:
// a sandboxed or macOS temp dir sits below a world-writable or symlinked ancestor, which privateAuth rightly refuses.
test('a stale lock naming our own pid is taken over; a lock held by another live process is not',async()=>{
 const base=join(process.cwd(),'node_modules','.cache');await mkdir(base,{recursive:true});
 const root=await mkdtemp(join(base,'wa-lock-'));const dir=join(root,'auth');
 try{
  const first=await privateAuth(dir,true);await first.saveCreds();await first.close();
  const lock=join(dir,'process.lock'),old=new Date(Date.now()-120000);
  await writeFile(lock,String(process.pid),{mode:0o600});await utimes(lock,old,old);
  const second=await privateAuth(dir);await second.close();
  await writeFile(lock,String(process.ppid),{mode:0o600});await utimes(lock,old,old);
  await assert.rejects(privateAuth(dir),/already in use/);
 }finally{await rm(root,{recursive:true,force:true});}
});
