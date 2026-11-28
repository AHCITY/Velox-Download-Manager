// Community Themes dialog — browse, preview and download themes from the
// online community catalog (Appearance tab → Community themes).
//
// Everything flows through the same gates as a local install (assets/themes.js):
//   - catalog fetch → sanitizeTheme() → WCAG contrast gate → card,
//   - Preview applies the palette live WITHOUT persisting anything
//     (snapshot restore on close / on install),
//   - Download installs through the desktop themes folder (Tauri
//     theme_install) plus the browser-side saved registry, applies the theme
//     and persists the choice — exactly like "Install theme…" does.
// A dead or malformed source degrades to an honest inline error, never a
// broken dialog.
import { icon } from '../icons.js';
import { store, setPrefs, toast } from '../store.js';
import { el, esc, openDialog } from '../ui.js';
import {
  communitySourceUrls, fetchCommunityCatalog, isCommunitySaved,
  saveCommunityManifest, previewTheme, endThemePreview,
  registerCustomTheme, applyTheme,
} from '../themes.js';

let dlg = null;        // open dialog handle ({ dlg, close })
let entries = [];      // [{ theme, manifest }]
let entryErrors = [];  // ["source — error", …]
let loading = false;
let previewId = null;  // theme id currently previewed
let busyId = null;     // card being installed (button spin)

/** Open the Community themes dialog. `opts.onInstalled` fires after a theme
 *  was downloaded + applied so the Appearance tab can repaint its swatches. */
export function openCommunityThemes({ onInstalled } = {}) {
  if (dlg) return dlg;
  dlg = openDialog(
    `<div class="dialog ct-dialog" tabindex="-1">
      <div class="dialog-head">
        <h3>${icon('globe', 15)} Community themes</h3>
        <button class="icon-btn" id="ctReload" title="Refresh catalog" aria-label="Refresh catalog">${icon('refresh', 14)}</button>
        <button class="icon-btn" data-close title="Close" aria-label="Close">${icon('x', 15)}</button>
      </div>
      <div class="dialog-body ct-body">
        <div class="ct-status" id="ctStatus"></div>
        <div class="ct-errors" id="ctErrors" hidden></div>
        <div class="ct-grid" id="ctGrid"></div>
        <div class="ct-note">Themes are plain color palettes (JSON) and pass the same
        security + contrast checks as locally installed ones. Preview applies
        temporarily; Download installs and activates.</div>
      </div>
    </div>`,
    { onClose: () => { stopPreview(); dlg = null; } },
  );
  dlg.dlg.querySelector('#ctReload').onclick = () => load(onInstalled);
  load(onInstalled);
  return dlg;
}

function stopPreview() {
  if (previewId) {
    endThemePreview();
    previewId = null;
  }
}

async function load(onInstalled) {
  const status = dlg.dlg.querySelector('#ctStatus');
  const grid = dlg.dlg.querySelector('#ctGrid');
  const errBox = dlg.dlg.querySelector('#ctErrors');
  stopPreview();
  entryErrors = [];

  const sources = communitySourceUrls();
  if (!sources.length) {
    errBox.hidden = true;
    grid.replaceChildren(el(`<div class="ct-empty">
      <div class="ct-empty-icon">${icon('globe', 28)}</div>
      <h3>No community sources yet</h3>
      <p>The community catalog is ready and waiting for its first theme
      registry. Meanwhile you can install themes from a <b>.json</b> file with
      “Install theme…” right below — the format is documented in
      docs/THEMES.md.</p>
    </div>`));
    status.textContent = '';
    return;
  }

  loading = true;
  status.textContent = `Loading ${sources.length} community source${sources.length > 1 ? 's' : ''}…`;
  grid.replaceChildren(...Array.from({ length: 4 }, () =>
    el(`<div class="ct-card ct-skel"><div class="skel" style="height:64px"></div>
        <div class="skel" style="height:14px;width:70%"></div>
        <div class="skel" style="height:12px;width:45%"></div></div>`)));
  errBox.hidden = true;

  const results = await Promise.all(sources.map(fetchCommunityCatalog));
  const seen = new Set();
  entries = [];
  for (const r of results) {
    for (const e of r.themes) {
      if (!seen.has(e.theme.id)) { seen.add(e.theme.id); entries.push(e); }
    }
    for (const msg of r.errors) entryErrors.push(`${r.url} — ${msg}`);
  }
  loading = false;

  if (entryErrors.length) {
    errBox.hidden = false;
    errBox.replaceChildren(...entryErrors.map((m) => el(`<div class="ct-err">${icon('alertTriangle', 12)} ${esc(m)}</div>`)));
  }

  if (!entries.length) {
    grid.replaceChildren(el(`<div class="ct-empty">
      <h3>No downloadable themes found</h3>
      <p>${entryErrors.length
        ? 'The configured sources could not provide valid themes — see the errors above.'
        : 'The sources are reachable but list no themes yet.'}</p>
    </div>`));
    status.textContent = '';
    return;
  }
  status.textContent = `${entries.length} theme${entries.length > 1 ? 's' : ''} available`;
  paint(grid, onInstalled);
}

function paint(grid, onInstalled) {
  grid.replaceChildren(...entries.map((e) => card(e, onInstalled)));
}

function miniPalette(theme) {
  const c = theme.colors;
  return `<div class="ct-mini" style="background:${esc(c['--bg1'])};border-color:${esc(c['--line2'])}">
    <div class="ct-mini-bar" style="background:${esc(c['--accent'])}"></div>
    <div class="ct-mini-bar" style="background:${esc(c['--ok'])};width:62%"></div>
    <div class="ct-mini-dots">
      ${['--t1', '--accent', '--purple', '--warn', '--err'].map((k) =>
        `<span style="background:${esc(c[k])}"></span>`).join('')}
    </div>
  </div>`;
}

function card(entry, onInstalled) {
  const t = entry.theme;
  const saved = isCommunitySaved(t.id) || t.id === store.prefs.theme;
  const previewing = previewId === t.id;
  const node = el(`<div class="ct-card ${previewing ? 'ct-previewing' : ''}">
    ${miniPalette(t)}
    <div class="ct-title">
      <span class="ct-name">${esc(t.name)}</span>
      <span class="chip ${t.type === 'light' ? 'queued' : 'downloading'}">${t.type}</span>
    </div>
    <div class="ct-meta">${t.author ? `by ${esc(t.author)}` : 'community theme'}${t.version ? ` · v${esc(t.version)}` : ''}</div>
    <div class="ct-actions">
      <button class="btn sm ghost" data-act="preview">${icon('eye', 12)} ${previewing ? 'Stop preview' : 'Preview'}</button>
      ${saved
        ? `<button class="btn sm" data-act="use">${icon('check', 12)} Use theme</button>`
        : `<button class="btn sm" data-act="download">${icon('download', 12)} Download</button>`}
    </div>
  </div>`);

  node.querySelector('[data-act="preview"]').onclick = () => {
    if (previewId === t.id) {
      stopPreview();
    } else {
      stopPreview();
      if (previewTheme(t)) previewId = t.id;
    }
    paint(dlg.dlg.querySelector('#ctGrid'), onInstalled);
  };

  node.querySelector('[data-act="use"], [data-act="download"]').onclick = async () => {
    await install(entry, onInstalled);
  };
  return node;
}

async function install(entry, onInstalled) {
  const t = entry.theme;
  const errBox = dlg?.dlg.querySelector('#ctErrors');
  const fail = (msg) => {
    if (errBox) {
      errBox.hidden = false;
      errBox.replaceChildren(el(`<div class="ct-err">${icon('alertTriangle', 12)} ${esc(msg)}</div>`));
    }
  };
  if (busyId) return;
  busyId = t.id;
  try {
    // 1) desktop: persist into the app themes folder FIRST — the theme is only
    //    reported installed when persistence actually succeeded.
    if (window.__TAURI__?.core?.invoke) {
      try {
        await window.__TAURI__.core.invoke('theme_install', { json: JSON.stringify(entry.manifest) });
      } catch (e) {
        busyId = null;
        fail(`Could not save the theme: ${e}`);
        return;
      }
    }
    // 2) browser-side registry keeps it re-installable + marks the card saved
    saveCommunityManifest(entry.manifest);
    // 3) apply + persist the choice
    registerCustomTheme(t);
    if (!applyTheme(t.id)) {
      busyId = null;
      fail(`“${t.name}” failed the contrast check and was not applied.`);
      return;
    }
    stopPreview();
    setPrefs({ theme: t.id });
    toast('ok', 'Theme downloaded', t.name);
    onInstalled?.();
    paint(dlg.dlg.querySelector('#ctGrid'), onInstalled);
  } finally {
    busyId = null;
  }
}
