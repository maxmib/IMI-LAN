// A pending edit on an enabled camera must not activate its old (possibly all-day) plan.
export function blocksRecordingStart(plans, saved, cameras = []) {
  return Object.entries(plans).some(([name, draft]) =>
    !!draft && (saved?.[name]?.enabled || cameras.some((c) => c.name === name && c.enabled)));
}

// Track only fields explicitly edited. A later explicit stop supersedes the switch intent.
export function mergeIntent(previous, patch, unknown) {
  const cameras = { ...previous?.cameras };
  for (const [name, change] of Object.entries(patch.cameras || {})) {
    const { label, ...fields } = change;
    cameras[name] = { ...cameras[name], ...fields };
    if (fields.mode === 'all') delete cameras[name].periods;
  }
  return { ...previous, ...patch, cameras, unknown: unknown || !!previous?.unknown };
}

export function coherentSnapshot(status, settings) {
  if (typeof settings?.enabled !== 'boolean' || status?.enabled !== settings.enabled ||
      !Array.isArray(status.cameras) || !settings.cameras) return false;
  if (new Set(status.cameras.map(c => c.name)).size !== status.cameras.length) return false;
  for (const [name, saved] of Object.entries(settings.cameras)) {
    if (typeof saved?.enabled !== 'boolean' || (saved.enabled && !status.cameras.some(c => c.name === name))) return false;
    if (saved.mode && !['scheduled', 'all'].includes(saved.mode)) return false;
  }
  for (const c of status.cameras) {
    const saved = settings.cameras[c.name];
    if (typeof c.enabled !== 'boolean' || c.enabled !== (saved?.enabled ?? false)) return false;
    if (c.enabled && !saved) return false;
    if (saved?.mode === 'scheduled' && (!Array.isArray(saved.periods) || !saved.periods.length)) return false;
  }
  return true;
}

function matchesPlan(saved, patch) {
  if ((saved.mode || 'all') !== patch.mode) return false;
  if (patch.mode === 'all') return true;
  return Array.isArray(saved.periods) && saved.periods.length === patch.periods?.length &&
    patch.periods.every((p, i) => p.start === saved.periods[i].start && p.end === saved.periods[i].end &&
      JSON.stringify(p.days) === JSON.stringify(saved.periods[i].days));
}

// Call only with a coherent pair. Confirm switches independently, but keep mode and periods together.
export function remainingIntent(intent, status, settings) {
  const pending = { ...intent, cameras: {} };
  for (const field of ['enabled', 'dir', 'retention_days', 'segment_secs', 'max_bytes']) {
    if (settings[field] === intent[field]) delete pending[field];
  }
  for (const [name, patch] of Object.entries(intent.cameras)) {
    const saved = settings.cameras[name];
    const rest = { ...patch };
    if (saved && status.cameras.some(c => c.name === name)) {
      if (saved.enabled === patch.enabled) delete rest.enabled;
      if ((saved.audio ?? false) === patch.audio) delete rest.audio;
      if (patch.mode && matchesPlan(saved, patch)) {
        delete rest.mode;
        delete rest.periods;
      }
    }
    if (Object.keys(rest).length) pending.cameras[name] = rest;
  }
  return Object.keys(pending.cameras).length || Object.keys(pending).some(k => k !== 'cameras' && k !== 'unknown')
    ? pending : null;
}

export function confirmsIntent(intent, status, settings) {
  return coherentSnapshot(status, settings) && !remainingIntent(intent, status, settings);
}

// 400/401/403 are rejected before the gateway writes anything; 409 is only a
// rejection when it targets an explicit directory (see validateSettingsTarget).
// Everything else (5xx, timeout, dropped connection) may have been applied.
export function rejectsWrite(err, body) {
  if (err?.status === 400 || err?.status === 401 || err?.status === 403) return true;
  return err?.status === 409 && !!err.gatewayError && !!body && 'dir' in body;
}

// A confirmed camera plan write settles its draft even if the panel unmounts
// mid-request. Returns the same object when nothing changes.
export function dropSavedDrafts(plans, cameras = {}) {
  const names = Object.entries(cameras || {})
    .filter(([, change]) => change && 'mode' in change)
    .map(([name]) => name);
  if (!plans || !names.some((name) => plans[name])) return plans;
  const next = { ...plans };
  for (const name of names) delete next[name];
  return next;
}
