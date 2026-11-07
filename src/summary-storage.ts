import {row,put} from './sqlite.js';
import type {Summary} from './context-budget.js';
export interface SummaryRepository {get(scope:string):Promise<Summary|null>;save(summary:Summary):Promise<void>}
export function summaryRepository():SummaryRepository {
 return {async get(scope){return row<Summary>('context_summaries',scope);},async save(summary){put('context_summaries',summary._id,summary._id,summary);}};
}
