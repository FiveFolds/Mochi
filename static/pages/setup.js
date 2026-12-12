/**
 * static/pages/setup.js - Full-Page 5-Step First-Time Setup & Onboarding Page
 */

import { h, clear, pageHeader, button, pillBadge, icon } from './_ui.js';
import { animatePageEnter } from '../motion.js';

const SETUP_STORAGE_KEY = 'mochi-setup-complete';
const OPERATOR_NAME_KEY = 'mochi-operator-name';

const THEME_OPTIONS = [
  { id: 'dark', label: 'Mochi Obsidian', swatch: '#000000', accent: '#0A84FF' },
  { id: 'light', label: 'Apple Light', swatch: '#F5F5F7', accent: '#007AFF' },
  { id: 'yotsuba', label: 'Yotsuba (428)', swatch: '#040906', accent: '#22C55E' },
  { id: 'nous-blue', label: 'Nous Blue', swatch: '#050914', accent: '#38BDF8' },
  { id: 'midnight', label: 'Midnight', swatch: '#070612', accent: '#818CF8' },
  { id: 'ember', label: 'Ember', swatch: '#0A0705', accent: '#F97316' },
  { id: 'cyberpunk', label: 'Cyberpunk', swatch: '#05020D', accent: '#06B6D4' },
  { id: 'rose', label: 'Rose', swatch: '#0A0508', accent: '#FB7185' },
  { id: 'mono', label: 'Mono', swatch: '#000000', accent: '#F4F4F5' },
];

const PERSONALITY_PRESETS = [
  { label: 'Concise & Technical', text: 'Quietly authoritative, technical, and direct. No filler.' },
  { label: 'Warm & Friendly', text: 'Warm, encouraging, and clear while staying sharp on details.' },
  { label: 'Direct Operator', text: 'Ultra-concise systems operator style with bulleted findings.' },
];

const PROVIDER_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'popular', label: 'Popular' },
  { id: 'direct', label: 'Direct APIs' },
  { id: 'routers', label: 'Routers & Clouds' },
  { id: 'cloud', label: 'Enterprise' },
  { id: 'local', label: 'Local' },
  { id: 'custom', label: 'Custom' },
];

const FALLBACK_PROVIDER_CATALOG = [
  { id: 'openai', name: 'OpenAI', category: 'popular', description: 'GPT-5, GPT-4.1 via Responses API', baseUrl: 'https://api.openai.com/v1', apiStyle: '', defaultModel: 'gpt-5', suggestedModels: ['gpt-5', 'gpt-4.1'], requiresKey: true },
  { id: 'anthropic', name: 'Anthropic', category: 'popular', description: 'Claude via Anthropic Messages API', baseUrl: 'https://api.anthropic.com/v1', apiStyle: 'anthropic', defaultModel: 'claude-sonnet-4-6', suggestedModels: ['claude-sonnet-4-6'], requiresKey: true },
  { id: 'openrouter', name: 'OpenRouter', category: 'popular', description: '200+ models behind one API key', baseUrl: 'https://openrouter.ai/api/v1', apiStyle: 'chat', defaultModel: 'anthropic/claude-sonnet-4.6', suggestedModels: ['anthropic/claude-sonnet-4.6'], requiresKey: true },
  { id: 'ollama-local', name: 'Ollama (Local)', category: 'local', description: 'Local Ollama server', baseUrl: 'http://127.0.0.1:11434/v1', apiStyle: 'chat', defaultModel: 'qwen3:32b', suggestedModels: ['qwen3:32b'], requiresKey: false, isLocal: true },
  { id: 'custom-openai', name: 'Custom (OpenAI-Compatible)', category: 'custom', description: 'Any OpenAI-compatible endpoint', baseUrl: '', apiStyle: 'chat', defaultModel: '', suggestedModels: [], requiresKey: true },
];

export function markSetupCompletedLocally() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SETUP_STORAGE_KEY, '1');
  } catch {
    /* ignore */
  }
}

// Invariant (setup diff-only): only emit model/baseUrl when the trimmed value is
// non-empty and differs from the effective /api/config baseline loaded for this run,
// so pre-existing env values are never re-sent unchanged or replaced by setup defaults.
function diffFromInitial(current, initial) {
  const trimmed = String(current ?? '').trim();
  if (!trimmed || trimmed === String(initial ?? '').trim()) return undefined;
  return trimmed;
}

export async function render(root, ctx) {
  const wrap = h('div', { class: 'dp-body dp-body-narrow setup-page-shell' });
  const container = h('div', { class: 'setup-page-card' });

  const [cfgRes, envRes, sandboxRes, catalogRes] = await Promise.all([
    ctx.api('/api/config').catch(() => ({ ok: false })),
    ctx.api('/api/env').catch(() => ({ ok: false })),
    ctx.api('/api/sandbox').catch(() => ({ ok: false })),
    ctx.api('/api/providers/catalog').catch(() => ({ ok: false })),
  ]);

  const cfg = cfgRes.ok && cfgRes.data?.config ? cfgRes.data.config : {};
  const envs = envRes.ok && Array.isArray(envRes.data?.keys) ? envRes.data.keys : [];
  const envMap = new Map(envs.map((v) => [v.key, v]));
  const sandboxData = sandboxRes.ok ? sandboxRes.data || {} : {};
  const providerCatalog =
    catalogRes.ok && Array.isArray(catalogRes.data?.providers) && catalogRes.data.providers.length
      ? catalogRes.data.providers
      : FALLBACK_PROVIDER_CATALOG;
  const detectedProviderId = catalogRes.ok && catalogRes.data?.detectedProviderId ? catalogRes.data.detectedProviderId : '';

  const detectedTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const initialModel = String(cfg?.models?.chatModel ?? '').trim();
  const initialBaseUrl = String(cfg?.providers?.chatBaseUrl ?? '').trim();

  const state = {
    step: 0,
    operatorName: (() => {
      try {
        return localStorage.getItem(OPERATOR_NAME_KEY) || '';
      } catch {
        return '';
      }
    })(),
    botName: cfg?.general?.botName || 'Mochi',
    personality: cfg?.general?.personality || '',
    timezone: cfg?.general?.defaultTimeZone || detectedTz,
    theme: cfg?.dashboard?.theme && cfg.dashboard.theme !== 'default'
      ? cfg.dashboard.theme
      : document.documentElement.classList.contains('dark')
        ? 'dark'
        : 'light',
    font: cfg?.dashboard?.font || 'system',
    layout: cfg?.dashboard?.layout || 'standard',
    defaultPage: cfg?.dashboard?.defaultPage || 'chat',
    sidebarCollapsed: Boolean(cfg?.dashboard?.sidebarCollapsed),
    showTokenAnalytics: cfg?.dashboard?.showTokenAnalytics !== false,
    providerPreset: detectedProviderId || 'openai',
    providerSearch: '',
    providerCategory: 'all',
    selectedEndpointId: '',
    initialBaseUrl,
    baseUrl: initialBaseUrl || envMap.get('OPENAI_BASE_URL')?.value || '',
    apiStyle: cfg?.providers?.chatApiStyle || '',
    apiKey: '',
    hasExistingKey: Boolean(envMap.get('OPENAI_API_KEY')?.isSet),
    initialModel,
    model: initialModel || envMap.get('OPENAI_MODEL')?.value || '',
    reasoningEffort: cfg?.models?.reasoningEffort || 'low',
    embeddingBaseUrl: envMap.get('EMBEDDING_BASE_URL')?.value || '',
    embeddingApiKey: '',
    embeddingModel: envMap.get('EMBEDDING_MODEL')?.value || '',
    operatorPassword: '',
    telegramToken: '',
    telegramChats: envMap.get('TELEGRAM_ALLOWED_CHATS')?.value || '',
    discordEnabled: String(envMap.get('DISCORD_ENABLED')?.value || 'false') === 'true',
    discordToken: '',
    sandboxCpus: envMap.get('SANDBOX_CPUS')?.value || '2',
    sandboxMemory: envMap.get('SANDBOX_MEMORY')?.value || '3g',
    discoveredModels: [],
    probeStatus: '',
    saving: false,
  };

  if (!detectedProviderId) {
    if (state.baseUrl.includes('openrouter.ai')) state.providerPreset = 'openrouter';
    else if (state.baseUrl.includes('11434')) state.providerPreset = 'ollama-local';
    else if (state.baseUrl.includes('1234')) state.providerPreset = 'lmstudio';
    else if (state.baseUrl && !state.baseUrl.includes('api.openai.com')) state.providerPreset = 'custom-openai';
  }

  const STEPS = [
    'Identity & Persona',
    'Visual Studio',
    'AI Provider & Models',
    'Channels, Auth & Sandbox',
    'Review & Launch',
  ];

  root.append(
    pageHeader(
      'First-Time Setup',
      'Configure your identity, theme, AI provider, security, and workspace preferences',
      button('Skip setup', () => {
        markSetupCompletedLocally();
        window.location.hash = '#chat';
      }),
    ),
    wrap,
  );
  wrap.append(container);

  function renderStep() {
    clear(container);

    const stepper = h(
      'div',
      { class: 'setup-stepper', role: 'tablist', 'aria-label': 'Setup steps' },
      STEPS.map((label, idx) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': idx === state.step ? 'true' : 'false',
            class: `setup-step-pill${idx === state.step ? ' active' : idx < state.step ? ' done' : ''}`,
            onclick: () => {
              state.step = idx;
              renderStep();
            },
          },
          h('span', { class: 'setup-step-num', text: String(idx + 1) }),
          h('span', { text: label }),
        ),
      ),
    );

    const body = h('div', { class: 'setup-wizard-body' });

    if (state.step === 0) {
      const opInput = h('input', {
        type: 'text',
        class: 'dp-input',
        placeholder: 'e.g. Alex',
        value: state.operatorName,
        oninput: (e) => { state.operatorName = e.target.value; },
      });
      const botInput = h('input', {
        type: 'text',
        class: 'dp-input',
        placeholder: 'Mochi',
        value: state.botName,
        oninput: (e) => { state.botName = e.target.value; },
      });
      const personalityInput = h('textarea', {
        class: 'dp-input',
        rows: '3',
        placeholder: 'Optional additional instructions or tone for your assistant...',
        oninput: (e) => { state.personality = e.target.value; },
      });
      personalityInput.value = state.personality;

      const tzInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        value: state.timezone,
        oninput: (e) => { state.timezone = e.target.value; },
      });

      body.append(
        h('div', { class: 'dp-grid-2' },
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Your Name' }), opInput),
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Assistant Name (BOT_NAME)' }), botInput),
        ),
        h('div', { class: 'dp-field' },
          h('span', { class: 'dp-field-label', text: 'Assistant Tone & Personality' }),
          h('div', { class: 'setup-preset-row', style: 'margin-bottom:6px' },
            PERSONALITY_PRESETS.map((p) =>
              h('button', {
                type: 'button',
                class: `dp-cat-pill${state.personality === p.text ? ' active' : ''}`,
                text: p.label,
                onclick: () => {
                  state.personality = p.text;
                  personalityInput.value = p.text;
                  renderStep();
                },
              }),
            ),
          ),
          personalityInput,
        ),
        h('div', { class: 'dp-field' },
          h('span', { class: 'dp-field-label', text: 'Timezone (DEFAULT_TIMEZONE)' }),
          h('div', { class: 'dp-row', style: 'margin:0' },
            tzInput,
            button(`Auto-detect (${detectedTz})`, () => {
              state.timezone = detectedTz;
              tzInput.value = detectedTz;
            }),
          ),
        ),
      );
    } else if (state.step === 1) {
      const themeGrid = h(
        'div',
        { class: 'setup-theme-grid' },
        THEME_OPTIONS.map((t) =>
          h(
            'button',
            {
              type: 'button',
              class: `setup-theme-card${state.theme === t.id ? ' active' : ''}`,
              onclick: () => {
                state.theme = t.id;
                if (typeof window.applyDashboardPrefs === 'function') {
                  window.applyDashboardPrefs({ theme: t.id }, { persistLocal: true });
                }
                renderStep();
              },
            },
            h(
              'span',
              { class: 'setup-theme-swatch', style: `background:${t.swatch}` },
              h('span', { class: 'setup-theme-accent', style: `background:${t.accent}` }),
            ),
            h('span', { class: 'setup-theme-label', text: t.label }),
          ),
        ),
      );

      const fontSelect = h(
        'select',
        {
          class: 'dp-input',
          onchange: (e) => {
            state.font = e.target.value;
            if (typeof window.applyDashboardPrefs === 'function') {
              window.applyDashboardPrefs({ font: state.font }, { persistLocal: false });
            }
          },
        },
        [
          { v: 'system', l: 'System Default (SF Pro / Segoe)' },
          { v: 'inter', l: 'Inter' },
          { v: 'jetbrains-mono', l: 'JetBrains Mono' },
          { v: 'space-grotesk', l: 'Space Grotesk' },
          { v: 'ibm-plex', l: 'IBM Plex Sans' },
          { v: 'source-sans', l: 'Source Sans 3' },
        ].map((o) => h('option', { value: o.v, text: o.l, selected: state.font === o.v })),
      );

      const layoutSelect = h(
        'select',
        {
          class: 'dp-input',
          onchange: (e) => {
            state.layout = e.target.value;
            if (typeof window.applyDashboardPrefs === 'function') {
              window.applyDashboardPrefs({ layout: state.layout }, { persistLocal: false });
            }
          },
        },
        [
          { v: 'standard', l: 'Standard (Balanced Spacing)' },
          { v: 'cockpit', l: 'Cockpit (Compact High-Density)' },
          { v: 'tiled', l: 'Tiled (Full-Width Cards)' },
        ].map((o) => h('option', { value: o.v, text: o.l, selected: state.layout === o.v })),
      );

      const landingSelect = h(
        'select',
        { class: 'dp-input', onchange: (e) => { state.defaultPage = e.target.value; } },
        [
          { v: 'chat', l: 'Chat Workspace' },
          { v: 'status', l: 'Status & Telemetry' },
          { v: 'memories', l: 'Memories Browser' },
          { v: 'config', l: 'Configuration' },
        ].map((o) => h('option', { value: o.v, text: o.l, selected: state.defaultPage === o.v })),
      );

      const sidebarCb = h('input', {
        type: 'checkbox',
        checked: state.sidebarCollapsed,
        onchange: (e) => {
          state.sidebarCollapsed = e.target.checked;
          if (typeof window.applyDashboardPrefs === 'function') {
            window.applyDashboardPrefs({ sidebarCollapsed: state.sidebarCollapsed }, { persistLocal: true });
          }
        },
      });
      const analyticsCb = h('input', {
        type: 'checkbox',
        checked: state.showTokenAnalytics,
        onchange: (e) => { state.showTokenAnalytics = e.target.checked; },
      });

      body.append(
        h('div', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Theme (Live Preview)' }), themeGrid),
        h('div', { class: 'dp-grid-3' },
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Typography' }), fontSelect),
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Workspace Density' }), layoutSelect),
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Default Landing Page' }), landingSelect),
        ),
        h('div', { class: 'dp-divided-list' },
          h('label', { class: 'dp-divided-item', style: 'cursor:pointer;align-items:center' },
            h('div', null, h('strong', { text: 'Show Token Analytics' }), h('p', { class: 'dp-muted', style: 'margin:2px 0 0;font-size:12px', text: 'Display cost, throughput, and model usage charts' })),
            analyticsCb,
          ),
          h('label', { class: 'dp-divided-item', style: 'cursor:pointer;align-items:center' },
            h('div', null, h('strong', { text: 'Compact Icon Sidebar' }), h('p', { class: 'dp-muted', style: 'margin:2px 0 0;font-size:12px', text: 'Start with navigation sidebar collapsed on desktop' })),
            sidebarCb,
          ),
        ),
      );
    } else if (state.step === 2) {
      const selectedProvider =
        providerCatalog.find((p) => p.id === state.providerPreset) ||
        providerCatalog[0];

      const searchInput = h('input', {
        type: 'search',
        class: 'dp-input',
        placeholder: `Search ${providerCatalog.length} AI providers (OpenAI, Anthropic, Gemini, DeepSeek, GLM, Kimi, MiniMax, OpenRouter, Ollama...)`,
        value: state.providerSearch,
        oninput: (e) => {
          state.providerSearch = e.target.value;
          renderProviderList();
        },
      });

      const catRow = h(
        'div',
        { class: 'setup-preset-row', style: 'margin-top:8px' },
        PROVIDER_CATEGORIES.map((c) =>
          h('button', {
            type: 'button',
            class: `dp-cat-pill${state.providerCategory === c.id ? ' active' : ''}`,
            text: c.label,
            onclick: () => {
              state.providerCategory = c.id;
              renderStep();
            },
          }),
        ),
      );

      const providerListEl = h('div', {
        class: 'setup-provider-scroll',
        role: 'radiogroup',
        'aria-label': 'Select AI provider',
      });

      function renderProviderList() {
        clear(providerListEl);
        const q = state.providerSearch.trim().toLowerCase();
        const filtered = providerCatalog.filter((p) => {
          if (state.providerCategory !== 'all' && p.category !== state.providerCategory) return false;
          if (!q) return true;
          return (
            p.name.toLowerCase().includes(q) ||
            p.id.toLowerCase().includes(q) ||
            (p.description || '').toLowerCase().includes(q)
          );
        });
        if (!filtered.length) {
          providerListEl.append(h('div', { class: 'dp-muted', style: 'padding:12px;font-size:13px', text: 'No providers match that filter. Try "Custom" for any OpenAI or Anthropic endpoint.' }));
          return;
        }
        for (const p of filtered) {
          const active = state.providerPreset === p.id;
          const styleTag = p.isLocal ? 'Local' : p.apiStyle === 'anthropic' ? 'Anthropic' : p.apiStyle === 'chat' ? 'Chat API' : 'Responses';
          providerListEl.append(
            h(
              'button',
              {
                type: 'button',
                role: 'radio',
                'aria-checked': active ? 'true' : 'false',
                class: `setup-provider-card${active ? ' active' : ''}`,
                onclick: () => {
                  state.providerPreset = p.id;
                  state.selectedEndpointId = p.endpoints?.[0]?.id || '';
                  if (p.baseUrl) state.baseUrl = p.baseUrl;
                  state.apiStyle = p.apiStyle ?? '';
                  if (p.defaultModel) state.model = p.defaultModel;
                  state.probeStatus = '';
                  renderStep();
                },
              },
              h('div', { class: 'dp-row dp-between', style: 'margin:0 0 4px;gap:6px' },
                h('strong', { style: 'font-size:13px', text: p.name }),
                pillBadge(styleTag, active ? 'ok' : 'info'),
              ),
              h('div', { class: 'dp-muted', style: 'font-size:11.5px;line-height:1.35', text: p.description || '' }),
            ),
          );
        }
      }
      renderProviderList();

      const endpointRow = selectedProvider?.endpoints?.length
        ? h(
            'div',
            { class: 'dp-field', style: 'margin-bottom:10px' },
            h('span', { class: 'dp-field-label', text: 'Endpoint / Region' }),
            h(
              'div',
              { class: 'setup-preset-row' },
              selectedProvider.endpoints.map((ep) =>
                h('button', {
                  type: 'button',
                  class: `dp-cat-pill${state.baseUrl === ep.baseUrl ? ' active' : ''}`,
                  text: ep.label,
                  onclick: () => {
                    state.selectedEndpointId = ep.id;
                    state.baseUrl = ep.baseUrl;
                    if (ep.apiStyle !== undefined) state.apiStyle = ep.apiStyle;
                    renderStep();
                  },
                }),
              ),
            ),
          )
        : null;

      const suggestedRow = selectedProvider?.suggestedModels?.length
        ? h(
            'div',
            { class: 'setup-preset-row', style: 'margin-top:6px' },
            selectedProvider.suggestedModels.map((mId) =>
              h('button', {
                type: 'button',
                class: `dp-cat-pill${state.model === mId ? ' active' : ''}`,
                text: mId,
                onclick: () => {
                  state.model = mId;
                  renderStep();
                },
              }),
            ),
          )
        : null;

      const presetRow = h('div', null, searchInput, catRow, providerListEl, ...(endpointRow ? [endpointRow] : []), ...(suggestedRow ? [suggestedRow] : []));

      const urlInput = h('input', {
        type: 'url',
        class: 'dp-input dp-mono',
        placeholder: 'https://api.openai.com/v1',
        value: state.baseUrl,
        oninput: (e) => { state.baseUrl = e.target.value; },
      });

      const styleSelect = h(
        'select',
        { class: 'dp-input', onchange: (e) => { state.apiStyle = e.target.value; } },
        [
          { v: '', l: 'Auto-detect' },
          { v: 'responses', l: 'OpenAI Responses API' },
          { v: 'chat', l: 'Chat Completions (/v1/chat/completions)' },
          { v: 'anthropic', l: 'Anthropic Messages' },
        ].map((o) => h('option', { value: o.v, text: o.l, selected: state.apiStyle === o.v })),
      );

      let keyVisible = false;
      const keyInput = h('input', {
        type: 'password',
        class: 'dp-input dp-mono',
        placeholder: state.hasExistingKey ? '•••••••• (already configured — leave blank to keep)' : 'sk-...',
        value: state.apiKey,
        autocomplete: 'off',
        oninput: (e) => { state.apiKey = e.target.value; },
      });
      const toggleKeyBtn = button('Show', () => {
        keyVisible = !keyVisible;
        keyInput.type = keyVisible ? 'text' : 'password';
        toggleKeyBtn.textContent = keyVisible ? 'Hide' : 'Show';
      });

      const modelInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        placeholder: 'Leave blank for provider default',
        value: state.model,
        oninput: (e) => { state.model = e.target.value; },
      });

      const effortSelect = h(
        'select',
        { class: 'dp-input', onchange: (e) => { state.reasoningEffort = e.target.value; } },
        ['none', 'minimal', 'low', 'medium', 'high'].map((o) =>
          h('option', { value: o, text: o, selected: state.reasoningEffort === o }),
        ),
      );

      const probeNote = h('div', { class: 'dp-muted', style: 'font-size:12px;min-height:18px', text: state.probeStatus || '' });
      const testBtn = button('Test & Fetch Models', async () => {
        state.probeStatus = 'Probing provider endpoint...';
        probeNote.textContent = state.probeStatus;
        try {
          if (state.apiKey.trim()) {
            await ctx.api('/api/env', { method: 'PUT', body: { key: 'OPENAI_API_KEY', value: state.apiKey.trim() } });
            state.hasExistingKey = true;
          }
          const nextProbeBaseUrl = diffFromInitial(state.baseUrl, state.initialBaseUrl);
          if (nextProbeBaseUrl) {
            await ctx.api('/api/env', { method: 'PUT', body: { key: 'OPENAI_BASE_URL', value: nextProbeBaseUrl } });
            await ctx.api('/api/config', { method: 'PUT', body: { providers: { chatBaseUrl: nextProbeBaseUrl } } });
            state.initialBaseUrl = nextProbeBaseUrl;
          }
          const res = await ctx.api('/api/providers/models');
          if (res.ok && res.data && Array.isArray(res.data.models)) {
            state.discoveredModels = res.data.models.map((m) => m.id);
            state.probeStatus = res.data.fetchedLive
              ? `Connected! Loaded ${state.discoveredModels.length} models from provider.`
              : (res.data.note || 'Endpoint saved. Enter your model ID below.');
            renderStep();
          } else {
            state.probeStatus = res.data?.error || 'Could not reach provider /models endpoint.';
            probeNote.textContent = state.probeStatus;
          }
        } catch (err) {
          state.probeStatus = err?.message || 'Probe failed';
          probeNote.textContent = state.probeStatus;
        }
      });

      const modelChips = state.discoveredModels.length
        ? h(
            'div',
            { class: 'setup-model-chips' },
            state.discoveredModels.slice(0, 12).map((id) =>
              h('button', {
                type: 'button',
                class: `dp-cat-pill${state.model === id ? ' active' : ''}`,
                text: id,
                onclick: () => {
                  state.model = id;
                  modelInput.value = id;
                  renderStep();
                },
              }),
            ),
          )
        : null;

      const embUrl = h('input', {
        type: 'url',
        class: 'dp-input dp-mono',
        placeholder: 'Optional (uses chat provider if blank)',
        value: state.embeddingBaseUrl,
        oninput: (e) => { state.embeddingBaseUrl = e.target.value; },
      });
      const embModel = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        placeholder: 'text-embedding-3-small',
        value: state.embeddingModel,
        oninput: (e) => { state.embeddingModel = e.target.value; },
      });

      const providerPane = h('div', { class: 'setup-provider-pane' }, searchInput, catRow, providerListEl);

      const detailPane = h(
        'div',
        { class: 'setup-detail-pane' },
        h(
          'div',
          { class: 'setup-provider-header' },
          h('div', null,
            h('strong', { style: 'font-size:15px', text: selectedProvider?.name || 'Custom Provider' }),
            h('p', { class: 'dp-muted', style: 'margin:2px 0 0;font-size:12px', text: selectedProvider?.description || 'Configure your AI endpoint and default model.' }),
          ),
          pillBadge(
            selectedProvider?.isLocal ? 'Local' : state.apiStyle === 'anthropic' ? 'Anthropic' : state.apiStyle === 'chat' ? 'Chat API' : 'Responses',
            'ok',
          ),
        ),
        ...(endpointRow ? [endpointRow] : []),
        h('div', { class: 'dp-grid-2' },
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Base URL (OPENAI_BASE_URL)' }), urlInput),
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Wire API Style' }), styleSelect),
        ),
        h('div', { class: 'dp-field' },
          h('span', { class: 'dp-field-label', text: selectedProvider?.requiresKey === false ? 'API Key (Optional for Local)' : 'API Key (OPENAI_API_KEY)' }),
          h('div', { class: 'dp-row', style: 'margin:0' }, keyInput, toggleKeyBtn, testBtn),
          probeNote,
        ),
        h('div', { class: 'dp-grid-2' },
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Default Chat Model (OPENAI_MODEL)' }), modelInput),
          h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Reasoning Effort' }), effortSelect),
        ),
        ...(suggestedRow ? [h('div', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Suggested Models' }), suggestedRow)] : []),
        modelChips,
      );

      body.append(
        h('div', { class: 'setup-split-grid' }, providerPane, detailPane),
        h('div', { class: 'dp-card' },
          h('div', { class: 'dp-row dp-between', style: 'margin:0 0 8px' },
            h('strong', { text: 'Memory Embeddings (Optional)' }),
            pillBadge('Restart required', 'warn'),
          ),
          h('div', { class: 'dp-grid-2' },
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'EMBEDDING_BASE_URL' }), embUrl),
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'EMBEDDING_MODEL' }), embModel),
          ),
        ),
      );
    } else if (state.step === 3) {
      const pwInput = h('input', {
        type: 'password',
        class: 'dp-input dp-mono',
        placeholder: 'Optional operator password (6+ chars, leave blank for token-only)',
        value: state.operatorPassword,
        autocomplete: 'new-password',
        oninput: (e) => { state.operatorPassword = e.target.value; },
      });

      const tgToken = h('input', {
        type: 'password',
        class: 'dp-input dp-mono',
        placeholder: envMap.get('TELEGRAM_BOT_TOKEN')?.isSet ? '•••••••• (already set)' : 'Optional Telegram Bot Token',
        value: state.telegramToken,
        oninput: (e) => { state.telegramToken = e.target.value; },
      });
      const tgChats = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        placeholder: 'Allowed Telegram chat IDs (comma-separated)',
        value: state.telegramChats,
        oninput: (e) => { state.telegramChats = e.target.value; },
      });

      const dcCb = h('input', {
        type: 'checkbox',
        checked: state.discordEnabled,
        onchange: (e) => { state.discordEnabled = e.target.checked; },
      });
      const dcToken = h('input', {
        type: 'password',
        class: 'dp-input dp-mono',
        placeholder: envMap.get('DISCORD_BOT_TOKEN')?.isSet ? '•••••••• (already set)' : 'Optional Discord Bot Token',
        value: state.discordToken,
        oninput: (e) => { state.discordToken = e.target.value; },
      });

      const cpuInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        value: state.sandboxCpus,
        oninput: (e) => { state.sandboxCpus = e.target.value; },
      });
      const memInput = h('input', {
        type: 'text',
        class: 'dp-input dp-mono',
        value: state.sandboxMemory,
        oninput: (e) => { state.sandboxMemory = e.target.value; },
      });

      const dockerOnline = Boolean(sandboxData?.docker?.available ?? sandboxData?.dockerAvailable);

      body.append(
        h('div', { class: 'dp-card' },
          h('div', { class: 'dp-row dp-between', style: 'margin:0 0 8px' },
            h('strong', { text: 'Web UI Operator Password (Optional)' }),
            pillBadge('Sign-In Security', 'ok'),
          ),
          h('p', { class: 'dp-muted', style: 'margin:0 0 10px;font-size:12.5px', text: 'Set a memorable passphrase so you can sign in without pasting the 64-character hex token.' }),
          pwInput,
        ),
        h('div', { class: 'dp-grid-2' },
          h('div', { class: 'dp-card' },
            h('div', { class: 'dp-row dp-between', style: 'margin:0 0 8px' },
              h('strong', { text: 'Telegram Bot (Optional)' }),
              pillBadge('Restart required', 'warn'),
            ),
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'TELEGRAM_BOT_TOKEN' }), tgToken),
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'TELEGRAM_ALLOWED_CHATS' }), tgChats),
          ),
          h('div', { class: 'dp-card' },
            h('div', { class: 'dp-row dp-between', style: 'margin:0 0 8px' },
              h('strong', { text: 'Discord Bot (Optional)' }),
              pillBadge('Restart required', 'warn'),
            ),
            h('label', { class: 'dp-inline', style: 'margin-bottom:8px;cursor:pointer' }, dcCb, h('span', { text: 'Enable Discord Transport' })),
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'DISCORD_BOT_TOKEN' }), dcToken),
          ),
        ),
        h('div', { class: 'dp-card' },
          h('div', { class: 'dp-row dp-between', style: 'margin:0 0 8px' },
            h('strong', { text: 'Docker Sandbox Quotas' }),
            pillBadge(dockerOnline ? 'Docker Online' : 'Docker Offline', dockerOnline ? 'ok' : 'warn'),
          ),
          h('div', { class: 'dp-grid-2' },
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'SANDBOX_CPUS' }), cpuInput),
            h('label', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'SANDBOX_MEMORY' }), memInput),
          ),
        ),
      );
    } else {
      // FIND-073: Never read or embed access tokens/passwords into displayed or copied URLs
      const accessUrl = window.location.origin;

      const summaryRows = [
        ['Operator / Assistant', `${state.operatorName || 'Operator'} -> ${state.botName || 'Mochi'}`],
        ['Timezone', state.timezone || 'UTC'],
        ['Theme & Font', `${state.theme} · ${state.font} (${state.layout})`],
        ['Provider & Model', `${state.baseUrl || 'not set'} · ${state.model || 'not set'}`],
        ['Web UI Password', state.operatorPassword.trim() ? 'Will be configured' : 'Keep current'],
        ['Sandbox Quotas', `${state.sandboxCpus} CPUs · ${state.sandboxMemory} RAM`],
      ];

      body.append(
        h('div', { class: 'setup-summary-grid' },
          summaryRows.map(([k, v]) =>
            h('div', { class: 'dp-card' },
              h('div', { class: 'dp-metric-label', text: k }),
              h('div', { class: 'dp-mono', style: 'font-size:13px;margin-top:4px;word-break:break-word', text: v }),
            ),
          ),
        ),
        h('div', { class: 'dp-card' },
          h('div', { class: 'dp-row dp-between', style: 'margin:0' },
            h('div', { style: 'min-width:0' },
              h('div', { class: 'dp-field-label', text: 'Direct Web UI Access URL' }),
              h('code', { class: 'dp-mono dp-muted', style: 'font-size:11.5px;word-break:break-all', text: accessUrl }),
            ),
            button('Copy URL', async () => {
              try {
                await navigator.clipboard.writeText(accessUrl);
                ctx.toast('Web UI URL copied to clipboard', 'success');
              } catch {
                ctx.toast('Clipboard unavailable', 'error');
              }
            }),
          ),
        ),
      );
    }

    const finishSetup = async () => {
      if (state.saving) return;
      const nextPassword = state.operatorPassword.trim();
      if (nextPassword && nextPassword.length < 6) {
        ctx.toast('Operator password must be at least 6 characters (or leave blank)', 'error');
        return;
      }
      state.saving = true;
      try {
        try {
          if (typeof localStorage !== 'undefined') {
            if (state.operatorName.trim()) localStorage.setItem(OPERATOR_NAME_KEY, state.operatorName.trim());
            else localStorage.removeItem(OPERATOR_NAME_KEY);
          }
        } catch {
          /* ignore */
        }

        const nextModel = diffFromInitial(state.model, state.initialModel);
        const nextBaseUrl = diffFromInitial(state.baseUrl, state.initialBaseUrl);

        const envUpdates = [];
        if (state.apiKey.trim()) envUpdates.push(['OPENAI_API_KEY', state.apiKey.trim()]);
        if (nextBaseUrl) envUpdates.push(['OPENAI_BASE_URL', nextBaseUrl]);
        if (nextModel) envUpdates.push(['OPENAI_MODEL', nextModel]);
        if (state.botName.trim()) envUpdates.push(['BOT_NAME', state.botName.trim()]);
        if (state.timezone.trim()) envUpdates.push(['DEFAULT_TIMEZONE', state.timezone.trim()]);
        if (state.embeddingBaseUrl.trim()) envUpdates.push(['EMBEDDING_BASE_URL', state.embeddingBaseUrl.trim()]);
        if (state.embeddingModel.trim()) envUpdates.push(['EMBEDDING_MODEL', state.embeddingModel.trim()]);
        if (state.telegramToken.trim()) envUpdates.push(['TELEGRAM_BOT_TOKEN', state.telegramToken.trim()]);
        if (state.telegramChats.trim()) envUpdates.push(['TELEGRAM_ALLOWED_CHATS', state.telegramChats.trim()]);
        if (state.discordEnabled) envUpdates.push(['DISCORD_ENABLED', 'true']);
        if (state.discordToken.trim()) envUpdates.push(['DISCORD_BOT_TOKEN', state.discordToken.trim()]);
        if (state.sandboxCpus.trim()) envUpdates.push(['SANDBOX_CPUS', state.sandboxCpus.trim()]);
        if (state.sandboxMemory.trim()) envUpdates.push(['SANDBOX_MEMORY', state.sandboxMemory.trim()]);

        for (const [key, value] of envUpdates) {
          await ctx.api('/api/env', { method: 'PUT', body: { key, value } }).catch(() => {});
        }

        if (state.operatorPassword.trim() || state.operatorName.trim()) {
          await ctx.api('/api/auth/password', {
            method: 'PUT',
            body: {
              ...(state.operatorName.trim() ? { operatorName: state.operatorName.trim() } : {}),
              ...(state.operatorPassword.trim() ? { newPassword: state.operatorPassword.trim() } : {}),
            },
          }).catch(() => {});
        }

        const cfgPatch = {
          general: {
            botName: state.botName.trim() || 'Mochi',
            personality: state.personality.trim(),
            defaultTimeZone: state.timezone.trim() || 'UTC',
          },
          models: {
            ...(nextModel ? { chatModel: nextModel } : {}),
            reasoningEffort: state.reasoningEffort,
          },
          providers: {
            ...(nextBaseUrl ? { chatBaseUrl: nextBaseUrl } : {}),
            chatApiStyle: state.apiStyle,
          },
          dashboard: {
            theme: state.theme,
            font: state.font,
            layout: state.layout,
            defaultPage: state.defaultPage,
            sidebarCollapsed: state.sidebarCollapsed,
            showTokenAnalytics: state.showTokenAnalytics,
            setupCompleted: true,
          },
        };
        await ctx.api('/api/config', { method: 'PUT', body: cfgPatch }).catch(() => {});

        if (typeof window.applyDashboardPrefs === 'function') {
          window.applyDashboardPrefs(cfgPatch.dashboard, { persistLocal: true });
        }
        if (state.model.trim() && typeof window.setActiveModelPill === 'function') {
          window.setActiveModelPill(state.model.trim());
        }

        markSetupCompletedLocally();
        ctx.toast(
          state.operatorName.trim()
            ? `Setup complete — welcome, ${state.operatorName.trim()}!`
            : 'Setup complete — Mochi is ready!',
          'success',
        );
        window.location.hash = `#${state.defaultPage || 'chat'}`;
      } finally {
        state.saving = false;
      }
    };

    const footer = h(
      'div',
      { class: 'setup-wizard-footer' },
      state.step > 0 ? button('Back', () => { state.step -= 1; renderStep(); }) : h('span'),
      h(
        'div',
        { class: 'dp-row', style: 'margin:0' },
        state.step < STEPS.length - 1
          ? button('Next', () => { state.step += 1; renderStep(); }, { primary: true })
          : button('Save & Launch Mochi', finishSetup, { primary: true }),
      ),
    );

    container.append(stepper, body, footer);
    animatePageEnter(container);
  }

  renderStep();
}
