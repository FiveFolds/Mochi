import test from 'node:test';
import assert from 'node:assert/strict';
import {pcmRms,resample16to24Pcm} from '../src/whatsapp-voice.js';
import {resample24to16Pcm} from '../src/discord-voice-gemini-interactions.js';

test('WhatsApp call audio resamples 16 kHz bridge frames to 24 kHz and back', () => {
 const raw=Buffer.alloc(640);
 for(let i=0;i<320;i++)raw.writeInt16LE(Math.round(2000*Math.sin(i/10)),i*2);
 const up=resample16to24Pcm(raw);
 assert.equal(up.length,960);
 assert.ok(pcmRms(up)>500);
 assert.equal(resample24to16Pcm(Buffer.concat([up,up,up])).length,1920);
 assert.equal(resample16to24Pcm(Buffer.alloc(0)).length,960);
 assert.equal(pcmRms(Buffer.alloc(960)),0);
});
