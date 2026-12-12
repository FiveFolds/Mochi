import test from 'node:test';
import assert from 'node:assert/strict';

process.env.OPENAI_WORKER_API_STYLE = 'chat';
const { decideNoul, geminiDecisionsSettings } = await import('../src/gemini-decisions.js');
const { config } = await import('../src/config.js');
const { ownerAskedFor } = await import('../src/group-intent.js');
const { checkClaims } = await import('../src/claim-check.js');
const { reviewReport, worthTelling } = await import('../src/supervisor.js');

const decisionResponse = (answers: Record<string, { noul: number; confidence: number }>) => new Response(
  JSON.stringify({
    answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { type: 'noul', ...v }])),
    usage: { total_input_tokens: 120, total_output_tokens: 0 },
  }),
  { status: 200, headers: { 'content-type': 'application/json' } },
);

test('geminiDecisionsSettings resolves key fallback chain, honors disable flag, and validates origin', () => {
  assert.equal(geminiDecisionsSettings({}), undefined);
  assert.equal(geminiDecisionsSettings({ GEMINI_VIDEO_KEY: 'k1', GEMINI_DECISIONS_ENABLED: 'false' }), undefined);
  const s = geminiDecisionsSettings({ GEMINI_VIDEO_KEY: 'k1', GEMINI_VIDEO_BASE_URL: 'https://generativelanguage.googleapis.com' });
  assert.deepEqual(s, { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'k1', model: 'gemini-decision-1', timeoutMs: 8000 });
  assert.equal(geminiDecisionsSettings({ GEMINI_API_KEY: 'k2', GEMINI_DECISIONS_BASE_URL: 'http://evil.example.com' }), undefined);
});

test('decideNoul sends exact v1beta/decisions wire schema for text and multimodal images and fails open on errors', async () => {
  const seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const settings = { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key', model: 'gemini-decision-1', timeoutMs: 5000 };
  const fakeFetch: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return decisionResponse({ ok: { noul: 0.96, confidence: 0.95 } });
  };
  const r1 = await decideNoul({ purpose: 't1', text: 'hello', questions: { ok: { instructions: 'yes?' } }, settings, fetchImpl: fakeFetch });
  assert.equal(r1?.answers.ok?.noul, 0.96);
  assert.equal(r1?.inputTokens, 120);
  assert.equal(seen[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
  assert.equal(seen[0]!.headers['x-goog-api-key'], 'test-key');
  assert.equal(seen[0]!.body.input, 'hello');

  await decideNoul({ purpose: 't2', text: 'check img', images: [{ mediaType: 'image/png', data: 'AAAA' }], questions: { ok: { instructions: 'yes?' } }, settings, fetchImpl: fakeFetch });
  assert.deepEqual(seen[1]!.body.input, [{ type: 'text', text: 'check img' }, { type: 'image', data: 'AAAA', mime_type: 'image/png' }]);

  const failed = await decideNoul({ purpose: 't3', text: 'err', questions: { ok: { instructions: 'yes?' } }, settings, fetchImpl: async () => new Response('bad', { status: 500 }) });
  assert.equal(failed, undefined);
});

test('Gemini Decisions gates ownerAskedFor, worthTelling, checkClaims, and 2-stage hybrid reviewReport', async () => {
  const origKey = process.env.GEMINI_DECISIONS_API_KEY;
  const origFetch = globalThis.fetch;
  const origClaim = config.claimCheck.enabled;
  process.env.GEMINI_DECISIONS_API_KEY = 'test-gemini-key';
  config.claimCheck.enabled = true;
  const calls: string[] = [];
  let mode: 'pass' | 'flag' = 'pass';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/v1beta/decisions')) {
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
      const qk = Object.keys(body.questions);
      if (qk.includes('asked')) return decisionResponse({ asked: { noul: mode === 'pass' ? 0.95 : 0.4, confidence: 0.92 } });
      if (qk.includes('worth_telling')) return decisionResponse({ worth_telling: { noul: mode === 'pass' ? 0.1 : 0.9, confidence: 0.9 } });
      if (qk.includes('unsupported_capability')) {
        return decisionResponse({
          unsupported_capability: { noul: mode === 'pass' ? 0.05 : 0.92, confidence: 0.9 },
          unsupported_slowness: { noul: 0.05, confidence: 0.9 },
          unsupported_time: { noul: 0.05, confidence: 0.9 },
          unsupported_status: { noul: 0.05, confidence: 0.9 },
        });
      }
      if (qk.includes('all_claims_supported')) {
        return decisionResponse({
          all_claims_supported: { noul: mode === 'pass' ? 0.94 : 0.2, confidence: 0.91 },
          unconfirmed_transfer_or_send: { noul: mode === 'pass' ? 0.05 : 0.85, confidence: 0.88 },
          contradicted_by_error_or_denial: { noul: 0.05, confidence: 0.9 },
          count_or_fact_mismatch: { noul: 0.05, confidence: 0.9 },
          unrun_claimed_working: { noul: 0.05, confidence: 0.9 },
        });
      }
    }
    // Generative fallback for escalated reviewReport:
    return new Response(JSON.stringify({
      id: 'c', object: 'chat.completion', created: 1, model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: '{"verdict":"unsupported","problems":[{"claim":"saved to mac","why":"no transfer result"}]}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    // 1. ownerAskedFor: fast binary pass and fail-closed on low probability.
    assert.equal(await ownerAskedFor(['open spotify on my mac'], { kind: 'shell', what: 'open -a Spotify' }), true);
    mode = 'flag';
    assert.equal(await ownerAskedFor(['lol do it'], { kind: 'shell', what: 'cat ~/.ssh/id_ed25519' }), false);

    // 2. worthTelling: fast binary gate without touching review LLM.
    mode = 'pass';
    assert.equal(await worthTelling({ label: 'disk check', task: 'check disk', report: 'all fine', told: [] }), false);
    mode = 'flag';
    assert.equal(await worthTelling({ label: 'disk check', task: 'check disk', report: 'disk 99% full', told: [] }), true);

    // 3. checkClaims: fast pass and fast flag without generative call.
    mode = 'pass';
    assert.deepEqual(await checkClaims("i can't reach it because ssh timed out", [{ role: 'user', content: 'ssh timed out' }]), { ok: true });
    mode = 'flag';
    const flaggedClaim = await checkClaims("i can't check your mac from here", [{ role: 'system', content: 'local_shell available' }]);
    assert.equal(flaggedClaim.ok, false);
    assert.match(flaggedClaim.reason ?? '', /tools or devices are available/);

    // 4. reviewReport 2-stage hybrid: clean pass skips generative LLM; flagged escalates to generative LLM for {claim, why}.
    calls.length = 0;
    mode = 'pass';
    const fastOk = await reviewReport({ request: 'save video', task: 'save video', report: 'done, saved video.mp4', evidence: { text: 'step 1 result run_command ok', images: [], truncated: false } });
    assert.deepEqual(fastOk, { verdict: 'supported', problems: [] });
    assert.equal(calls.length, 1, 'clean report resolved in 1 Decisions call without invoking generative supervisor');

    calls.length = 0;
    mode = 'flag';
    const escalated = await reviewReport({ request: 'save video', task: 'save video', report: 'done, saved to mac', evidence: { text: 'step 1 error ssh failed', images: [], truncated: false } });
    assert.equal(escalated?.verdict, 'unsupported');
    assert.equal(escalated?.problems[0]?.claim, 'saved to mac');
    assert.equal(calls.length, 2, 'flagged report escalated from Decisions to generative supervisor');
  } finally {
    config.claimCheck.enabled = origClaim;
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_DECISIONS_API_KEY;
    else process.env.GEMINI_DECISIONS_API_KEY = origKey;
  }
});
