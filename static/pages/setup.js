/**
 * static/pages/setup.js - Calm, Honest 4-Step First-Run Setup Wizard
 *
 * Steps:
 *   1. Provider & API Key     (/api/env + live POST /api/providers/validate)
 *   2. Model & Persona        (/api/config + /api/providers/models + /api/profiles*)
 *   3. Channels & Appearance  (local display preferences separated from web auth & channels)
 *   4. Review & Finish        (reports partial sequential save failures by section without secrets)
 *
 * Uses .dp-body-narrow (720px), zero inline style attributes (strict CSP safe),
 * and navigates away ONLY after confirmed completion.
 */

import {
  h,
  clear,
  pageHeader,
  card,
  kvGrid,
  button,
  badge,
  pillBadge,
  segmentedTabs,
  field,
  toggleSwitch,
  banner,
  errMsg,
  listOf,
} from './_ui.js';
import { markSetupCompletedLocally } from '../setup.js';

export { markSetupCompletedLocally };

const OPERATOR_NAME_KEY = 'mochi-operator-name';

const PROVIDER_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiStyle: '' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiStyle: 'chat' },
  { id: 'ollama', label: 'Ollama (Local)', baseUrl: 'http://127.0.0.1:11434/v1', apiStyle: 'chat' },
  { id: 'lmstudio', label: 'LM Studio (Local)', baseUrl: 'http://127.0.0.1:1234/v1', apiStyle: 'chat' },
  { id: 'custom', label: 'Custom OpenAI-Compatible', baseUrl: '', apiStyle: '' },
];

// Honest theme options backed 100% by real CSS themes and backend config-manager.ts enum
const THEME_OPTIONS = [
  { id: 'default', label: 'System', desc: 'Follows your operating system appearance' },
  { id: 'light', label: 'Light — Washi & Ink', desc: 'Warm archival paper with deep pine accent' },
  { id: 'dark', label: 'Dark — Sumi & Pine', desc: 'Sumi-slate charcoal with luminous pine accent' },
];

// Exact backend-valid enum values from src/config-manager.ts
const REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_PAGE_OPTIONS = [
  { v: 'chat', l: 'Chat Workspace' },
  { v: 'status', l: 'Status Overview' },
  { v: 'config', l: 'Configuration' },
  { v: 'sessions', l: 'Sessions' },
  { v: 'logs', l: 'Logs' },
  { v: 'system', l: 'System' },
];

const STEP_TITLES = [
  'Provider & API Key',
  'Model & Persona',
  'Channels & Appearance',
  'Review & Finish',
];

function isActionOk(res) {
  return Boolean(res && res.ok && !(res.data && res.data.ok === false));
}

// Diff-only invariant: never overwrite pre-existing baseline model/baseUrl unchanged
function diffFromInitial(current, initial) {
  const trimmed = String(current ?? '').trim();
  if (!trimmed || trimmed === String(initial ?? '').trim()) return undefined;
  return trimmed;
}

/** Scrub any entered secret values out of error strings before rendering in UI. */
function scrubSecrets(message, secrets) {
  let out = String(message || 'Request failed');
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 4 && out.includes(s)) {
      out = out.split(s).join('[redacted]');
    }
  }
  return out;
}

function applyThemePreview(themeId) {
  if (typeof window !== 'undefined' && typeof window.applyDashboardPrefs === 'function') {
    window.applyDashboardPrefs({ theme: themeId }, { persistLocal: true });
    return;
  }
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (themeId === 'dark') {
    document.documentElement.classList.add('dark');
  } else if (themeId === 'light') {
    document.documentElement.classList.remove('dark');
  } else if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    document.documentElement.classList.toggle('dark', Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches));
  }
}

export async function mount(container, ctx) {
  const wrap = h('div', { class: 'dp-body dp-body-narrow' });
  const loadWarningsHost = h('div');
  const wizardHost = h('div', { class: 'dp-section' });

  const [cfgRes, envRes, profilesRes] = await Promise.all([
    ctx.api('/api/config'),
    ctx.api('/api/env'),
    ctx.api('/api/profiles'),
  ]);

  const loadIssues = [];
  if (!cfgRes.ok) loadIssues.push(`Config (${errMsg(cfgRes)})`);
  if (!envRes.ok) loadIssues.push(`Environment (${errMsg(envRes)})`);
  if (!profilesRes.ok) loadIssues.push(`Profiles (${errMsg(profilesRes)})`);
  if (loadIssues.length) {
    loadWarningsHost.append(banner(`Some current settings could not be loaded: ${loadIssues.join(' · ')}`, 'warn'));
  }

  const cfg = cfgRes.ok && cfgRes.data?.config ? cfgRes.data.config : {};
  const envs = envRes.ok && Array.isArray(envRes.data?.keys) ? envRes.data.keys : [];
  const envMap = new Map(envs.map((v) => [v.key, v]));
  const profiles = profilesRes.ok ? listOf(profilesRes.data, 'profiles') : [];
  const activeProfileId = (profilesRes.ok && typeof profilesRes.data?.active === 'string' && profilesRes.data.active) || 'default';

  let initialSoul = '';
  const soulRes = await ctx.api(`/api/profiles/${encodeURIComponent(activeProfileId)}/soul`);
  if (soulRes.ok && soulRes.data && typeof soulRes.data.soul === 'string') {
    initialSoul = soulRes.data.soul;
  }

  const detectedTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const initialModel = String(cfg?.models?.chatModel ?? '').trim();
  const initialBaseUrl = String(cfg?.providers?.chatBaseUrl ?? '').trim();
  const existingTheme = cfg?.dashboard?.theme;
  const normalizedTheme = existingTheme === 'light' || existingTheme === 'dark' || existingTheme === 'default'
    ? existingTheme
    : 'default';
  const existingDefaultPage = DEFAULT_PAGE_OPTIONS.some((o) => o.v === cfg?.dashboard?.defaultPage)
    ? cfg.dashboard.defaultPage
    : 'chat';

  const state = {
    step: 0,
    // Step 1: Provider & API Key
    providerPreset: 'openai',
    initialBaseUrl,
    baseUrl: initialBaseUrl || envMap.get('OPENAI_BASE_URL')?.value || '',
    apiStyle: cfg?.providers?.chatApiStyle || '',
    apiKey: '',
    hasExistingKey: Boolean(envMap.get('OPENAI_API_KEY')?.isSet),
    validationResult: null,
    validating: false,
    // Step 2: Model & Persona
    initialModel,
    model: initialModel || envMap.get('OPENAI_MODEL')?.value || '',
    discoveredModels: [],
    loadingModels: false,
    modelsNote: '',
    reasoningEffort: REASONING_EFFORTS.includes(cfg?.models?.reasoningEffort) ? cfg.models.reasoningEffort : 'low',
    botName: cfg?.general?.botName || 'Mochi',
    operatorName: (() => {
      try {
        return typeof localStorage !== 'undefined' ? localStorage.getItem(OPERATOR_NAME_KEY) || '' : '';
      } catch {
        return '';
      }
    })(),
    timezone: cfg?.general?.defaultTimeZone || detectedTz,
    personality: cfg?.general?.personality || '',
    profileId: activeProfileId,
    initialSoul,
    soul: initialSoul,
    // Step 3: Channels & Appearance
    theme: normalizedTheme,
    layout: ['standard', 'cockpit', 'tiled'].includes(cfg?.dashboard?.layout) ? cfg.dashboard.layout : 'standard',
    defaultPage: existingDefaultPage,
    operatorPassword: '',
    telegramToken: '',
    telegramChats: envMap.get('TELEGRAM_ALLOWED_CHATS')?.value || '',
    discordEnabled: String(envMap.get('DISCORD_ENABLED')?.value || 'false') === 'true',
    discordToken: '',
    // Step 4: Save status
    saving: false,
    saveReport: null,
  };

  if (state.baseUrl.includes('openrouter.ai')) state.providerPreset = 'openrouter';
  else if (state.baseUrl.includes('11434')) state.providerPreset = 'ollama';
  else if (state.baseUrl.includes('1234')) state.providerPreset = 'lmstudio';
  else if (state.baseUrl && !state.baseUrl.includes('api.openai.com')) state.providerPreset = 'custom';

  const STEP_ITEMS = STEP_TITLES.map((title, idx) => ({ id: String(idx), label: `${idx + 1}. ${title}` }));

  function goHome(targetPage) {
    const page = targetPage || state.defaultPage || 'chat';
    if (ctx && typeof ctx.navigate === 'function') {
      ctx.navigate(page);
    } else if (typeof window !== 'undefined') {
      window.location.hash = `#${page}`;
    }
  }

  async function validateProviderConnection() {
    if (state.validating) return;
    state.validating = true;
    state.validationResult = null;
    renderWizard();
    const secrets = [state.apiKey.trim()];
    try {
      const payload = {
        provider: 'chat',
        probe: true,
        ...(state.apiKey.trim() ? { apiKey: state.apiKey.trim() } : {}),
        ...(state.baseUrl.trim() ? { baseUrl: state.baseUrl.trim() } : {}),
        ...(state.apiStyle ? { apiStyle: state.apiStyle } : {}),
      };
      const res = await ctx.api('/api/providers/validate', { method: 'POST', body: payload });
      if (!res.ok) {
        state.validationResult = { ok: false, message: scrubSecrets(errMsg(res, 'Validation request failed'), secrets) };
      } else {
        const d = res.data || {};
        if (Array.isArray(d.models) && d.models.length) {
          state.discoveredModels = d.models;
        }
        if (d.valid) {
          const modelCount = Array.isArray(d.models) && d.models.length ? ` (${d.models.length} models listed)` : '';
          state.validationResult = {
            ok: true,
            message: `Provider validated${modelCount}.${d.note ? ` ${d.note}` : ''}`,
          };
        } else {
          state.validationResult = {
            ok: false,
            message: scrubSecrets(d.error || d.note || 'Provider validation returned invalid.', secrets),
          };
        }
      }
    } finally {
      state.validating = false;
      renderWizard();
    }
  }

  async function fetchAvailableModels() {
    if (state.loadingModels) return;
    state.loadingModels = true;
    state.modelsNote = '';
    renderWizard();
    try {
      const res = await ctx.api('/api/providers/models');
      if (!res.ok) {
        state.modelsNote = errMsg(res, 'Could not fetch models from provider');
      } else {
        const models = listOf(res.data, 'models').map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean);
        state.discoveredModels = models;
        state.modelsNote = res.data?.fetchedLive
          ? `Loaded ${models.length} models live from provider.`
          : (res.data?.note || (models.length ? `Showing ${models.length} configured models.` : 'No models returned — enter a model ID manually.'));
      }
    } finally {
      state.loadingModels = false;
      renderWizard();
    }
  }

  async function finishSetup() {
    if (state.saving) return;

    const secrets = [
      state.apiKey.trim(),
      state.operatorPassword.trim(),
      state.telegramToken.trim(),
      state.discordToken.trim(),
    ];

    const nextPassword = state.operatorPassword.trim();
    if (nextPassword && nextPassword.length < 6) {
      state.saveReport = {
        succeeded: [],
        failed: [{ section: 'Web authentication', detail: 'Operator password must be at least 6 characters (or leave blank).' }],
      };
      renderWizard();
      return;
    }

    state.saving = true;
    state.saveReport = null;
    renderWizard();

    const succeeded = [];
    const failed = [];

    try {
      // 1. Local browser preference for display name
      try {
        if (typeof localStorage !== 'undefined') {
          if (state.operatorName.trim()) localStorage.setItem(OPERATOR_NAME_KEY, state.operatorName.trim());
          else localStorage.removeItem(OPERATOR_NAME_KEY);
        }
      } catch {
        /* ignore localStorage quota/restriction errors */
      }

      // 2. Environment variables (.env)
      const nextModel = diffFromInitial(state.model, state.initialModel);
      const nextBaseUrl = diffFromInitial(state.baseUrl, state.initialBaseUrl);

      const envUpdates = [];
      if (state.apiKey.trim()) envUpdates.push(['OPENAI_API_KEY', state.apiKey.trim(), 'Provider & API key']);
      if (nextBaseUrl) envUpdates.push(['OPENAI_BASE_URL', nextBaseUrl, 'Provider & API key']);
      if (nextModel) envUpdates.push(['OPENAI_MODEL', nextModel, 'Model & persona']);
      if (state.botName.trim()) envUpdates.push(['BOT_NAME', state.botName.trim(), 'Model & persona']);
      if (state.timezone.trim()) envUpdates.push(['DEFAULT_TIMEZONE', state.timezone.trim(), 'Model & persona']);
      if (state.telegramToken.trim()) envUpdates.push(['TELEGRAM_BOT_TOKEN', state.telegramToken.trim(), 'Channels']);
      if (state.telegramChats.trim()) envUpdates.push(['TELEGRAM_ALLOWED_CHATS', state.telegramChats.trim(), 'Channels']);
      if (state.discordEnabled) envUpdates.push(['DISCORD_ENABLED', 'true', 'Channels']);
      if (state.discordToken.trim()) envUpdates.push(['DISCORD_BOT_TOKEN', state.discordToken.trim(), 'Channels']);

      const savedEnvKeys = [];
      for (const [key, value, section] of envUpdates) {
        const envPut = await ctx.api('/api/env', { method: 'PUT', body: { key, value } });
        if (!isActionOk(envPut)) {
          failed.push({ section, detail: `${key}: ${scrubSecrets(errMsg(envPut), secrets)}` });
        } else {
          savedEnvKeys.push(key);
          if (key === 'OPENAI_API_KEY') {
            state.hasExistingKey = true;
            state.apiKey = '';
          } else if (key === 'OPENAI_BASE_URL') {
            state.initialBaseUrl = value;
          } else if (key === 'OPENAI_MODEL') {
            state.initialModel = value;
          }
        }
      }
      if (savedEnvKeys.length) {
        succeeded.push(`Environment (.env): saved ${savedEnvKeys.join(', ')}`);
      }

      // 3. Persona SOUL.md
      if (state.soul !== state.initialSoul && state.profileId) {
        const soulPut = await ctx.api(`/api/profiles/${encodeURIComponent(state.profileId)}/soul`, {
          method: 'PUT',
          body: { soul: state.soul },
        });
        if (!isActionOk(soulPut)) {
          failed.push({ section: 'Model & persona', detail: `SOUL.md (${state.profileId}): ${scrubSecrets(errMsg(soulPut), secrets)}` });
        } else {
          state.initialSoul = state.soul;
          succeeded.push(`Persona: updated SOUL.md for "${state.profileId}"`);
        }
      }

      // 4. Web Authentication (separate from display preferences)
      if (nextPassword || state.operatorName.trim()) {
        const authBody = {
          ...(state.operatorName.trim() ? { operatorName: state.operatorName.trim() } : {}),
          ...(nextPassword ? { newPassword: nextPassword } : {}),
        };
        const authPut = await ctx.api('/api/auth/password', { method: 'PUT', body: authBody });
        if (!isActionOk(authPut)) {
          failed.push({ section: 'Web authentication', detail: scrubSecrets(errMsg(authPut), secrets) });
        } else {
          if (nextPassword) state.operatorPassword = '';
          succeeded.push('Web authentication updated');
        }
      }

      // 5. Structured Dashboard & Runtime Config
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
          font: 'system',
          layout: state.layout,
          defaultPage: state.defaultPage,
          setupCompleted: failed.length === 0,
        },
      };

      const cfgPut = await ctx.api('/api/config', { method: 'PUT', body: cfgPatch });
      if (!isActionOk(cfgPut)) {
        failed.push({ section: 'Dashboard & runtime config', detail: scrubSecrets(errMsg(cfgPut), secrets) });
      } else {
        succeeded.push('Configuration saved');
      }

      if (failed.length > 0) {
        state.saveReport = { succeeded, failed };
        ctx.toast(`Setup paused: ${failed.length} section(s) failed — review details below`, 'error');
        return;
      }

      // Confirmed full completion: apply preferences, mark locally complete, and navigate
      applyThemePreview(state.theme);
      if (typeof window !== 'undefined' && typeof window.applyDashboardPrefs === 'function') {
        window.applyDashboardPrefs(cfgPatch.dashboard, { persistLocal: true });
      }
      if (state.model.trim() && typeof window !== 'undefined' && typeof window.setActiveModelPill === 'function') {
        window.setActiveModelPill(state.model.trim());
      }
      if (ctx && typeof ctx.refreshProfiles === 'function') {
        await ctx.refreshProfiles();
      }

      markSetupCompletedLocally();
      ctx.toast('Setup complete — Mochi is ready', 'success');
      goHome(state.defaultPage);
    } finally {
      state.saving = false;
      renderWizard();
    }
  }

  function renderStep1() {
    const presetRow = h(
      'div',
      { class: 'dp-row' },
      PROVIDER_PRESETS.map((p) =>
        button(
          p.label,
          () => {
            state.providerPreset = p.id;
            if (p.baseUrl) state.baseUrl = p.baseUrl;
            state.apiStyle = p.apiStyle;
            state.validationResult = null;
            renderWizard();
          },
          { size: 'sm', primary: state.providerPreset === p.id },
        ),
      ),
    );

    const urlInput = h('input', {
      type: 'url',
      class: 'dp-input dp-mono',
      placeholder: 'https://api.openai.com/v1',
      value: state.baseUrl,
      oninput: (e) => { state.baseUrl = e.target.value; },
    });

    const styleSelect = h(
      'select',
      { class: 'dp-select', onchange: (e) => { state.apiStyle = e.target.value; } },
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
      placeholder: state.hasExistingKey ? 'Already configured — leave blank to keep current key' : 'sk-…',
      value: state.apiKey,
      autocomplete: 'off',
      oninput: (e) => { state.apiKey = e.target.value; },
    });
    const toggleBtn = button(
      'Show',
      () => {
        keyVisible = !keyVisible;
        keyInput.type = keyVisible ? 'text' : 'password';
        toggleBtn.textContent = keyVisible ? 'Hide' : 'Show';
      },
      { size: 'sm', ghost: true },
    );

    return card(
      {
        title: 'Provider & API Key',
        subtitle: 'Configure your LLM endpoint and verify connectivity live',
      },
      h(
        'div',
        { class: 'dp-form' },
        h('div', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Provider preset' }), presetRow),
        h('div', { class: 'dp-grid-2' }, field('Base URL (OPENAI_BASE_URL)', urlInput), field('Wire API style', styleSelect)),
        field(
          'API key (OPENAI_API_KEY)',
          h('div', { class: 'dp-row' }, keyInput, toggleBtn),
          state.hasExistingKey ? 'An API key is already saved in .env.' : 'Required for hosted providers; optional for local Ollama/LM Studio.',
        ),
        h(
          'div',
          { class: 'dp-row' },
          button(state.validating ? 'Validating…' : 'Validate connection', validateProviderConnection, {
            disabled: state.validating,
            icon: 'check',
          }),
        ),
        state.validationResult
          ? banner(state.validationResult.message, state.validationResult.ok ? 'ok' : 'danger')
          : null,
      ),
    );
  }

  function renderStep2() {
    const modelInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'Leave blank to use provider default',
      value: state.model,
      autocomplete: 'off',
      oninput: (e) => { state.model = e.target.value; },
    });

    const effortSel = h(
      'select',
      { class: 'dp-select', onchange: (e) => { state.reasoningEffort = e.target.value; } },
      REASONING_EFFORTS.map((v) => h('option', { value: v, text: v, selected: state.reasoningEffort === v })),
    );

    const botInput = h('input', {
      type: 'text',
      class: 'dp-input',
      value: state.botName,
      placeholder: 'Mochi',
      oninput: (e) => { state.botName = e.target.value; },
    });

    const opInput = h('input', {
      type: 'text',
      class: 'dp-input',
      value: state.operatorName,
      placeholder: 'Optional display name',
      oninput: (e) => { state.operatorName = e.target.value; },
    });

    const tzInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: state.timezone,
      oninput: (e) => { state.timezone = e.target.value; },
    });

    const profileSel = profiles.length
      ? h(
          'select',
          {
            class: 'dp-select',
            onchange: async (e) => {
              const nextId = e.target.value;
              state.profileId = nextId;
              const r = await ctx.api(`/api/profiles/${encodeURIComponent(nextId)}/soul`);
              if (r.ok && r.data && typeof r.data.soul === 'string') {
                state.initialSoul = r.data.soul;
                state.soul = r.data.soul;
              }
              renderWizard();
            },
          },
          profiles.map((p) => h('option', { value: p.id, text: `${p.displayName || p.id} (${p.id})`, selected: state.profileId === p.id })),
        )
      : null;

    const soulArea = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '8',
      placeholder: '# Persona / SOUL.md instructions (optional)',
      oninput: (e) => { state.soul = e.target.value; },
    });
    soulArea.value = state.soul;

    return h(
      'div',
      { class: 'dp-section' },
      card(
        {
          title: 'Default model',
          subtitle: 'Choose the primary chat model and reasoning effort',
          action: button(state.loadingModels ? 'Loading…' : 'Fetch models', fetchAvailableModels, {
            size: 'sm',
            ghost: true,
            disabled: state.loadingModels,
            icon: 'refresh',
          }),
        },
        h(
          'div',
          { class: 'dp-form' },
          h('div', { class: 'dp-grid-2' }, field('Chat model (OPENAI_MODEL)', modelInput), field('Reasoning effort', effortSel)),
          state.modelsNote ? h('p', { class: 'dp-muted', text: state.modelsNote }) : null,
          state.discoveredModels.length
            ? h(
                'div',
                { class: 'dp-row' },
                state.discoveredModels.slice(0, 12).map((id) =>
                  button(
                    id,
                    () => {
                      state.model = id;
                      renderWizard();
                    },
                    { size: 'sm', primary: state.model === id },
                  ),
                ),
              )
            : null,
        ),
      ),
      card(
        { title: 'Identity & persona', subtitle: 'Assistant name, timezone, and profile SOUL.md' },
        h(
          'div',
          { class: 'dp-form' },
          h('div', { class: 'dp-grid-2' }, field('Assistant name (BOT_NAME)', botInput), field('Your name (optional)', opInput)),
          field(
            'Timezone (DEFAULT_TIMEZONE)',
            h(
              'div',
              { class: 'dp-row' },
              tzInput,
              button(
                `Detect (${detectedTz})`,
                () => {
                  state.timezone = detectedTz;
                  tzInput.value = detectedTz;
                },
                { size: 'sm', ghost: true },
              ),
            ),
          ),
          profileSel ? field('Profile for SOUL.md', profileSel) : null,
          field('Persona / SOUL.md', soulArea, 'Saved to /api/profiles/:id/soul only if edited.'),
        ),
      ),
    );
  }

  function renderStep3() {
    const themeCards = h(
      'div',
      { class: 'dp-grid-3' },
      THEME_OPTIONS.map((t) =>
        h(
          'button',
          {
            type: 'button',
            class: `dp-card dp-card-selectable${state.theme === t.id ? ' dp-card-active' : ''}`,
            'aria-pressed': state.theme === t.id ? 'true' : 'false',
            onclick: () => {
              state.theme = t.id;
              applyThemePreview(t.id);
              renderWizard();
            },
          },
          h(
            'div',
            { class: 'dp-between' },
            h('strong', { text: t.label }),
            state.theme === t.id ? badge('Selected', 'accent') : null,
          ),
          h('span', { class: 'dp-muted', text: t.desc }),
        ),
      ),
    );

    const layoutSel = h(
      'select',
      { class: 'dp-select', onchange: (e) => { state.layout = e.target.value; } },
      [
        { v: 'standard', l: 'Standard' },
        { v: 'cockpit', l: 'Cockpit (Compact)' },
        { v: 'tiled', l: 'Tiled' },
      ].map((o) => h('option', { value: o.v, text: o.l, selected: state.layout === o.v })),
    );

    const landingSel = h(
      'select',
      { class: 'dp-select', onchange: (e) => { state.defaultPage = e.target.value; } },
      DEFAULT_PAGE_OPTIONS.map((o) => h('option', { value: o.v, text: o.l, selected: state.defaultPage === o.v })),
    );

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
      placeholder: envMap.get('TELEGRAM_BOT_TOKEN')?.isSet ? 'Already configured — leave blank to keep' : 'Optional Telegram bot token',
      value: state.telegramToken,
      autocomplete: 'off',
      oninput: (e) => { state.telegramToken = e.target.value; },
    });

    const tgChats = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'Comma-separated Telegram chat IDs',
      value: state.telegramChats,
      autocomplete: 'off',
      oninput: (e) => { state.telegramChats = e.target.value; },
    });

    const dcToken = h('input', {
      type: 'password',
      class: 'dp-input dp-mono',
      placeholder: envMap.get('DISCORD_BOT_TOKEN')?.isSet ? 'Already configured — leave blank to keep' : 'Optional Discord bot token',
      value: state.discordToken,
      autocomplete: 'off',
      oninput: (e) => { state.discordToken = e.target.value; },
    });

    return h(
      'div',
      { class: 'dp-section' },
      card(
        {
          title: 'Local display preferences',
          subtitle: 'Theme and layout for this browser and dashboard (self-hosted Instrument Sans & Spline Sans Mono)',
        },
        h(
          'div',
          { class: 'dp-form' },
          h('div', { class: 'dp-field' }, h('span', { class: 'dp-field-label', text: 'Theme' }), themeCards),
          h('div', { class: 'dp-grid-2' }, field('Workspace density', layoutSel), field('Default landing page', landingSel)),
        ),
      ),
      card(
        {
          title: 'Web sign-in authentication (optional)',
          subtitle: 'Stored hashed on the server — separate from local display preferences',
        },
        field('Operator password', pwInput, 'Minimum 6 characters. Leave blank to keep token-only or existing password authentication.'),
      ),
      h(
        'div',
        { class: 'dp-grid-2' },
        card(
          { title: 'Telegram channel (optional)', action: pillBadge('Restart required', 'warn', { dot: false }) },
          h('div', { class: 'dp-form' }, field('TELEGRAM_BOT_TOKEN', tgToken), field('TELEGRAM_ALLOWED_CHATS', tgChats)),
        ),
        card(
          { title: 'Discord channel (optional)', action: pillBadge('Restart required', 'warn', { dot: false }) },
          h(
            'div',
            { class: 'dp-form' },
            toggleSwitch(state.discordEnabled, (v) => { state.discordEnabled = v; }, 'Enable Discord transport'),
            field('DISCORD_BOT_TOKEN', dcToken),
          ),
        ),
      ),
    );
  }

  function renderStep4() {
    const themeLabel = THEME_OPTIONS.find((t) => t.id === state.theme)?.label || state.theme;
    const defaultPageLabel = DEFAULT_PAGE_OPTIONS.find((o) => o.v === state.defaultPage)?.l || state.defaultPage;

    const summary = kvGrid([
      ['Base URL', h('code', { class: 'dp-mono', text: state.baseUrl.trim() || 'Default / unchanged' })],
      ['API key', state.apiKey.trim() ? 'New key will be written to .env' : (state.hasExistingKey ? 'Keep existing key' : 'Not set')],
      ['Chat model', h('code', { class: 'dp-mono', text: state.model.trim() || 'Provider default' })],
      ['Reasoning effort', state.reasoningEffort],
      ['Assistant / timezone', `${state.botName.trim() || 'Mochi'} · ${state.timezone.trim() || 'UTC'}`],
      ['Persona SOUL.md', state.soul !== state.initialSoul ? `Will update profile "${state.profileId}"` : 'Unchanged'],
      ['Display preferences', `${themeLabel} · ${state.layout} · Local Instrument Sans / Spline Sans Mono`],
      ['Landing page', defaultPageLabel],
      ['Web authentication', state.operatorPassword.trim() ? 'New operator password will be saved' : 'Keep current'],
    ]);

    const reportEl = state.saveReport
      ? h(
          'div',
          { class: 'dp-section' },
          state.saveReport.succeeded.length
            ? banner(`Saved before stopping: ${state.saveReport.succeeded.join(' · ')}`, 'info')
            : null,
          ...state.saveReport.failed.map((f) => banner(`${f.section} failed: ${f.detail}`, 'danger')),
        )
      : null;

    return card(
      {
        title: 'Review & Finish',
        subtitle: 'Each section is verified before completing setup. Secrets are never echoed in errors.',
      },
      reportEl,
      summary,
    );
  }

  function renderWizard() {
    clear(wizardHost);

    const stepHeading = h(
      'div',
      { class: 'dp-between' },
      h('strong', { class: 'tabular-nums', text: `Step ${state.step + 1} of ${STEP_TITLES.length} — ${STEP_TITLES[state.step]}` }),
      badge(`${state.step + 1}/${STEP_TITLES.length}`, 'mono'),
    );

    const stepTabs = segmentedTabs(STEP_ITEMS, String(state.step), (nextId) => {
      state.step = Number(nextId) || 0;
      renderWizard();
    });

    let stepContent;
    if (state.step === 0) stepContent = renderStep1();
    else if (state.step === 1) stepContent = renderStep2();
    else if (state.step === 2) stepContent = renderStep3();
    else stepContent = renderStep4();

    const navFooter = h(
      'div',
      { class: 'dp-between' },
      state.step > 0
        ? button('Back', () => {
            state.step -= 1;
            renderWizard();
          })
        : h('span'),
      h(
        'div',
        { class: 'dp-row-actions' },
        state.step < STEP_TITLES.length - 1
          ? button(
              'Continue',
              () => {
                state.step += 1;
                renderWizard();
              },
              { primary: true },
            )
          : button(state.saving ? 'Saving…' : 'Save & finish', finishSetup, {
              primary: true,
              disabled: state.saving,
              icon: 'check',
            }),
      ),
    );

    wizardHost.append(stepHeading, stepTabs, stepContent, navFooter);
  }

  wrap.append(loadWarningsHost, wizardHost);
  container.append(
    pageHeader(
      'First-Run Setup',
      'Configure provider credentials, model, persona, channels, and display',
      button(
        'Skip for now',
        () => {
          markSetupCompletedLocally();
          goHome(state.defaultPage);
        },
        { ghost: true },
      ),
    ),
    wrap,
  );

  renderWizard();
}

export const render = mount;
