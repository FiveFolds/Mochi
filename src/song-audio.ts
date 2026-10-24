import type { AudioWindow } from './song-id.js';

export const SONG_WINDOW_SECONDS = 12;
const WINDOW_BYTES = 16000 * 2 * SONG_WINDOW_SECONDS;

// Runs inside the owner's box. Fetches a public link's audio with yt-dlp (or opens a /work file),
// then cuts up to three 12 s windows as 16 kHz mono s16le PCM. Only bounded JSON leaves the box.
export const songAudioPython = String.raw`
import os,sys,json,base64,subprocess,tempfile,shutil
def out(o):
 print(json.dumps(o));sys.exit(0)
try:
 req=json.loads(base64.b64decode(sys.argv[1]))
 W=float(req['window'])
 tmp=tempfile.mkdtemp(prefix='songid-',dir='/tmp')
 try:
  meta={}
  if req.get('url'):
   r=subprocess.run(['yt-dlp','--no-playlist','--no-progress','--no-warnings','-q','-f','ba/b','--max-filesize','80M','--write-info-json','-o',tmp+'/media.%(ext)s','--',req['url']],capture_output=True,text=True,timeout=int(req['downloadSeconds']))
   files=sorted(f for f in os.listdir(tmp) if f.startswith('media.') and not f.endswith(('.json','.part','.ytdl')))
   if r.returncode!=0 or not files:
    out({'ok':False,'error':'download_failed','detail':(r.stderr or '').strip()[-300:]})
   src=os.path.join(tmp,files[0])
   try:
    info=json.load(open(tmp+'/media.info.json'))
    for k in ('title','uploader','track','artist','album','description'):
     v=info.get(k)
     if isinstance(v,str) and v.strip(): meta[k]=v.strip()[:500]
   except Exception: pass
  else:
   p=req['path']
   real=os.path.realpath(p if p.startswith('/') else '/work/'+p)
   if not real.startswith('/work/') or not os.path.isfile(real):
    out({'ok':False,'error':'path_unavailable'})
   src=real
  pr=subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','json',src],capture_output=True,text=True,timeout=20)
  try: dur=float(json.loads(pr.stdout)['format']['duration'])
  except Exception: dur=0.0
  if req.get('start') is not None: starts=[max(0.0,float(req['start']))]
  elif dur<=W+1: starts=[0.0]
  else:
   starts=[]
   for f in (0.5,0.15,0.85):
    s=round((dur-W)*f,1)
    if all(abs(s-x)>=W/2 for x in starts): starts.append(s)
  windows=[]
  for s in starts:
   r=subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-ss',str(s),'-t',str(W),'-i',src,'-vn','-ac','1','-ar','16000','-f','s16le','-'],capture_output=True,timeout=40)
   if r.returncode==0 and len(r.stdout)>=96000: windows.append({'start':s,'pcm':base64.b64encode(r.stdout[:int(W*32000)]).decode()})
  if not windows: out({'ok':False,'error':'no_audio','duration':dur})
  out({'ok':True,'duration':dur,'meta':meta,'windows':windows})
 finally:
  shutil.rmtree(tmp,ignore_errors=True)
except subprocess.TimeoutExpired:
 out({'ok':False,'error':'timeout'})
except Exception as e:
 out({'ok':False,'error':'failed','detail':type(e).__name__})
`;

export interface SongAudio { duration: number; meta: Record<string, string>; windows: AudioWindow[] }

const reasons: Record<string, string> = {
  download_failed: 'Could not download that link\'s audio',
  path_unavailable: 'That file is not a regular file inside /work',
  no_audio: 'No audio track could be decoded from it',
  timeout: 'Fetching the audio took too long',
};

/** Parses the helper's last JSON line; anything malformed or oversized is rejected. */
export function parseSongAudio(output: string): SongAudio {
  const line = output.trim().split('\n').reverse().find(row => row.startsWith('{'));
  let value: { ok?: unknown; error?: unknown; detail?: unknown; duration?: unknown; meta?: unknown; windows?: unknown };
  try { value = JSON.parse(line ?? ''); } catch { throw new Error('Song audio helper returned no result'); }
  if (value.ok !== true) {
    const code = typeof value.error === 'string' ? value.error : 'failed';
    const detail = typeof value.detail === 'string' && value.detail ? `: ${value.detail.slice(0, 300)}` : '';
    throw new Error((reasons[code] ?? 'Song audio unavailable') + detail);
  }
  if (!Array.isArray(value.windows) || !value.windows.length || value.windows.length > 3) throw new Error('Song audio helper returned no audio');
  const windows = value.windows.map(raw => {
    const window = raw as { start?: unknown; pcm?: unknown };
    if (typeof window.start !== 'number' || !Number.isFinite(window.start) || window.start < 0 || typeof window.pcm !== 'string') throw new Error('Invalid song audio window');
    const data = Buffer.from(window.pcm, 'base64');
    if (data.length < 96000 || data.length > WINDOW_BYTES || data.length % 2) throw new Error('Invalid song audio window');
    const samples = new Int16Array(data.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2);
    return { start: window.start, samples };
  });
  const meta: Record<string, string> = {};
  if (value.meta && typeof value.meta === 'object') for (const [key, val] of Object.entries(value.meta as Record<string, unknown>)) if (typeof val === 'string') meta[key] = val.slice(0, 500);
  return { duration: typeof value.duration === 'number' && Number.isFinite(value.duration) ? value.duration : 0, meta, windows };
}
