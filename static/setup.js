/**
 * static/setup.js - First-Run Setup Routing Helper
 *
 * Keeps local completion flags and cleanly routes first-run sessions to #setup.
 * Safe under Node MockDocument tests (guards document, window, and localStorage).
 */

const SETUP_STORAGE_KEY = 'mochi-setup-complete';

export function isSetupCompletedLocally() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SETUP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markSetupCompletedLocally() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SETUP_STORAGE_KEY, '1');
    }
  } catch {
    /* ignore storage errors */
  }
}

export async function maybeAutoOpenSetup({ apiRequest } = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  if (isSetupCompletedLocally() || typeof apiRequest !== 'function') return false;
  try {
    const [cfgRes, catalogRes, envRes] = await Promise.all([
      apiRequest('/api/config'),
      apiRequest('/api/providers/catalog').catch(() => ({ ok: false })),
      apiRequest('/api/env'),
    ]);
    if (!cfgRes || !cfgRes.ok) return false;
    const cfg = cfgRes.data && cfgRes.data.config ? cfgRes.data.config : {};
    if (cfg && cfg.dashboard && cfg.dashboard.setupCompleted === true) {
      markSetupCompletedLocally();
      return false;
    }
    if (catalogRes && catalogRes.ok && catalogRes.data && catalogRes.data.configured === true) {
      markSetupCompletedLocally();
      return false;
    }
    const envVars = envRes && envRes.ok && Array.isArray(envRes.data && envRes.data.keys) ? envRes.data.keys : [];
    const apiKeyVar = envVars.find((v) => v && v.key === 'OPENAI_API_KEY');
    if (apiKeyVar && apiKeyVar.isSet) {
      markSetupCompletedLocally();
      return false;
    }
    window.location.hash = '#setup';
    return true;
  } catch {
    return false;
  }
}

export function openSetupWizard() {
  if (typeof window !== 'undefined') {
    window.location.hash = '#setup';
  }
}
