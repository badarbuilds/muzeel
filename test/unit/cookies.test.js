'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCookies } = require('../../electron/worker/cookies');

test('parses a header string', () => {
  const out = parseCookies('a=1; b=2; session=abc=def');
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { name: 'a', value: '1', domain: '.muse.ai', path: '/' });
  assert.equal(out[1].name, 'b');
  assert.equal(out[2].value, 'abc=def'); // values may contain '='
});

test('parses a Cookie-Editor / EditThisCookie JSON array', () => {
  const input = JSON.stringify([
    {
      name: 'sessionid', value: 'xyz', domain: '.muse.ai', path: '/',
      expirationDate: 1893456000, httpOnly: true, secure: true, session: false,
    },
    { name: 'theme', value: 'dark', domain: '.muse.ai', path: '/', session: true },
  ]);
  const out = parseCookies(input);
  assert.equal(out.length, 2);
  assert.equal(out[0].name, 'sessionid');
  assert.equal(out[0].expires, 1893456000);
  assert.equal(out[0].httpOnly, true);
  assert.equal(out[0].secure, true);
  assert.equal(out[1].expires, undefined); // session cookie carries no expiry
});

test('parses a JSON object map', () => {
  const out = parseCookies(JSON.stringify({ a: '1', b: 'two' }));
  assert.equal(out.length, 2);
  assert.equal(out[0].domain, '.muse.ai');
  assert.equal(out[1].value, 'two');
});

test('parses Netscape cookie lines, skipping comments and blanks', () => {
  const input = [
    '# Netscape HTTP Cookie File',
    '',
    '.muse.ai\tTRUE\t/\tTRUE\t1893456000\tsessionid\tabc123',
    '#HttpOnly_.muse.ai\tTRUE\t/\tFALSE\t1893456000\ttoken\ttok1',
    '.muse.ai\tTRUE\t/api\tFALSE\t0\tpref\tdark',
  ].join('\n');
  const out = parseCookies(input);
  assert.equal(out.length, 3);
  assert.equal(out[0].name, 'sessionid');
  assert.equal(out[0].secure, true);
  assert.equal(out[0].expires, 1893456000);
  assert.equal(out[1].httpOnly, true);
  assert.equal(out[2].path, '/');
  assert.equal(out[2].expires, undefined); // 0 means session cookie
});

test('throws a friendly error when nothing parses', () => {
  for (const bad of ['', '   ', 'no cookies here', '# only a comment', '[]', '{}']) {
    assert.throws(
      () => parseCookies(bad),
      (err) => err.message === 'No cookies found in the pasted text',
      `expected friendly error for ${JSON.stringify(bad)}`
    );
  }
});
