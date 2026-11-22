import {rows,sqlite,row,put,remove,type SqliteTable} from '../src/sqlite.js';
// Test-only inspection and corruption fixtures. No runtime query emulation.
export async function storedRows(domain:SqliteTable,scope:Record<string,unknown>={}):Promise<any[]> {
 const all=scope.ns===undefined?(sqlite().prepare(`SELECT payload FROM ${domain}`).all() as {payload:string}[]).map(r=>JSON.parse(r.payload)):rows<any>(domain,String(scope.ns));
 return all.filter(r=>Object.entries(scope).every(([k,v])=>k.split('.').reduce((o,key)=>o?.[key],r)===v));
}
export async function storedCount(domain:SqliteTable,scope:Record<string,unknown>={}){return (await storedRows(domain,scope)).length;}
export async function seedRecord(domain:SqliteTable,record:any){put(domain,record._id,record.ns??record._id,record);}
export async function changeRecord(domain:SqliteTable,id:string,change:(r:any)=>void){
 const r=row<any>(domain,id);
 if(!r)throw new Error('Missing fixture record');change(r);await seedRecord(domain,r);
}
export async function deleteRecord(domain:SqliteTable,id:string){remove(domain,id);}
