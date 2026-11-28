'use strict';

// Tests for the v0.8.0 auto-updater helpers (electron/main/updater.js).
// Pure functions + class guards only — no network is touched here.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const { MuzeelUpdater, compareVersions, parseLatestRelease } = require('../../electron/main/updater');

const SHA = 'a'.repeat(64);

function release(overrides = {}) {
  return {
    tag_name: 'v0.9.0',
    published_at: '2026-11-29T10:00:00Z',
    body: `What is new in this release.\n\nSHA256: ${SHA}`,
    assets: [
      { name: 'Muzeel-Setup-0.9.0.exe', size: 99141761, browser_download_url: 'https://github.com/badarbuilds/muzeel/releases/download/v0.9.0/Muzeel-Setup-0.9.0.exe' },
      { name: 'notes.txt', size: 120, browser_download_url: 'https://example.invalid/notes.txt' },
    ],
    ...overrides,
  };
}

test('compareVersions: numeric compare, tolerates v prefix and missing parts', () => {
  assert.equal(compareVersions('0.8.0', 'v0.7.0'), 1);
  assert.equal(compareVersions('v0.7.0', '0.7.0'), 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.7.1', '0.7.0'), 1);
  assert.equal(compareVersions('0.7.0', '0.7.1'), -1);
  assert.equal(compareVersions('0.7.0', '0.7.0'), 0);
  assert.equal(compareVersions('2', '1.9.9'), 1);
});

test('parseLatestRelease: newer release returns full update info incl. sha256', () => {
  const rel = parseLatestRelease(release(), '0.7.0');
  assert.equal(rel.latestVersion, '0.9.0');
  assert.equal(rel.releaseDate, '2026-11-29T10:00:00Z');
  assert.ok(rel.notes.includes('What is new'));
  assert.equal(rel.assetName, 'Muzeel-Setup-0.9.0.exe');
  assert.equal(rel.assetSize, 99141761);
  assert.equal(rel.downloadUrl, 'https://github.com/badarbuilds/muzeel/releases/download/v0.9.0/Muzeel-Setup-0.9.0.exe');
  assert.equal(rel.sha256, SHA);
});

test('parseLatestRelease: same or older version returns null', () => {
  assert.equal(parseLatestRelease(release(), '0.9.0'), null);
  assert.equal(parseLatestRelease(release(), 'v0.9.0'), null);
  assert.equal(parseLatestRelease(release(), '1.0.0'), null);
  assert.equal(parseLatestRelease(release({ tag_name: 'v0.6.0' }), '0.7.0'), null);
  assert.equal(parseLatestRelease(null, '0.7.0'), null);
  assert.equal(parseLatestRelease({}, '0.7.0'), null);
});

test('parseLatestRelease: newer release without an exe asset returns info with assetName null', () => {
  // Documented sentinel: null means "not newer"; a newer release with no
  // installer still returns its info but with assetName/downloadUrl null,
  // and MuzeelUpdater.check() maps that to the no-installer error state.
  const rel = parseLatestRelease(release({
    assets: [{ name: 'source.zip', size: 10, browser_download_url: 'https://example.invalid/source.zip' }],
  }), '0.7.0');
  assert.equal(rel.latestVersion, '0.9.0');
  assert.equal(rel.assetName, null);
  assert.equal(rel.downloadUrl, null);
  assert.equal(rel.updateKind, null);
});

test('parseLatestRelease: falls back to any .exe asset, sha256 null when absent', () => {
  const rel = parseLatestRelease(release({
    body: 'No checksum in these notes.',
    assets: [{ name: 'Muzeel-Portable.exe', size: 42, browser_download_url: 'https://example.invalid/Muzeel-Portable.exe' }],
  }), '0.7.0');
  assert.equal(rel.assetName, 'Muzeel-Portable.exe');
  assert.equal(rel.assetSize, 42);
  assert.equal(rel.sha256, null);
});

test('MuzeelUpdater: initial status shape and download/install guards', async () => {
  const sent = [];
  const updater = new MuzeelUpdater({
    version: '0.7.0',
    updatesDir: path.join(os.tmpdir(), 'muzeel-updater-test'),
    store: { getMeta: () => undefined, setMeta: () => {} },
    send: (s) => sent.push(s),
  });
  const st = updater.getStatus();
  assert.equal(st.state, 'idle');
  assert.equal(st.currentVersion, '0.7.0');
  assert.equal(st.latestVersion, null);
  assert.equal(st.updateKind, null);
  assert.equal(st.progress, 0);
  assert.equal(st.downloadedPath, null);
  assert.equal(st.error, null);

  assert.deepEqual(await updater.download(), { ok: false, error: 'No update is ready to download.' });
  assert.equal(updater.install().ok, false);
  // getStatus returns a copy — mutating it must not leak into the updater.
  st.state = 'hacked';
  assert.equal(updater.getStatus().state, 'idle');
});

// ---------------------------------------------------------------------------
// v0.9.0 patch updates: Muzeel-Patch-*.exe is preferred over the full
// Muzeel-Setup-*.exe, and each kind verifies against its own checksum line.

const PATCH_SHA = 'b'.repeat(64);

function releaseWithBoth(overrides = {}) {
  return release({
    tag_name: 'v0.9.1',
    body: `Patch and full builds in this release.\n\nPATCH_SHA256: ${PATCH_SHA}\nSHA256: ${SHA}`,
    assets: [
      { name: 'Muzeel-Setup-0.9.1.exe', size: 99141761, browser_download_url: 'https://example.invalid/Muzeel-Setup-0.9.1.exe' },
      { name: 'Muzeel-Patch-0.9.1.exe', size: 1234567, browser_download_url: 'https://example.invalid/Muzeel-Patch-0.9.1.exe' },
    ],
    ...overrides,
  });
}

test('parseLatestRelease: patch asset is preferred when a release has both, kind patch', () => {
  const rel = parseLatestRelease(releaseWithBoth(), '0.9.0');
  assert.equal(rel.updateKind, 'patch');
  assert.equal(rel.assetName, 'Muzeel-Patch-0.9.1.exe');
  assert.equal(rel.assetSize, 1234567);
  assert.equal(rel.downloadUrl, 'https://example.invalid/Muzeel-Patch-0.9.1.exe');
  // The patch verifies against the PATCH_SHA256 line, not the generic one.
  assert.equal(rel.sha256, PATCH_SHA);
});

test('parseLatestRelease: only the full installer -> kind full, generic SHA256 used', () => {
  const rel = parseLatestRelease(releaseWithBoth({
    assets: [
      { name: 'Muzeel-Setup-0.9.1.exe', size: 99141761, browser_download_url: 'https://example.invalid/Muzeel-Setup-0.9.1.exe' },
    ],
  }), '0.9.0');
  assert.equal(rel.updateKind, 'full');
  assert.equal(rel.assetName, 'Muzeel-Setup-0.9.1.exe');
  // Body still carries a PATCH_SHA256 line — the full installer must pick
  // the generic SHA256 line instead.
  assert.equal(rel.sha256, SHA);
});

test('parseLatestRelease: full release with ONLY a PATCH_SHA256 line yields sha256 null', () => {
  const rel = parseLatestRelease(release({
    body: `Only the patch checksum is listed here.\n\nPATCH_SHA256: ${PATCH_SHA}`,
  }), '0.7.0');
  assert.equal(rel.updateKind, 'full');
  assert.equal(rel.assetName, 'Muzeel-Setup-0.9.0.exe');
  assert.equal(rel.sha256, null);
});

test('parseLatestRelease: patch kind falls back to the generic SHA256 line when no PATCH_SHA256', () => {
  const rel = parseLatestRelease(releaseWithBoth({
    body: `Notes without a patch-specific checksum.\n\nSHA256: ${SHA}`,
  }), '0.9.0');
  assert.equal(rel.updateKind, 'patch');
  assert.equal(rel.sha256, SHA);
});
