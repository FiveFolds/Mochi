import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ContactsStore,contactsStore,contactTools,findContacts,normalizeContactPhone} from '../src/contacts.js';
import {PeopleStore,type Person} from '../src/people.js';
import {bindLocalDM} from '../src/local-dm-context.js';
import {config} from '../src/config.js';
import type {IncomingMessage} from '../src/types.js';

const options={toolCallId:'t',messages:[]};
const person=(overrides:Partial<Person>):Person=>({chat:'discord:channel:1569047250284585123',id:'discord-guest:123456789012345678',name:'makieify',nickname:'spa membership',details:['goes by tray','runs their own git server'],read:['seems chill'],withYou:'teases her',updatedAt:100,through:90,...overrides});

test('contacts list combines group-chat names, nicknames and owner-saved numbers',()=>{
 const dir=mkdtempSync(join(tmpdir(),'contacts-'));
 try{
  const peoplePath=join(dir,'people.json'),contactsPath=join(dir,'contacts.json');
  const people=new PeopleStore(peoplePath,()=> 'owner1');
  people.put(person({}));
  people.put(person({chat:'discord:channel:1502702379903095026',nickname:'goes by tray',updatedAt:200}));
  const contacts=new ContactsStore(contactsPath);
  const before=findContacts('owner1','Trayven',8,{contacts,people});
  assert.equal(before.length,1);
  assert.equal(before[0]!.name,'makieify');
  assert.ok(before[0]!.aliases.some(alias=>alias.toLowerCase()==='tray'),before[0]!.aliases.join(','));
  assert.equal(before[0]!.phone,undefined);
  const saved=contacts.save('owner1',{name:'Trayven',aliases:['tray'],phone:'+1 (555) 123-4567',notes:'friend from anime gc'});
  assert.equal(saved.phone,'+15551234567');
  const after=findContacts('owner1','Trayven',8,{contacts,people});
  assert.equal(after.length,1);
  assert.equal(after[0]!.phone,'+15551234567');
  assert.ok(after[0]!.aliases.some(alias=>alias.toLowerCase()==='trayven'));
  assert.equal(normalizeContactPhone('+1 555 123 4567'),'+15551234567');
  assert.equal(normalizeContactPhone('not a number'),undefined);
  assert.throws(()=>contacts.save('owner1',{name:'Bad',phone:'123'}),/international format/);
  const updated=contacts.save('owner1',{name:'Trayven',aliases:['tray','trayv'],phone:'+15551234567'});
  assert.equal(updated.id,saved.id);
  assert.ok(updated.aliases.includes('trayv'));
  const waPeople=new PeopleStore(join(dir,'wa-people.json'),()=> 'owner1');
  waPeople.put(person({chat:'whatsapp:120363431466297037@g.us',id:'wa-guest:13212020123@s.whatsapp.net',name:'Trayvens',nickname:'passport husband',details:['runs their own agent under the name makeify'],updatedAt:300}));
  const wa=findContacts('owner1','Trayven',8,{contacts:new ContactsStore(join(dir,'empty-contacts.json')),people:waPeople});
  assert.equal(wa.length,1);
  assert.equal(wa[0]!.name,'Trayvens');
  assert.equal(wa[0]!.phone,'+13212020123');
  assert.equal(wa[0]!.platform,'whatsapp');
  assert.equal(wa[0]!.handle,'13212020123');
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('find_contact and save_contact are owner-only and resolve group-chat aliases',async()=>{
 const owner='1000001';
 const added=!config.sandbox.allowed.has(owner);if(added)config.sandbox.allowed.add(owner);
 const group='channel:1569047250284585123';
 writeFileSync(join(config.dataDir,'discord-groups.json'),JSON.stringify({[group]:{enabledBy:owner,at:1}}));
 writeFileSync(join(config.dataDir,'people.json'),JSON.stringify({[`discord:${group}|discord-guest:123456789012345678`]:person({chat:`discord:${group}`})}));
 try{rmSync(join(config.dataDir,'contacts.json'),{force:true});}catch{}
 const direct:IncomingMessage={transport:'whatsapp',chatId:'15550000000@s.whatsapp.net',id:'m1',senderId:owner,sender:'owner',text:'who is Trayven',isGroup:false,addressed:true,timestamp:0,authenticatedOwner:true};
 bindLocalDM(direct,()=>true,async()=>({}));
 try{
  assert.equal(Object.hasOwn(contactTools({...direct,isGroup:true,authenticatedOwner:false}),'find_contact'),false);
  assert.equal(Object.hasOwn(contactTools({...direct,authenticatedOwner:false}),'find_contact'),false);
  const tools=contactTools(direct) as Record<string,{execute:(i:object,o:object)=>Promise<any>}>;
  const found=await tools.find_contact!.execute({query:'Trayven'},options);
  assert.equal(found.contacts.length,1);
  assert.equal(found.contacts[0].name,'makieify');
  assert.ok(found.contacts[0].aliases.includes('tray'));
  const saved=await tools.save_contact!.execute({name:'Trayven',aliases:['tray'],phone:'+15551234567',notes:'anime gc friend'},options);
  assert.equal(saved.saved,true);
  const after=await tools.find_contact!.execute({query:'Trayven'},options);
  assert.equal(after.contacts[0].phone,'+15551234567');
  assert.match(after.contacts[0].aliases.join(','),/Trayven/i);
 }finally{
  try{rmSync(join(config.dataDir,'contacts.json'),{force:true});}catch{}
  if(added)config.sandbox.allowed.delete(owner);
 }
});
