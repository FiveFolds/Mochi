/**
 * static/pages/profiles.js - Personas & Runtime Profiles Manager
 *
 * Wired 100% to /api/profiles* endpoints and syncs sidebar #profileSwitcher
 * via ctx.refreshProfiles() after every confirmed create, update, activate,
 * clone, import, or delete. Zero inline style attributes (strict CSP safe).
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
  field,
  toggleSwitch,
  banner,
  openDrawer,
  confirmDialog,
  loadingState,
  emptyState,
  loadInto,
  getOrThrow,
  act,
  errMsg,
  listOf,
  fmtRelative,
} from './_ui.js';

const PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const REASONING_OPTIONS = ['', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];

function isActionOk(res) {
  return Boolean(res && res.ok && !(res.data && res.data.ok === false));
}

function profileLabel(p) {
  return (p && (p.displayName || p.id)) || '';
}

function downloadJson(filename, payload, ctx) {
  const text = JSON.stringify(payload, null, 2);
  if (ctx && typeof ctx.download === 'function') {
    ctx.download(filename, text);
    return true;
  }
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

export async function mount(container, ctx) {
  const wrap = h('div', { class: 'dp-body' });
  const listHost = h('div', { class: 'dp-section' });
  let loader = null;

  async function syncSidebarProfiles() {
    if (ctx && typeof ctx.refreshProfiles === 'function') {
      try {
        await ctx.refreshProfiles();
      } catch {
        /* ignore sidebar refresh errors */
      }
    }
  }

  function openCreateDrawer() {
    const errHost = h('div');
    const idInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'e.g. researcher or code-auditor',
      autocomplete: 'off',
    });
    const nameInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Display name',
      autocomplete: 'off',
    });
    const descInput = h('input', {
      type: 'text',
      class: 'dp-input',
      placeholder: 'Short description of this persona or workspace role',
    });
    const modelInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'Optional model override (blank = inherit default)',
      autocomplete: 'off',
    });
    const effortSel = h(
      'select',
      { class: 'dp-select' },
      REASONING_OPTIONS.map((v) => h('option', { value: v, text: v || 'Inherit default' })),
    );
    const soulInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '14',
      placeholder: '# Persona / SOUL.md instructions (optional)',
    });

    let drawerHandle = null;
    const submit = async () => {
      clear(errHost);
      const id = idInput.value.trim();
      if (!PROFILE_ID_RE.test(id)) {
        errHost.append(banner('Profile ID must be lowercase alphanumeric, dashes, or underscores (1–64 chars).', 'danger'));
        return;
      }
      const payload = {
        id,
        ...(nameInput.value.trim() ? { displayName: nameInput.value.trim() } : {}),
        ...(descInput.value.trim() ? { description: descInput.value.trim() } : {}),
        ...(modelInput.value.trim() ? { model: modelInput.value.trim() } : {}),
        ...(effortSel.value ? { reasoningEffort: effortSel.value } : {}),
        ...(soulInput.value.trim() ? { soul: soulInput.value } : {}),
      };
      const res = await act(ctx, ctx.api('/api/profiles', { method: 'POST', body: payload }), `Profile "${nameInput.value.trim() || id}" created`);
      if (isActionOk(res)) {
        drawerHandle?.close();
        await syncSidebarProfiles();
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Could not create profile'), 'danger'));
      }
    };

    drawerHandle = openDrawer({
      title: 'Create profile',
      subtitle: 'Add an isolated persona, model override, and SOUL.md',
      body: h(
        'form',
        {
          class: 'dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        errHost,
        field('Profile ID', idInput, 'Lowercase letters, numbers, hyphens, or underscores.'),
        field('Display name', nameInput),
        field('Description', descInput),
        h('div', { class: 'dp-grid-2' }, field('Model override', modelInput), field('Reasoning effort', effortSel)),
        field('Persona / SOUL.md (Markdown)', soulInput),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Create profile', submit, { primary: true, icon: 'plus' }),
      ),
    });
  }

  function openCloneDrawer(sourceProfile) {
    const label = profileLabel(sourceProfile);
    const errHost = h('div');
    const idInput = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      value: `${sourceProfile.id}-copy`,
      autocomplete: 'off',
    });
    const nameInput = h('input', {
      type: 'text',
      class: 'dp-input',
      value: `${label} (Copy)`,
      autocomplete: 'off',
    });
    let cloneConfig = true;
    let cloneAll = false;

    let drawerHandle = null;
    const submit = async () => {
      clear(errHost);
      const id = idInput.value.trim();
      if (!PROFILE_ID_RE.test(id)) {
        errHost.append(banner('New profile ID must match lowercase [a-z0-9_-].', 'danger'));
        return;
      }
      const res = await act(
        ctx,
        ctx.api('/api/profiles', {
          method: 'POST',
          body: {
            id,
            displayName: nameInput.value.trim() || undefined,
            cloneFrom: sourceProfile.id,
            cloneConfig,
            cloneAll,
          },
        }),
        `Cloned "${label}" to "${nameInput.value.trim() || id}"`,
      );
      if (isActionOk(res)) {
        drawerHandle?.close();
        await syncSidebarProfiles();
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Clone failed'), 'danger'));
      }
    };

    drawerHandle = openDrawer({
      title: `Clone ${label}`,
      subtitle: 'Channel tokens and secret credentials are stripped automatically on clone',
      body: h(
        'form',
        {
          class: 'dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            submit();
          },
        },
        errHost,
        field('New profile ID', idInput),
        field('Display name', nameInput),
        toggleSwitch(cloneConfig, (v) => { cloneConfig = v; }, 'Clone config overlay (non-secret settings)'),
        toggleSwitch(cloneAll, (v) => { cloneAll = v; }, 'Clone skills, MCP bindings, and safe env overrides'),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Clone profile', submit, { primary: true, icon: 'copy' }),
      ),
    });
  }

  async function openEditDrawer(profile) {
    const label = profileLabel(profile);
    const bodyHost = h('div', { class: 'dp-section' }, loadingState(`Loading ${label}…`));
    const footerHost = h('div', { class: 'dp-row' });
    let drawerHandle = null;
    drawerHandle = openDrawer({
      title: `Edit ${label}`,
      subtitle: `Profile ID: ${profile.id}`,
      body: bodyHost,
      footer: footerHost,
    });

    const [profRes, soulRes] = await Promise.all([
      ctx.api(`/api/profiles/${encodeURIComponent(profile.id)}`),
      ctx.api(`/api/profiles/${encodeURIComponent(profile.id)}/soul`),
    ]);

    clear(bodyHost);
    clear(footerHost);

    if (!profRes.ok) {
      bodyHost.append(banner(errMsg(profRes, 'Failed to load profile'), 'danger'));
      footerHost.append(button('Close', () => drawerHandle.close()));
      return;
    }

    const d = profRes.data || {};
    let lastSavedSoul = soulRes.ok && soulRes.data && typeof soulRes.data.soul === 'string'
      ? soulRes.data.soul
      : (d.soul || '');
    const soulReadWarning = !soulRes.ok
      ? banner(`Could not read SOUL.md (${errMsg(soulRes)}). Editing below will overwrite the stored file on save.`, 'warn')
      : null;

    const statusHost = h('div', { class: 'dp-section' });
    const nameInput = h('input', { type: 'text', class: 'dp-input', value: d.displayName || profile.id });
    const descInput = h('input', { type: 'text', class: 'dp-input', value: d.description || '' });
    const modelInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: d.model || '', placeholder: 'Inherit default model', autocomplete: 'off' });
    const providerInput = h('input', { type: 'text', class: 'dp-input dp-mono', value: d.provider || '', placeholder: 'Optional provider override', autocomplete: 'off' });
    const effortSel = h(
      'select',
      { class: 'dp-select' },
      REASONING_OPTIONS.map((v) => h('option', { value: v, text: v || 'Inherit default', selected: (d.reasoningEffort || '') === v })),
    );
    const soulInput = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '16',
      placeholder: '# Write persona / SOUL.md instructions in Markdown…',
    });
    soulInput.value = lastSavedSoul;

    let saving = false;
    const save = async () => {
      if (saving) return;
      clear(statusHost);
      const displayName = nameInput.value.trim();
      if (!displayName) {
        statusHost.append(banner('Display name cannot be empty.', 'danger'));
        return;
      }

      saving = true;
      try {
        const patchRes = await ctx.api(`/api/profiles/${encodeURIComponent(profile.id)}`, {
          method: 'PATCH',
          body: {
            displayName,
            description: descInput.value,
            model: modelInput.value.trim() || null,
            provider: providerInput.value.trim() || null,
            reasoningEffort: effortSel.value || null,
          },
        });
        if (!isActionOk(patchRes)) {
          const msg = errMsg(patchRes, 'Could not update profile metadata');
          statusHost.append(
            banner(`Metadata save failed: ${msg}. SOUL.md was not written; your edits remain below.`, 'danger'),
          );
          ctx.toast(`Metadata save failed: ${msg}`, 'error');
          return;
        }

        // Metadata succeeded — now persist SOUL.md if changed
        if (soulInput.value !== lastSavedSoul) {
          const putSoulRes = await ctx.api(`/api/profiles/${encodeURIComponent(profile.id)}/soul`, {
            method: 'PUT',
            body: { soul: soulInput.value },
          });
          if (!isActionOk(putSoulRes)) {
            const msg = errMsg(putSoulRes, 'Could not save SOUL.md');
            // Sync metadata change in background while preserving all unsaved Markdown edits in the open drawer
            await syncSidebarProfiles();
            await reload(true);
            statusHost.append(
              banner(`Profile metadata saved, but SOUL.md save failed: ${msg}. Your Markdown edits are preserved below.`, 'danger'),
            );
            ctx.toast(`SOUL.md save failed: ${msg}`, 'error');
            return;
          }
          lastSavedSoul = soulInput.value;
        }

        ctx.toast(`Profile "${displayName}" saved`, 'success');
        drawerHandle.close();
        await syncSidebarProfiles();
        await reload(true);
      } finally {
        saving = false;
      }
    };

    bodyHost.append(
      h(
        'form',
        {
          class: 'dp-form',
          onsubmit: (e) => {
            e.preventDefault();
            save();
          },
        },
        soulReadWarning,
        statusHost,
        field('Display name', nameInput),
        field('Description', descInput),
        h('div', { class: 'dp-grid-2' }, field('Model override', modelInput), field('Provider override', providerInput)),
        field('Reasoning effort', effortSel),
        field('Persona / SOUL.md (Markdown)', soulInput, 'Saved to /api/profiles/:id/soul (max 256 KiB).'),
      ),
    );

    footerHost.append(
      button('Cancel', () => drawerHandle.close(), { ghost: true }),
      button('Save changes', save, { primary: true }),
    );
  }

  function openImportDrawer() {
    const errHost = h('div');
    const overrideId = h('input', {
      type: 'text',
      class: 'dp-input dp-mono',
      placeholder: 'Optional custom ID override',
      autocomplete: 'off',
    });
    const conflictSel = h(
      'select',
      { class: 'dp-select' },
      [
        { v: 'error', l: 'Fail if ID already exists' },
        { v: 'rename', l: 'Auto-rename on conflict' },
        { v: 'overwrite', l: 'Overwrite existing profile' },
      ].map((o) => h('option', { value: o.v, text: o.l })),
    );
    const jsonArea = h('textarea', {
      class: 'dp-textarea dp-mono',
      rows: '10',
      placeholder: 'Paste exported mochi-profile-bundle JSON…',
    });
    const fileInput = h('input', {
      type: 'file',
      accept: '.json,application/json',
      class: 'dp-input',
      onchange: async (e) => {
        const file = e.target && e.target.files && e.target.files[0];
        if (!file) return;
        try {
          jsonArea.value = await file.text();
          clear(errHost);
        } catch {
          clear(errHost);
          errHost.append(banner('Could not read the selected file.', 'danger'));
        }
      },
    });

    let drawerHandle = null;
    const submitImport = async () => {
      clear(errHost);
      const raw = jsonArea.value.trim();
      if (!raw) {
        errHost.append(banner('Select or paste a profile bundle JSON first.', 'danger'));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        errHost.append(banner(`Invalid JSON: ${e?.message || 'parse error'}`, 'danger'));
        return;
      }
      const params = new URLSearchParams();
      if (overrideId.value.trim()) params.set('id', overrideId.value.trim());
      if (conflictSel.value) params.set('onConflict', conflictSel.value);
      const path = `/api/profiles/import${params.toString() ? `?${params.toString()}` : ''}`;
      const res = await act(ctx, ctx.api(path, { method: 'POST', body: parsed }), 'Profile imported');
      if (isActionOk(res)) {
        drawerHandle?.close();
        await syncSidebarProfiles();
        await reload(true);
      } else {
        errHost.append(banner(errMsg(res, 'Import failed'), 'danger'));
      }
    };

    drawerHandle = openDrawer({
      title: 'Import profile bundle',
      subtitle: 'Restore an exported mochi-profile-bundle JSON',
      body: h(
        'div',
        { class: 'dp-form' },
        errHost,
        field('Upload JSON bundle', fileInput),
        h('div', { class: 'dp-grid-2' }, field('Target ID override (optional)', overrideId), field('If ID exists', conflictSel)),
        field('Profile bundle JSON', jsonArea),
      ),
      footer: h(
        'div',
        { class: 'dp-row' },
        button('Cancel', () => drawerHandle?.close(), { ghost: true }),
        button('Import profile', submitImport, { primary: true, icon: 'upload' }),
      ),
    });
  }

  function renderProfileCard(p, activeId) {
    const label = profileLabel(p);
    const isActive = p.id === activeId;
    const footerActions = [];

    if (!isActive) {
      footerActions.push(
        button(
          'Set active',
          async () => {
            const res = await act(ctx, ctx.api('/api/profiles/active', { method: 'POST', body: { id: p.id } }), `Activated "${label}"`);
            if (isActionOk(res)) {
              await syncSidebarProfiles();
              await reload(true);
            }
          },
          { primary: true, size: 'sm' },
        ),
      );
    }

    footerActions.push(
      button('Edit', () => openEditDrawer(p), { size: 'sm', icon: 'edit' }),
      button('Clone', () => openCloneDrawer(p), { size: 'sm', ghost: true, icon: 'copy' }),
      button(
        'Export',
        async () => {
          const res = await ctx.api(`/api/profiles/${encodeURIComponent(p.id)}/export`);
          if (!res.ok) {
            ctx.toast(errMsg(res, 'Export failed'), 'error');
            return;
          }
          if (downloadJson(`profile-${p.id}.json`, res.data, ctx)) {
            ctx.toast(`Exported "${label}"`, 'success');
          } else {
            ctx.toast('Download unavailable in this environment', 'warning');
          }
        },
        { size: 'sm', ghost: true, icon: 'export' },
      ),
    );

    if (!p.isDefault) {
      footerActions.push(
        button(
          'Delete',
          async () => {
            const ok = await confirmDialog({
              title: `Delete ${label}`,
              message: `Permanently delete profile "${label}" (${p.id}) and its SOUL.md?`,
              confirmLabel: 'Delete profile',
              danger: true,
            });
            if (!ok) return;
            const res = await act(ctx, ctx.api(`/api/profiles/${encodeURIComponent(p.id)}`, { method: 'DELETE' }), `Deleted "${label}"`);
            if (isActionOk(res)) {
              await syncSidebarProfiles();
              await reload(true);
            }
          },
          { size: 'sm', danger: true, icon: 'trash' },
        ),
      );
    }

    const metaRows = [
      ['ID', h('code', { class: 'dp-mono', text: p.id })],
      ['Model', h('code', { class: 'dp-mono', text: p.model || 'Default' })],
      ['Effort', p.reasoningEffort || 'Default'],
      ['Updated', p.updatedAt ? fmtRelative(p.updatedAt) : '—'],
    ];
    if (Array.isArray(p.enabledSkills) && p.enabledSkills.length) {
      metaRows.push(['Skills', `${p.enabledSkills.length} scoped`]);
    }
    if (Array.isArray(p.mcpServers) && p.mcpServers.length) {
      metaRows.push(['MCP servers', `${p.mcpServers.length} scoped`]);
    }

    return card(
      {
        title: label,
        subtitle: p.description || 'No description configured.',
        action: isActive ? pillBadge('Active', 'ok') : (p.isDefault ? badge('Built-in', 'info') : null),
        class: `dp-card-flex${isActive ? ' dp-card-active' : ''}`,
      },
      kvGrid(metaRows),
      h('footer', { class: 'dp-card-footer' }, h('div', { class: 'dp-row-actions' }, footerActions)),
    );
  }

  wrap.append(listHost);
  container.append(
    pageHeader(
      'Profiles',
      'Persona SOUL.md instructions, model overrides, and isolated configs',
      button('Import bundle', () => openImportDrawer(), { icon: 'upload' }),
      button('Create profile', () => openCreateDrawer(), { primary: true, icon: 'plus' }),
    ),
    wrap,
  );

  const fetchProfiles = async () => {
    const [listData, activeRes] = await Promise.all([
      getOrThrow(ctx, '/api/profiles'),
      ctx.api('/api/profiles/active'),
    ]);
    let activeId = typeof listData?.active === 'string' ? listData.active : '';
    if (activeRes.ok && activeRes.data) {
      const a = activeRes.data;
      activeId = a.id || (typeof a.active === 'string' ? a.active : (a.active && a.active.id) || activeId);
    }
    return {
      profiles: listOf(listData, 'profiles'),
      activeId,
    };
  };

  const drawProfiles = (el, { profiles, activeId }) => {
    if (!profiles.length) {
      el.append(
        emptyState(
          'No profiles found',
          'Create a profile to customize persona and model settings.',
          button('Create profile', () => openCreateDrawer(), { primary: true }),
        ),
      );
      return;
    }
    const sorted = [...profiles].sort((a, b) => {
      if (a.id === activeId) return -1;
      if (b.id === activeId) return 1;
      if (a.isDefault) return -1;
      if (b.isDefault) return 1;
      return profileLabel(a).localeCompare(profileLabel(b));
    });
    el.append(
      h('section', { class: 'dp-grid-2', 'aria-label': 'Runtime profiles' }, sorted.map((p) => renderProfileCard(p, activeId))),
    );
  };

  async function reload(silent = false) {
    if (loader && typeof loader.refresh === 'function') {
      await loader.refresh(silent);
    } else {
      loader = await loadInto(listHost, fetchProfiles, drawProfiles);
    }
  }

  await reload(false);
}

export const render = mount;
