import type {ToolSet} from 'ai';
import {config} from './config.js';
import {webSearchTools as searxngTools} from './web-search.js';
import {deepseekWebTools} from './deepseek-web.js';

if(config.webSearch&&config.webSearchProvider==='deepseek'&&!config.webTools.apiKey)throw new Error('WEB_TOOLS_API_KEY is required when WEB_SEARCH_PROVIDER=deepseek');

/** Selected web backend. Upstream SearXNG stays untouched; deepseek adds full-page web_read. */
export function webSearchTools(signal?:AbortSignal):ToolSet{
 if(!config.webSearch)return {};
 return config.webSearchProvider==='deepseek'?deepseekWebTools(signal):searxngTools(signal);
}
export function webToolNames():string[]{
 if(!config.webSearch)return [];
 return config.webSearchProvider==='deepseek'?['web_search','web_read']:['web_search'];
}
