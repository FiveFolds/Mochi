/**
 * static/setup.js - First-Run Setup Routing Helper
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
    if (typeof localStorage !== 'undefined') localStorage.setItem(SETUP_STORAGE_KEY, '1');
  } catch {
    /* ignore */
  }
}

export async function maybeAutoOpenSetup({ apiRequest }) {
  if (typeof document === 'undefined' || isSetupCompletedLocally()) return false;
  try {
    const [cfgRes, catalogRes, envRes] = await Promise.all([
      apiRequest('/api/config'),
      apiRequest('/api/providers/catalog').catch(() => ({ ok: false })),
      apiRequest('/api/env'),
    ]);
    const cfg = cfgRes.ok && cfgRes.data?.config ? cfgRes.data.config : {};
    if (cfg?.dashboard?.setupCompleted === true) {
      markSetupCompletedLocally();
      return false;
    }
    if (catalogRes.ok && catalogRes.data?.configured === true) {
      markSetupCompletedLocally();
      return false;
    }
    const envVars = envRes.ok && Array.isArray(envRes.data?.keys) ? envRes.data.keys : [];
    const apiKeyVar = envVars.find((v) => v.key === 'OPENAI_API_KEY');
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
