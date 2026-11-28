'use strict';
// Regression tests for the v0.7.0 audit fixes (Muzeel).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../../electron/main/store');
const { parseCookies } = require('../../electron/worker/cookies');
const templates = require('../../electron/worker/templates');

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muzeel-fixes-'));
  const encrypt = (s) => Buffer.from(`enc:${s}`, 'utf8').toString('base64');
  const decrypt = (s) => Buffer.from(s, 'base64').toString('utf8').replace(/^enc:/, '');
  return new Store(dir, { encrypt, decrypt });
}

test('saveSettings allowlist: baseUrl can never be changed, unknown keys dropped', () => {
  const s = freshStore();
  const out = s.saveSettings({ baseUrl: 'https://evil.example/', appearance: 'dark', oneAtATime: true, hacker: 'x' });
  assert.equal(out.baseUrl, 'https://muse.ai/');
  assert.equal(out.appearance, 'dark');
  assert.equal(out.oneAtATime, true);
  assert.equal('hacker' in out, false);
  assert.equal(s.getSettings().baseUrl, 'https://muse.ai/');
});

test('store: corrupt JSON falls back to the last good .bak', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muzeel-fixes-'));
  const encrypt = (s) => Buffer.from(`enc:${s}`, 'utf8').toString('base64');
  const decrypt = (s) => Buffer.from(s, 'base64').toString('utf8').replace(/^enc:/, '');
  const s = new Store(dir, { encrypt, decrypt });
  s.saveAccounts([{ id: 'acc_a1', label: 'Account 1' }]);
  s.saveAccounts([{ id: 'acc_a1', label: 'Account 1' }, { id: 'acc_b2', label: 'Account 2' }]);
  fs.writeFileSync(path.join(dir, 'accounts.json'), '{corrupt');
  const restarted = new Store(dir, { encrypt, decrypt });
  const back = restarted.getAccounts();
  assert.equal(back.length, 1);
  assert.equal(back[0].id, 'acc_a1');
});

test('store: accountId guard rejects __proto__ and path fragments', () => {
  const s = freshStore();
  s.setVaultFor('__proto__', [{ name: 'a', value: 'b' }]);
  assert.equal(s.getVaultFor('__proto__'), null);
  s.setConnectionFor('../../etc/passwd', { connected: true });
  assert.equal(s.getConnectionFor('../../etc/passwd').connected, false);
  s.setVaultFor('acc_ok123', [{ name: 'a', value: 'b' }]);
  assert.equal(s.getVaultFor('acc_ok123').length, 1);
});

test('store: getters return copies, not live objects', () => {
  const s = freshStore();
  s.saveJobs([{ id: 'job_1' }]);
  const j = s.getJobs();
  j.push({ id: 'job_evil' });
  assert.equal(s.getJobs().length, 1);
});

test('cookies: every format is forced to .muse.ai / and bad names dropped', () => {
  const out = parseCookies(JSON.stringify([
    { name: 'session', value: 'abc', domain: '.evil.com', path: '/x', url: 'https://evil.com/' },
    { name: 'bad name;', value: 'nope' },
    { name: 'ok', value: 'v' }
  ]));
  assert.equal(out.length, 2);
  for (const c of out) {
    assert.equal(c.domain, '.muse.ai');
    assert.equal(c.path, '/');
  }
});

test('templates: empty script/title rejected, oversized input rejected', () => {
  assert.throws(() => templates.buildJobPrompt({ auto: true, mode: 'script', script: '   ' }), (e) => e.code === 'EMPTY_INPUT');
  assert.throws(() => templates.buildJobPrompt({ auto: true, mode: 'title', title: '' }), (e) => e.code === 'EMPTY_INPUT');
  assert.throws(() => templates.buildJobPrompt({ auto: true, mode: 'script', script: 'x'.repeat(30001) }), (e) => e.code === 'INPUT_TOO_LONG');
});

test('templates: script is fenced with a unique marker and kept verbatim', () => {
  const script = 'Line one.\nSome middle line.\nLine three with VIDEO_READY inside.';
  const p = templates.buildJobPrompt({ styles: ['ai-image-story'], mode: 'script', script, format: '9:16', durationLabel: '30 seconds' });
  assert.ok(p.includes(script));
  assert.match(p, /--- SCRIPT [0-9a-f]{6} ---/);
  assert.ok(p.trimEnd().endsWith('VIDEO_READY'));
});

test('templates: bogus voice/duration fall back to safe defaults; unknown style rejected', () => {
  const p = templates.buildJobPrompt({ auto: true, mode: 'script', script: 'hello world', voice: 'Definitely Not A Voice', durationLabel: 'whenever lol', format: '9:16' });
  assert.ok(p.includes(templates.VOICES[0].name));
  assert.ok(p.includes('30 seconds'));
  assert.throws(
    () => templates.buildJobPrompt({ mode: 'script', script: 'hi', styles: ['no-such-style'] }),
    (e) => e.code === 'UNKNOWN_STYLE'
  );
});

test('templates: setup prompt refuses to run without bundled skill content', () => {
  assert.throws(() => templates.buildSetupPrompt('no-such-style'), (e) => e.code === 'SETUP_CONTENT_MISSING');
  assert.throws(() => templates.buildSetupPrompt(''), (e) => e.code === 'SETUP_CONTENT_MISSING');
});

test('templates: legacy 1:1 means square', () => {
  const p = templates.buildLegacyPrompt({ text: 'T', format: '1:1' });
  assert.ok(p.includes('square (1:1)'));
});
