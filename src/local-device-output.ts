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
 * Which computer to act on: the one named by id (it must be connected), the only connected one, or
 * with several connected the primary (first paired) one. Names are not matched: two Macs both
 * called "...-MacBook-Air" made that ambiguous; the model picks an id from list_local_devices.
 */
export function pickDevice(list: ListedDevice[], deviceId?: string): ListedDevice {
  if (deviceId) { const d = list.find(x => x.deviceId === deviceId); if (!d) throw new Error('Unknown computer: pick a deviceId from list_local_devices'); if (!d.connected) throw new Error(`${d.name} is not connected (kama stopped or paused)`); return d; }
  const live = list.filter(d => d.connected);
  if (!live.length) throw new Error(list.length ? 'No paired computer is connected (kama stopped or paused)' : 'No computer is paired');
  return live.length === 1 ? live[0]! : [...live].sort((a, b) => a.createdAt - b.createdAt)[0]!;
}
