import OpenAI, { toFile } from 'openai';
import { config } from './config.js';
import {validateProvider,providerFetch,ProviderConfigError} from './provider-settings.js';
import {chatCompletionsUrl,chatTranscriptionBody,chatTranscriptionText,transcriptionApiStyle} from './chat-transcription.js';

export function transcriptionClient(options: Partial<ConstructorParameters<typeof OpenAI>[0]> = {}): OpenAI {
  const settings=transcriptionSettings();
  return new OpenAI({ ...options,baseURL:settings.baseUrl,apiKey:settings.apiKey,adminAPIKey:null,webhookSecret:null,organization:null,project:null,logLevel:'off',maxRetries:options.maxRetries??1,timeout:config.mediaTimeoutMs,fetch:options.fetch?((input,init)=>options.fetch!(input,{...init,redirect:'error'})):providerFetch });
}

export function transcriptionSettings(){return validateProvider('transcription',{baseUrl:config.transcriptionBaseUrl,apiKey:config.transcriptionApiKey,model:config.transcriptionModel});}

export async function transcribeWav(audio: Buffer, client?: OpenAI): Promise<string> {
  if (!audio.length || audio.length > config.maxMediaBytes) throw new Error('Transcription audio is empty or too large');
  // OPENAI_TRANSCRIBE_API_STYLE=chat: input_audio chat completion (Xiaomi MiMo ASR) instead of /audio/transcriptions.
  if (!client && transcriptionApiStyle(process.env.OPENAI_TRANSCRIBE_API_STYLE, 'OPENAI_TRANSCRIBE_API_STYLE', field => new ProviderConfigError(field)) === 'chat') {
    const settings = transcriptionSettings();
    const response = await providerFetch(chatCompletionsUrl(settings.baseUrl), { method: 'POST', headers: { Authorization: 'Bearer ' + settings.apiKey, 'Content-Type': 'application/json' }, body: chatTranscriptionBody(settings.model, audio), signal: AbortSignal.timeout(config.mediaTimeoutMs) });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Transcription request failed'); }
    const text = chatTranscriptionText(await response.json());
    if (text === undefined) throw new Error('Transcription returned invalid text');
    return text.trim().slice(0, 16000);
  }
  client ??= transcriptionClient();
  const result = await client.audio.transcriptions.create({
    model: config.transcriptionModel,
    file: await toFile(audio, 'audio.wav', { type: 'audio/wav' }),
    response_format: 'json',
  }, { signal: AbortSignal.timeout(config.mediaTimeoutMs) });
  if (typeof result.text !== 'string') throw new Error('Transcription returned invalid text');
  return result.text.trim().slice(0, 16000);
}
