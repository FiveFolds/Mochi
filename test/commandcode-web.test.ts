import test from 'node:test';
import assert from 'node:assert/strict';
import { searchCommandcode, readCommandcode } from '../src/commandcode-web.js';
import { NOT_CHECKED } from '../src/deepseek-web.js';

const reply = (output: unknown, status = 200) => (async () => new Response(JSON.stringify({ output }), { status })) as unknown as typeof fetch;
const message = (text: string, annotations: unknown[] = []) => ({ type: 'message', content: [{ type: 'output_text', text, annotations }] });

test('commandcode web search returns the cited answer, sources without tracking params', async () => {
  const text = 'Season 3 is confirmed for 2027. ([bokuyaba-anime.com](https://www.bokuyaba-anime.com/news/?id=1&utm_source=openai))';
  const out = await searchCommandcode('dangers in my heart season 3', 3, undefined, reply([{ type: 'web_search_call' }, message(text, [{ type: 'url_citation', url: 'https://www.bokuyaba-anime.com/news/?id=1&utm_source=openai', title: 'NEWS', start_index: 0, end_index: 30 }])]));
  assert.match(out.answer, /confirmed for 2027/);
  assert.deepEqual(out.results.map(r => r.url), ['https://www.bokuyaba-anime.com/news/?id=1']);
  assert.match(out.results[0]!.snippet, /Season 3 is confirmed for 2027/);
});

test('no search call, an error status or an empty answer means it has NOT checked', async () => {
  for (const send of [reply([message('No season 3 has been announced, as of my knowledge cutoff.')]), reply([], 403), reply([{ type: 'web_search_call' }])])
    await assert.rejects(searchCommandcode('q', 3, undefined, send), (error: Error) => error.message === NOT_CHECKED);
  await assert.rejects(readCommandcode('ftp://example.com/x'), /Invalid url|http/i);
});
