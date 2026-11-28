import {createHash} from 'node:crypto';
import {hasCredentials} from './credentials.js';
export const TRANSFER_MAX_BYTES=8*1024*1024;
export function transferPath(input:string):string {
 const path=input.startsWith('/work/')?input.slice(6):input;
 // Each rule says what is wrong, so a worker can fix the name instead of guessing.
 if(path.length>240||!path)throw new Error('The path must be 1-240 characters inside /work');
 if(!path.split('/').every(s=>/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(s)))throw new Error('File and folder names may only use letters, digits, ".", "-" and "_" (no spaces, brackets or leading dots): copy the file to a name like reel_audio.mp3 first');
 if(/(?:^|[\/_.-])(?:credentials?|secrets?|tokens?|passwords?|passwd|shadow|cookies?|private|id_rsa|id_ed25519|\.env|system|proc|dev|etc|root|home)(?:$|[\/_.-])/i.test(path)||hasCredentials(path))throw new Error('Files with secret-like names (credentials, tokens, passwords, cookies, private keys, .env, system paths) are not transferable');
 return path;
}
// openat/no-follow for EVERY component; pinned descriptor; nonblocking to reject pipes,
// bounded pre/post stat and chunked read. Reject nested mounts incl same-device binds.
export const workspaceReadPython=String.raw`
import os,sys,stat,json,base64,hashlib
def recent(root):
 found=[];dirs=[];seen=[0]
 def scan(fd,prefix):
  with os.scandir(fd) as entries:
   for e in entries:
    seen[0]+=1
    if seen[0]>3000:return
    if e.name.startswith('.'):continue
    try:
     s=e.stat(follow_symlinks=False)
     if stat.S_ISREG(s.st_mode):found.append((s.st_mtime_ns,prefix+e.name,s.st_size))
     elif stat.S_ISDIR(s.st_mode) and not prefix:dirs.append(e.name)
    except OSError:pass
 try:
  scan(root,'')
  for name in dirs[:32]:
   sub=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=root)
   try:scan(sub,name+'/')
   finally:os.close(sub)
 except OSError:pass
 found.sort(reverse=True)
 return [{'path':p,'bytes':b} for _,p,b in found[:8]]
try:
 p=sys.argv[1];cap=int(sys.argv[2])
 parts=p.split('/')
 if not parts or any(not s or s in ('.','..') or s.startswith('.') for s in parts): raise ValueError()
 root=os.open('/work',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 fd=root; opened=[root]
 try:
  mounts=open('/proc/self/mountinfo').read().splitlines()
  for line in mounts:
   mount=line.split(' - ')[0].split()[4]
   for code,char in [('\\040',' '),('\\011','\t'),('\\012','\n'),('\\134','\\')]: mount=mount.replace(code,char)
   if mount.startswith('/work/') and (('/work/'+p)==mount or ('/work/'+p).startswith(mount+'/')): raise ValueError()
  for i,part in enumerate(parts):
   flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK
   if i<len(parts)-1: flags|=os.O_DIRECTORY
   try:fd=os.open(part,flags,dir_fd=fd)
   except FileNotFoundError:
    print(json.dumps({'error':'missing','recent':recent(root)}));sys.exit(1)
   opened.append(fd)
   if os.fstat(fd).st_dev!=os.fstat(root).st_dev: raise ValueError()
  before=os.fstat(fd)
  if stat.S_ISREG(before.st_mode) and before.st_nlink==1 and before.st_size>cap:
   print(json.dumps({'error':'too_large','bytes':before.st_size}));sys.exit(1)
  if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or not 0<before.st_size<=cap: raise ValueError()
  chunks=[];count=0
  while True:
   b=os.read(fd,min(65536,cap+1-count))
   if not b:break
   count+=len(b)
   if count>cap:raise ValueError()
   chunks.append(b)
  after=os.fstat(fd)
  if (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns)!=(after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns) or count!=before.st_size:raise ValueError()
  data=b''.join(chunks)
  print(json.dumps({'data':base64.b64encode(data).decode(),'sha256':hashlib.sha256(data).hexdigest(),'bytes':count}))
 finally:
  for n in reversed(opened):os.close(n)
except Exception:
 print(json.dumps({'error':'Workspace file read denied or unavailable'}));sys.exit(1)
`;
const sendable=(path:string)=>{try{transferPath(path);return true;}catch{return false;}};
/** The reader's own reason for refusing, when it is one the caller can act on: a file over the send limit, or no such file. */
export function workspaceReadRefusal(output:string,cap:number):string|undefined{
 const mb=(n:number)=>(n/1048576).toFixed(1);
 try{
  const v=JSON.parse(output.trim().split('\n').pop()??'');
  if(v?.error==='too_large'&&Number.isSafeInteger(v.bytes))return `The file is ${mb(v.bytes)} MB and chat uploads are limited to ${mb(cap)} MB. Make a smaller copy under that (ffmpeg with a higher -crf or lower resolution for video, a lower bitrate for audio, zip -9 for documents) and send that instead.`;
  // A guessed name got "Workspace file read failed" and a worker just to find the file (Nov 28): name what is there.
  if(v?.error==='missing'){
   const files=(Array.isArray(v.recent)?v.recent:[]).filter((f:{path?:unknown;bytes?:unknown})=>typeof f?.path==='string'&&Number.isSafeInteger(f.bytes)&&sendable(f.path)).slice(0,6)
    .map((f:{path:string;bytes:number})=>`${f.path} (${mb(f.bytes)} MB${f.bytes>cap?', too big to send':''})`);
   return `There is no file at that path in /work.${files.length?` The newest files there: ${files.join(', ')}. Call send_file again with the right one.`:''}`;
  }
 }catch{}
 return undefined;
}
export interface WorkspaceBytes {data:Buffer;sha256:string;bytes:number;path:string;box:string}
export function decodeWorkspaceBytes(output:string,path:string,box:string,cap:number):WorkspaceBytes {
 const v=JSON.parse(output);if(v.error||typeof v.data!=='string'||v.data.length>Math.ceil(cap/3)*4+4)throw new Error('Workspace file read denied or unavailable');
 const data=Buffer.from(v.data,'base64');
 if(!data.length||data.length>cap||data.toString('base64')!==v.data||v.bytes!==data.length||createHash('sha256').update(data).digest('hex')!==v.sha256)throw new Error('Workspace file size or integrity failure');
 // Best-effort recognizable secret content exclusion, not arbitrary secret detection.
 if(hasCredentials(data.toString('utf8')))throw new Error('Credential-like file contents cannot be transferred');
 return {data,sha256:v.sha256,bytes:data.length,path,box};
}
