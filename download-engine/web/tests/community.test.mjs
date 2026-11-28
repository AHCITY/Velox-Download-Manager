// Community themes engine tests: source URL resolution, catalog fetch +
// validation, saved-registry roundtrip, and the pure-visual preview snapshot.
// fetch / localStorage / document are stubbed — the engine under test never
// touches the network for real.
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const {
  COMMUNITY_SOURCES, communitySourceUrls, fetchCommunityCatalog,
  saveCommunityManifest, savedCommunityEntries, isCommunitySaved,
  removeSavedCommunityTheme, previewTheme, endThemePreview, previewActive,
  BUILTIN_THEMES,
} = await import('../assets/themes.js');

// minimal documentElement stub for the preview snapshot
function installDocStub() {
  const props = new Map();
  globalThis.document = {
    documentElement: {
      dataset: {},
      style: {
        colorScheme: '',
        getPropertyValue: (k) => props.get(k) ?? '',
        setProperty: (k, v) => props.set(k, v),
        removeProperty: (k) => props.delete(k),
      },
    },
  };
}

const goodManifest = {
  id: 'ocean-night', name: 'Ocean Night', type: 'dark', base: 'dark',
  author: 'someone', version: '1.1',
  colors: { '--accent': '#58c4ff', '--bg0': '#0a1218', '--bg1': '#0f1a22' },
};
// fails contrast: near-invisible accent on the dark base
const badManifest = {
  id: 'low-contrast', name: 'Low Contrast', type: 'dark', base: 'dark',
  colors: { '--accent': '#333333' },
};

/* ---------- sources ---------- */

test('COMMUNITY_SOURCES is empty until a registry ships', () => {
  assert.deepEqual(COMMUNITY_SOURCES, []);
});

test('communitySourceUrls: default empty, override merges, dedupes, rejects non-http', () => {
  assert.deepEqual(communitySourceUrls(), []);
  store.set('velox.community.sources', JSON.stringify([
    'https://themes.example/catalog.json',
    'not-a-url',
    'ftp://nope/x.json',
    'https://themes.example/catalog.json', // duplicate
  ]));
  assert.deepEqual(communitySourceUrls(), ['https://themes.example/catalog.json']);
  store.set('velox.community.sources', 'not json at all');
  assert.deepEqual(communitySourceUrls(), []); // corrupt override degrades to defaults
  store.delete('velox.community.sources');
});

/* ---------- catalog fetch + validation ---------- */

test('fetchCommunityCatalog: sanitizes entries, reports invalid ones honestly', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ themes: [goodManifest, badManifest] }),
  });
  const r = await fetchCommunityCatalog('https://themes.example/catalog.json');
  // the low-contrast entry is refused by the contrast gate and surfaced as an
  // honest per-theme error — it never becomes a downloadable card
  assert.equal(r.themes.length, 1);
  assert.equal(r.themes[0].theme.id, 'ocean-night');
  assert.equal(r.themes[0].theme.colors['--accent'], '#58c4ff');
  assert.ok(r.themes[0].manifest, 'raw manifest kept for install');
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /Low Contrast.*contrast|Low Contrast.*1\.46/i);
});

test('fetchCommunityCatalog: bare array catalogs work', async () => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => [goodManifest] });
  const r = await fetchCommunityCatalog('https://x/y.json');
  assert.equal(r.themes.length, 1);
  assert.deepEqual(r.errors, []);
});

test('fetchCommunityCatalog: HTTP error, non-catalog JSON and network failure are honest', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
  let r = await fetchCommunityCatalog('https://x/y.json');
  assert.equal(r.themes.length, 0);
  assert.match(r.errors[0], /HTTP 500/);

  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ hello: 1 }) });
  r = await fetchCommunityCatalog('https://x/y.json');
  assert.match(r.errors[0], /not a theme catalog/);

  globalThis.fetch = async () => { throw new Error('boom'); };
  r = await fetchCommunityCatalog('https://x/y.json');
  assert.match(r.errors[0], /boom/);
});

/* ---------- saved registry ---------- */

test('saveCommunityManifest: valid roundtrip, invalid rejected', () => {
  assert.deepEqual(savedCommunityEntries(), []);
  const res = saveCommunityManifest(goodManifest);
  assert.equal(res.ok, true);
  assert.deepEqual(savedCommunityEntries(), ['ocean-night']);
  assert.equal(isCommunitySaved('ocean-night'), true);
  assert.equal(isCommunitySaved('other'), false);

  const bad = saveCommunityManifest(badManifest);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length, 'contrast failure surfaced');

  const junk = saveCommunityManifest('not an object');
  assert.equal(junk.ok, false);

  removeSavedCommunityTheme('ocean-night');
  assert.deepEqual(savedCommunityEntries(), []);
  assert.equal(isCommunitySaved('ocean-night'), false);
});

/* ---------- live preview ---------- */

test('previewTheme applies a palette without persisting; endThemePreview restores', () => {
  installDocStub();
  const root = globalThis.document.documentElement;
  root.dataset.theme = 'dark';
  assert.equal(previewActive(), false);
  assert.equal(previewTheme(BUILTIN_THEMES.purple), true);
  assert.equal(previewActive(), true);
  assert.equal(root.dataset.theme, 'custom');
  assert.notEqual(root.style.getPropertyValue('--bg0'), ''); // palette applied

  assert.equal(endThemePreview(), true);
  assert.equal(previewActive(), false);
  assert.equal(root.dataset.theme, 'dark');                    // restored
  assert.equal(root.style.getPropertyValue('--bg0'), '');      // inline vars cleared

  // a contrast-failing theme is refused, same gate as applyTheme
  const fake = { id: 'x', name: 'x', type: 'dark', colors: { ...BUILTIN_THEMES.dark.colors } };
  fake.colors['--accent'] = '#111111';
  assert.equal(previewTheme(fake), false);
  assert.equal(previewActive(), false);
});
