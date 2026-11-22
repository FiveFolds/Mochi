import {closeSqlite,sqlite} from './sqlite.js';
export function isStorageUnavailable(error:unknown):boolean {
 return error instanceof Error&&/^SQLITE_(?:FULL|IOERR(?:_.*)?|BUSY(?:_.*)?|LOCKED(?:_.*)?|READONLY(?:_.*)?|CANTOPEN(?:_.*)?)$/.test(String((error as Error&{code?:string}).code));
}
export async function closeStorage(){closeSqlite();}
/** SQLite is the only store. A leftover STORAGE=mongo would otherwise start on an empty database without a word. */
export function validateStorage(){
 const value=process.env.STORAGE?.trim();
 if(value&&value!=='sqlite')throw new Error('STORAGE must be sqlite or unset: MongoDB storage was removed');
 sqlite();
}
