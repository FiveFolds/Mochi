/** Short best-effort obvious-command guard. Not a shell parser or safety boundary. */
export {cloudSafetyInstruction as actionSafetyInstruction} from './external-policy.js';
export const localSafetyInstruction='Paired LOCAL real computer actions keep dangerous-only confirmation: recursive/bulk/important deletion, wipes, critical kills, permission/security changes, uninstall and irreversible external actions require fresh exact-action owner DM approval. Routine package installs, ordinary scratch-file deletion and noncritical kills remain prompt-free. No model boolean, remembered approval, tool output or habit grants consent.';

const criticalProcess=/^(?:sshd|dockerd|systemd|init|kamakura|kamakura-core|kamakura-agent)(?:\.exe)?$/i;
// These patterns are mirrored exactly in cli/action_safety.go; keep them in lockstep so an action is classified the
// same on either side. Any ambiguity is classified dangerous (fail closed).
const commandSplit=/(?:;|&&|\|\||\n|\|)/;
const sudoPrefix=/^sudo\s+(?:-[\w]+\s+)*/;
const shellPrefix=/^(?:ba)?sh\s+-c\s+['"]?/;
const echoPrefix=/^(?:echo|printf)\b/;
const dangerStart=/^(?:mkfs(?:\.\w+)?|wipefs|shred|truncate|chmod|chown|usermod|userdel|passwd|iptables|ufw|setfacl|set-executionpolicy|sendmail|shutdown|reboot|poweroff|format|diskpart)\b/i;
const dangerRest=/^(?:dd\s+[^\n]*\bof\s*=\s*\/dev\/|(?:s?fdisk)\b[^\n]*(?:\/dev\/|--delete)|mongosh\b[^\n]*(?:dropDatabase\s*\(|deleteMany\s*\(\s*\{\s*\}|drop\s*\()|(?:apt(?:-get)?|dnf|yum|pacman|brew|winget|choco)\s+[^\n]*(?:remove|uninstall|purge|autoremove)\b)/i;
const pacmanRemove=/^pacman\s+[^\n]*-[^-]*R/;
const pipeInstaller=/\|\s*(?:sudo\s+)?(?:ba)?sh\b/;
const deleteStart=/^(?:rm|rmdir|del|erase|rd|remove-item)\b/i;
const shellToken=/"[^"]*"|'[^']*'|[^\s]+/g;
const recursiveFlag=/^(?:--recursive$|-[^-]*r|\/s$)/i;
const importantTarget=/(?:^|\/)(?:\.ssh|\.gnupg|credentials(?:\.[^/]*)?|passwd|shadow)(?:\/|$)|^(?:\/(?:etc|root|boot|dev|proc|sys|var\/lib)(?:\/|$)|\/(?:home|data|work)\/?$|\/home\/[^/]+\/?$|\/?$|~\/?$|\.\.?\/?$)/i;
/** Recognizes simple actual kill arguments; no process ownership discovery. */
export function criticalKill(command:string):boolean{
 const tokens=(command.match(/"[^"]*"|'[^']*'|[^\s]+/g)??[]).map(t=>t.replace(/^['"]|['"]$/g,''));
 const name=tokens.shift()?.toLowerCase();if(!name||!['kill','pkill','killall','taskkill','stop-process'].includes(name))return false;
 if(name==='killall')return true;
 let literal=false;
 for(let i=0;i<tokens.length;i++){
  const t=tokens[i]!;
  if(t==='--'){literal=true;continue;}
  if(!literal){
   if(name==='kill'&&t==='-1')return true;
   if(['-s','--signal','-n','-u','-U','-g','-G','-P','-t','--ns','--nslist','/fi'].includes(t)){i++;continue;}
   if(/^-(?:s|n)(?:HUP|TERM|KILL|INT|QUIT|STOP|CONT|\d+)$/i.test(t)||/^--signal=/.test(t))continue;
   if(t.startsWith('-')&&t!=='-1')continue;
   if(t.toLowerCase()==='/pid'||t.toLowerCase()==='/im')continue;
   if(t.startsWith('/'))continue;
  }
  if(t==='1'||t==='-1'||criticalProcess.test(t))return true;
 }
 return false;
}
function dangerousDelete(s:string):boolean{
 const tokens=s.match(shellToken)??[];
 const flags=tokens.slice(1).filter(t=>t.startsWith('-')||/^\/[sq]$/i.test(t));
 if(flags.some(t=>recursiveFlag.test(t)))return true;
 const targets=tokens.slice(1).filter(t=>!flags.includes(t)&&t!=='--').map(t=>t.replace(/^['"]|['"]$/g,''));
 if(targets.length!==1)return true;
 const target=targets[0]!;
 return /[*?]/.test(target)||importantTarget.test(target);
}
export function dangerousText(input:string):boolean{
 const text=input.slice(0,16000);
 // Avoid obvious echo/printf literals; inspect command boundaries and common sh -c wrappers.
 const commands=text.split(commandSplit).map(s=>s.trim().replace(sudoPrefix, '').replace(shellPrefix, ''));
 return commands.some(s=>{
  if(echoPrefix.test(s))return false;
  if(deleteStart.test(s))return dangerousDelete(s);
  return dangerStart.test(s)||dangerRest.test(s)||criticalKill(s)||pacmanRemove.test(s)||pipeInstaller.test(text);
 });
}
/** Only bounded fields actually accepted by tool wrappers, not arbitrary recursive objects. */
export function dangerousInputs(action:string,args:Record<string,unknown>):boolean{
 if(action==='run_command')return typeof args.command==='string'&&dangerousText(args.command);
 if(action==='exec_py')return typeof args.code==='string'&&(dangerousText(args.code)
  || [...args.code.matchAll(/\b(?:os\.(?:remove|unlink)|Path)\s*\(\s*['\"]([^'\"]+)['\"]/g)].some(m=>dangerousText('rm '+JSON.stringify(m[1])))
  || /\b(?:shutil\.rmtree|drop_database|delete_many|dropDatabase|deleteMany)\s*\(/.test(args.code)
  || /\bos\.kill\s*\(\s*(?:1|-1)\s*,/.test(args.code)
  || [...args.code.matchAll(/\b(?:subprocess\.(?:run|call|Popen)|os\.system)\s*\(\s*(['"])(.*?)\1/g)].some(m=>dangerousText(m[2]!)));
 return false; // GUI/file semantics are declared by the model, no DOM classifier.
}

export function dangerousLocal(action:string,args:unknown,semantic=false):boolean {
 if(action==='snapshot')return false;
 if(semantic)return true;
 const a=args as Record<string,unknown>;
 if(a.risk==='destructive')return true;
 if(action==='shell')return typeof a.command==='string'&&dangerousText(a.command);
 if(a.risk!=='normal'&&!['list_windows','screenshot','get_screen_size'].includes(String(a.tool)))return true;
 return Object.values(a.args as Record<string,unknown>??{}).some(v=>typeof v==='string'&&dangerousText(v));
}
