import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

/** Stable storage keys: a sha256 of the value, and a namespace per data directory. */
export const hash = (value:string) => createHash('sha256').update(value).digest('hex');
export const namespace = (dir:string) => hash(resolve(dir));
