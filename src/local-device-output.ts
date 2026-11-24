import { redactCredentials } from './credentials.js';
export function localModelOutput(output: unknown): {text:string;images:string[]} {
  const images:string[]=[];
  const clean=(value:unknown,depth=0):unknown=>{
    if(depth>20)return '[nested value omitted]';
    if(typeof value==='string')return redactCredentials(value).slice(0,16000);
    if(Array.isArray(value))return value.slice(0,100).map(v=>clean(v,depth+1));
    if(value && typeof value==='object') {
      const obj=value as Record<string,unknown>;
      if(obj.type==='image' && obj.mimeType==='image/png' && typeof obj.data==='string' && obj.data.length<=3*1024*1024 && /^[A-Za-z0-9+/]*={0,2}$/.test(obj.data)){if(images.length<2)images.push(obj.data);return '[PNG screenshot attached]';}
      const result:Record<string,unknown>={};
      for(const [key,item]of Object.entries(obj).slice(0,100)) {
        if(['screenshot_png_b64','screenshot_base64','image_base64'].includes(key) && typeof item==='string'){if(images.length<2 && item.length<=3*1024*1024 && /^[A-Za-z0-9+/]*={0,2}$/.test(item))images.push(item);result[key]='[PNG screenshot attached]';}
        else result[key]=clean(item,depth+1);
      }
      return result;
    }
    return value;
  };
  return {text:JSON.stringify(clean(output)).slice(0,16000),images};
}

export interface ListedDevice { deviceId: string; name: string; connected: boolean; createdAt: number }
/**
 * Which computer to act on: the one named by id (it must be connected), or the only connected one.
 * With several connected and no id, refuse with the list: silently using a default sent "on the
 * laptop" actions to the other machine. Names are not matched (two computers had similar "...-Laptop" names).
 */
/** A computer by what the model was given: its deviceId, or its name the way the owner says it ("Owner-Laptop", "laptop"). */
function byName(list: ListedDevice[], wanted: string): ListedDevice | undefined {
  const norm = (text: string) => text.toLowerCase().replace(/\.local$/, '').replace(/[^a-z0-9]+/g, '');
  const key = norm(wanted);
  if (!key) return undefined;
  const exact = list.filter(d => norm(d.name) === key);
  if (exact.length === 1) return exact[0];
  const partial = key.length >= 3 ? list.filter(d => norm(d.name).includes(key)) : [];
  return partial.length === 1 ? partial[0] : undefined;
}
/**
 * Which computer a call means. `last` is the one this task already used: with several connected, a later call that
 * leaves the id out stays on it instead of failing (13 such failures in one form-filling job on Nov 9).
 */
export function pickDevice(list: ListedDevice[], deviceId?: string, last?: string): ListedDevice {
  if (deviceId) { const d = list.find(x => x.deviceId === deviceId) ?? byName(list, deviceId); if (!d) throw new Error(`Unknown computer ${JSON.stringify(deviceId.slice(0, 60))}: pass one of ${list.map(x => `${x.name.replace(/\.local$/, '')} = ${x.deviceId}`).join('; ') || 'none paired'}`); if (!d.connected) throw new Error(`${d.name} is not connected (kamakura stopped or paused)`); return d; }
  const live = list.filter(d => d.connected);
  if (!live.length) throw new Error(list.length ? 'No paired computer is connected (kamakura stopped or paused)' : 'No computer is paired');
  if (live.length === 1) return live[0]!;
  const same = last ? live.find(d => d.deviceId === last) : undefined;
  if (same) return same;
  throw new Error(`Several computers are connected; pass deviceId for the one the owner means: ${live.map(d => `${d.name.replace(/\.local$/, '')} = ${d.deviceId}`).join('; ')}`);
}
