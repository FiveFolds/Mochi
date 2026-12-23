import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tool,type ToolSet} from 'ai';
import {z} from 'zod';
import {config} from './config.js';
import {contextOwner} from './owner-context.js';
import {canWork} from './work-tools.js';
import {peopleStore,type PeopleStore,type Person} from './people.js';
import type {IncomingMessage} from './types.js';

export interface SavedContact {
 id:string;
 owner:string;
 name:string;
 aliases:string[];
 phone?:string;
 notes?:string;
 updatedAt:number;
}

export interface ContactMatch {
 id:string;
 name:string;
 aliases:string[];
 phone?:string;
 notes?:string;
 platform?:string;
 handle?:string;
 groups:string[];
 details:string[];
 saved:boolean;
 updatedAt:number;
}

interface ContactFile {version:1;owners:Record<string,SavedContact[]>}
export type ContactsFile={version:1;owners:Record<string,SavedContact[]>};

export function normalizeContactPhone(value:string):string|undefined{
 const raw=value.trim().replace(/[\s().-]/g,'');
 if(!/^\+?[0-9]{7,15}$/.test(raw))return undefined;
 return `+${raw.replace(/^\+/,'')}`;
}

const clean=(value:string,max:number)=>value.replace(/\s+/g,' ').trim().slice(0,max);
const lower=(value:string)=>value.toLowerCase().trim();

export class ContactsStore {
 constructor(private readonly file=join(config.dataDir,'contacts.json')){}
 private read():ContactFile{
  try{
   const raw=JSON.parse(readFileSync(this.file,'utf8')) as Partial<ContactFile>|unknown;
   if(!raw||typeof raw!=='object'||Array.isArray(raw))return {version:1,owners:{}};
   const owners=(raw as ContactFile).owners;
   if(!owners||typeof owners!=='object'||Array.isArray(owners))return {version:1,owners:{}};
   return {version:1,owners};
  }catch{return {version:1,owners:{}};}
 }
 private write(data:ContactFile):void{
  const tmp=this.file+'.tmp';
  writeFileSync(tmp,JSON.stringify(data),{mode:0o600});
  renameSync(tmp,this.file);
 }
 list(owner:string):SavedContact[]{return (this.read().owners[owner]??[]).map(contact=>({...contact,aliases:[...contact.aliases]}));}
 save(owner:string,input:{name:string;aliases?:string[];phone?:string;notes?:string}):SavedContact{
  const name=clean(input.name,80);
  if(!name)throw new Error('Contact name is required');
  const aliases=[...new Map((input.aliases??[]).map(alias=>clean(alias,40)).filter(Boolean).map(alias=>[lower(alias),alias])).values()].slice(0,10);
  const phone=input.phone===undefined?undefined:normalizeContactPhone(input.phone);
  if(input.phone!==undefined&&!phone)throw new Error('Enter a phone number in international format, e.g. +15551234567');
  const notes=input.notes===undefined?undefined:clean(input.notes,300);
  const data=this.read();
  const list=data.owners[owner]??[];
  const names=new Set([lower(name),...aliases.map(lower)]);
  const existing=list.find(contact=>{
   const known=new Set([lower(contact.name),...contact.aliases.map(lower)]);
   return [...names].some(n=>known.has(n))||(phone&&contact.phone===phone);
  });
  let saved:SavedContact;
  if(existing){
   const existingNames=new Set([lower(existing.name),...existing.aliases.map(lower)]);
   const mergedAliases=[...existing.aliases];
   if(lower(name)!==lower(existing.name)&&!mergedAliases.some(a=>lower(a)===lower(existing.name)))mergedAliases.push(existing.name);
   for(const alias of aliases)if(!mergedAliases.some(a=>lower(a)===lower(alias))&&!existingNames.has(lower(alias)))mergedAliases.push(alias);
   saved={...existing,name,aliases:mergedAliases.slice(0,10),...(phone?{phone}:existing.phone?{phone:existing.phone}:{}),...(notes!==undefined?{notes}:existing.notes!==undefined?{notes:existing.notes}:{}),updatedAt:Date.now()};
   list[list.indexOf(existing)]=saved;
  }else{
   saved={id:randomUUID(),owner,name,aliases,updatedAt:Date.now(),...(phone?{phone}:{}),...(notes?{notes}:{})};
   list.push(saved);
  }
  data.owners[owner]=list;
  this.write(data);
  return {...saved,aliases:[...saved.aliases]};
 }
}

let defaultContacts:ContactsStore|undefined;
export const contactsStore=()=>defaultContacts??=new ContactsStore();

function aliasesFromDetails(details:readonly string[]):string[]{
 const aliases:string[]=[];
 for(const detail of details){
  for(const pattern of [/\bgoes by ([^,.;/]+)/gi,/\bknown as ([^,.;/]+)/gi,/\bcalled ([^,.;/]+)/gi,/\bnicknamed ([^,.;/]+)/gi]){
   for(const match of detail.matchAll(pattern)){
    const alias=clean(match[1]??'',40);
    if(alias&&alias.split(/\s+/).length<=3)aliases.push(alias);
   }
  }
 }
 return aliases;
}

interface ProfileGroup {id:string;name:string;aliases:Set<string>;groups:Set<string>;details:string[];handle?:string;platform?:string;phone?:string;updatedAt:number}

function profileGroups(people:readonly Person[]):ProfileGroup[]{
 const byId=new Map<string,ProfileGroup>();
 const sorted=[...people].sort((a,b)=>a.updatedAt-b.updatedAt);
 for(const person of sorted){
  let entry=byId.get(person.id);
  if(!entry){
   const discord=person.id.startsWith('discord-guest:');
   const whatsapp=person.id.startsWith('wa-guest:');
   const rawHandle=discord||whatsapp?person.id.slice(person.id.indexOf(':')+1):person.id;
   const digits=whatsapp?rawHandle.split('@')[0]?.replace(/[^0-9]/g,''):'';
   const phone=whatsapp&&digits&&/^[0-9]{7,15}$/.test(digits)?`+${digits}`:undefined;
   const handle=whatsapp&&digits?digits:rawHandle;
   entry={id:person.id,name:person.name,aliases:new Set(),groups:new Set(),details:[],updatedAt:person.updatedAt,...(handle?{handle}:{}),platform:discord?'discord':whatsapp?'whatsapp':person.id.includes(':')?person.id.split(':')[0]:undefined,...(phone?{phone}:{})};
   byId.set(person.id,entry);
  }
  if(person.name){entry.name=person.name;entry.aliases.add(person.name);}
  if(person.nickname)entry.aliases.add(person.nickname);
  for(const alias of aliasesFromDetails(person.details))entry.aliases.add(alias);
  for(const detail of person.details)if(detail&&!entry.details.includes(detail))entry.details.push(detail);
  if(person.chat)entry.groups.add(person.chat);
  entry.updatedAt=Math.max(entry.updatedAt,person.updatedAt);
 }
 return [...byId.values()];
}

function normalizeText(value:string):string{
 return value.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
function tokens(value:string):string[]{
 return normalizeText(value).split(' ').filter(token=>token.length>=2);
}
function scoreMatch(entry:Pick<ContactMatch,'name'|'aliases'|'phone'|'details'>,query:string):number{
 const q=normalizeText(query);
 if(!q)return 1;
 if(!q)return 0;
 const qTokens=tokens(query);
 const names=[entry.name,...entry.aliases].map(normalizeText).filter(Boolean);
 let best=0;
 for(const name of names){
  if(name===q)best=Math.max(best,100);
  else if(q.includes(name)||name.includes(q))best=Math.max(best,80);
  const nameTokens=name.split(' ');
  for(const qt of qTokens)for(const nt of nameTokens){
   if(qt===nt)best=Math.max(best,75);
   else if(qt.length>=3&&nt.length>=3&&(qt.startsWith(nt)||nt.startsWith(qt)))best=Math.max(best,65);
  }
 }
 const digits=q.replace(/\D/g,'');
 if(entry.phone&&digits.length>=5&&entry.phone.replace(/\D/g,'').includes(digits))best=Math.max(best,100);
 if(!best&&q.length>=4)for(const detail of entry.details){
  if(normalizeText(detail).includes(q))best=Math.max(best,30);
 }
 return best;
}

export function findContacts(owner:string,query='',limit=12,deps:{contacts?:ContactsStore;people?:PeopleStore}={}):ContactMatch[]{
 const store=deps.contacts??contactsStore(), people=(deps.people??peopleStore()).list(owner);
 const saved=store.list(owner);
 const profiles=profileGroups(people);
 const entries:ContactMatch[]=profiles.map(profile=>{
  const names=new Set([profile.name,...profile.aliases].map(lower));
  const linked=saved.find(contact=>[lower(contact.name),...contact.aliases.map(lower)].some(name=>names.has(name)));
  const mergedAliases=[...profile.aliases,...(linked?[linked.name,...linked.aliases]:[])];
  return {
   id:profile.id,name:profile.name,
   aliases:[...new Set(mergedAliases.filter(alias=>lower(alias)!==lower(profile.name)))].slice(0,12),
   ...(linked?.phone?{phone:linked.phone}:profile.phone?{phone:profile.phone}:{}),
   ...(linked?.notes?{notes:linked.notes}:{}),
   ...(profile.platform?{platform:profile.platform}:{}),
   ...(profile.handle?{handle:profile.handle}:{}),
   groups:[...profile.groups].slice(0,8),
   details:profile.details.slice(0,5),
   saved:Boolean(linked),
   updatedAt:profile.updatedAt,
  };
 });
 for(const contact of saved){
  const names=new Set([lower(contact.name),...contact.aliases.map(lower)]);
  const merged=entries.some(entry=>[lower(entry.name),...entry.aliases.map(lower)].some(name=>names.has(name)));
  if(merged)continue;
  entries.push({
   id:contact.id,name:contact.name,aliases:contact.aliases.filter(alias=>lower(alias)!==lower(contact.name)),
   ...(contact.phone?{phone:contact.phone}:{}),...(contact.notes?{notes:contact.notes}:{}),
   groups:[],details:[],saved:true,updatedAt:contact.updatedAt,
  });
 }
 const q=query.trim();
 if(!q)return entries.sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,limit);
 return entries.map(entry=>({entry,score:scoreMatch(entry,q)})).filter(item=>item.score>0)
  .sort((a,b)=>b.score-a.score||b.entry.updatedAt-a.entry.updatedAt).slice(0,limit).map(item=>item.entry);
}

function publicContact(contact:ContactMatch){
 return {
  name:contact.name,
  aliases:contact.aliases.slice(0,6),
  ...(contact.phone?{phone:contact.phone}:{}),
  ...(contact.notes?{notes:contact.notes}:{}),
  ...(contact.platform?{platform:contact.platform}:{}),
  ...(contact.handle?{handle:contact.handle}:{}),
  ...(contact.groups.length?{groups:contact.groups}:{}),
  ...(contact.details.length?{details:contact.details}:{}),
  ...(contact.saved?{saved:true}:{}),
 };
}

export function contactTools(incoming:IncomingMessage):ToolSet{
 const owner=contextOwner(incoming);
 if(!owner||!canWork(incoming))return {};
 return {
  find_contact:tool({
   description:'Look up people in your contacts list: names, nicknames/aliases, platform handles, what you know from group chats, and any saved phone number. Built from people you have talked with in group chats plus contacts the owner explicitly saved. Use when the owner mentions someone by name or nickname, asks who someone is, or asks you to call/message someone and you need their number. If no phone number is saved, tell the owner what you know and ask for the number; never start a worker or use computer control to hunt for a phone number.',
   inputSchema:z.object({query:z.string().trim().max(120).default('').describe('Name, nickname, or phone digits to look up. Leave empty to list recent contacts.')}),
   execute:async({query})=>{
    const contacts=findContacts(owner,query,12).map(publicContact);
    return {contacts,...(contacts.length?{}:{note:query?`No contact matches "${query}".`:'No contacts saved yet.'})};
   },
  }),
  save_contact:tool({
   description:'Save or update a contact in the owner\'s contacts list: name, nicknames/aliases, phone number (international format) and short notes. Use only when the authenticated owner explicitly asks you to remember/save a person, nickname, or number, or gives you someone\'s number. Never save numbers guessed from guest messages; only what the owner explicitly provides.',
   inputSchema:z.object({
    name:z.string().trim().min(1).max(80).describe('Name to show for the contact.'),
    aliases:z.array(z.string().trim().min(1).max(40)).max(10).optional().describe('Other names/nicknames the owner or others use for them.'),
    phone:z.string().trim().min(7).max(32).optional().describe('Phone number in international format, e.g. +15551234567.'),
    notes:z.string().trim().max(300).optional().describe('Short useful note, e.g. "tuition teacher" or "met in anime gc".'),
   }),
   execute:async({name,aliases,phone,notes})=>{
    try{
     const saved=contactsStore().save(owner,{name,aliases,phone,notes});
     return {saved:true,contact:{name:saved.name,aliases:saved.aliases,...(saved.phone?{phone:saved.phone}:{}),...(saved.notes?{notes:saved.notes}:{})}};
    }catch(error){return {saved:false,reason:String((error as Error)?.message??error).slice(0,200)};}
   },
  }),
 };
}
