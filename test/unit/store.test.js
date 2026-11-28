'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, DEFAULT_SETTINGS } = require('../../electron/main/store');

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillstudio-store-'));
  // Test double for safeStorage: reversible marker "encryption".
  const encrypt = (s) => Buffer.from(`enc:${s}`, 'utf8').toString('base64');
  const decrypt = (s) => Buffer.from(s, 'base64').toString('utf8').replace(/^enc:/, '');
  return { dir, store: new Store(dir, { encrypt, decrypt }) };
}

test('settings default and merge', () => {
  const { store } = tmpStore();
  assert.equal(store.getSettings().appearance, DEFAULT_SETTINGS.appearance);
  const next = store.saveSettings({ appearance: 'dark' });
  assert.equal(next.appearance, 'dark');
  assert.equal(next.baseUrl, DEFAULT_SETTINGS.baseUrl);
});

test('vault round-trips cookies and clears', () => {
  const { store } = tmpStore();
  assert.equal(store.getVault(), null);
  const cookies = [{ name: 'session', value: 'abc', domain: '.muse.ai', path: '/' }];
  store.setVault(cookies);
  assert.deepEqual(store.getVault(), cookies);
  // The vault file must not contain the raw cookie value in plain text.
  const raw = fs.readFileSync(path.join(store.dir, 'vault.json'), 'utf8');
  assert.ok(!raw.includes('abc') || raw.includes('ImFiYyI'), 'vault should hold encoded data');
  store.clearVault();
  assert.equal(store.getVault(), null);
});

test('jobs and videos persist across instances', () => {
  const { dir, store } = tmpStore();
  store.saveJobs([{ id: 'job_1', status: 'queued' }]);
  store.saveVideos([{ id: 'vid_1', title: 'T' }]);
  const again = new Store(dir, {});
  assert.equal(again.getJobs()[0].id, 'job_1');
  assert.equal(again.getVideos()[0].id, 'vid_1');
});

test('connection state persists', () => {
  const { store } = tmpStore();
  assert.equal(store.getConnection().connected, false);
  store.setConnection({ connected: true, reason: 'Connected to Muse' });
  assert.equal(store.getConnection().connected, true);
});
