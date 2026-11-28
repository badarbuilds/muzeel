'use strict';

// Parses cookies pasted by the user in any of the common export formats:
//   - Cookie-Editor / EditThisCookie JSON array
//   - JSON object map: { "name": "value", ... }
//   - Header string: "a=1; b=2"
//   - Netscape cookie file lines (tab separated)
//
// v0.7 hardening: every parsed cookie is FORCED to domain '.muse.ai' and
// path '/' — the domain/path/url carried by the pasted export is never
// trusted, so a crafted export cannot plant cookies for another site in
// the dedicated Muse profile. Cookie names must be valid RFC 6265
// tokens, CR/LF/control characters are stripped from names and values,
// and oversized names/values are dropped.

const DEFAULT_DOMAIN = '.muse.ai';
const DEFAULT_PATH = '/';

const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MAX_NAME_LENGTH = 256;
const MAX_VALUE_LENGTH = 8192;

function friendlyError() {
  return new Error('No cookies found in the pasted text');
}

function stripControls(s) {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/[\u0000-\u001F\u007F]/g, '');
}

// Returns a sanitized cookie, or null when the name/value cannot be
// trusted (invalid token name, or over the size caps).
function baseCookie(name, value) {
  const cleanName = stripControls(name === undefined || name === null ? '' : String(name)).trim();
  const cleanValue = stripControls(value === undefined || value === null ? '' : String(value));
  if (!cleanName || !COOKIE_NAME_RE.test(cleanName)) return null;
  if (cleanName.length > MAX_NAME_LENGTH || cleanValue.length > MAX_VALUE_LENGTH) return null;
  return {
    name: cleanName,
    value: cleanValue,
    domain: DEFAULT_DOMAIN,
    path: DEFAULT_PATH,
  };
}

function fromJsonEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const name = entry.name || entry.Name || entry.key;
  if (!name) return null;
  const cookie = baseCookie(name, entry.value !== undefined ? entry.value : entry.Value);
  if (!cookie) return null;
  // entry.domain / entry.path / entry.url are deliberately ignored:
  // baseCookie already forced '.muse.ai' + '/'.
  const expires = entry.expirationDate !== undefined ? entry.expirationDate : entry.expires;
  if (expires !== undefined && expires !== null && expires !== '') {
    const n = Number(expires);
    if (Number.isFinite(n) && n > 0) cookie.expires = Math.floor(n);
    else if (typeof expires === 'string') {
      const t = Date.parse(expires);
      if (Number.isFinite(t)) cookie.expires = Math.floor(t / 1000);
    }
  }
  if (entry.httpOnly !== undefined) cookie.httpOnly = Boolean(entry.httpOnly);
  if (entry.secure !== undefined) cookie.secure = Boolean(entry.secure);
  if (entry.session) delete cookie.expires;
  return cookie;
}

function parseJson(text) {
  const data = JSON.parse(text);
  const out = [];
  if (Array.isArray(data)) {
    for (const entry of data) {
      const c = fromJsonEntry(entry);
      if (c) out.push(c);
    }
    return out;
  }
  if (data && typeof data === 'object') {
    // Either a single cookie object or a { name: value } map.
    if (data.name && (data.value !== undefined || data.Value !== undefined)) {
      const c = fromJsonEntry(data);
      return c ? [c] : [];
    }
    for (const [name, value] of Object.entries(data)) {
      if (value === null || typeof value === 'object') continue;
      const c = baseCookie(name, value);
      if (c) out.push(c);
    }
    return out;
  }
  return out;
}

function parseNetscapeLine(line) {
  let httpOnly = false;
  let working = line;
  if (working.startsWith('#HttpOnly_')) {
    httpOnly = true;
    working = working.slice('#HttpOnly_'.length);
  } else if (working.startsWith('#')) {
    return null; // comment
  }
  const parts = working.split('\t');
  if (parts.length < 7) return null;
  // The line's domain and path fields are deliberately ignored: every
  // cookie is forced to '.muse.ai' + '/' (see baseCookie).
  const [, , , secure, expires, name, ...valueParts] = parts;
  if (!name) return null;
  const cookie = baseCookie(name.trim(), valueParts.join('\t'));
  if (!cookie) return null;
  cookie.secure = /^true$/i.test((secure || '').trim());
  const exp = Number(expires);
  if (Number.isFinite(exp) && exp > 0) cookie.expires = Math.floor(exp);
  if (httpOnly) cookie.httpOnly = true;
  return cookie;
}

function parseHeaderString(text) {
  const out = [];
  const flat = text.replace(/[\r\n]+/g, ';');
  for (const part of flat.split(';')) {
    const piece = part.trim();
    if (!piece) continue;
    const eq = piece.indexOf('=');
    if (eq <= 0) continue;
    const name = piece.slice(0, eq).trim();
    const value = piece.slice(eq + 1).trim();
    if (!name) continue;
    const c = baseCookie(name, value);
    if (c) out.push(c);
  }
  return out;
}

function parseCookies(text) {
  if (text === undefined || text === null) throw friendlyError();
  const raw = String(text).trim();
  if (!raw) throw friendlyError();

  let result = [];

  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      result = parseJson(raw);
    } catch {
      result = [];
    }
  }

  if (!result.length) {
    const lines = raw.split(/\r?\n/);
    const netscape = [];
    let sawNetscape = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue; // blank line
      if (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_')) continue; // comment
      if (line.includes('\t')) {
        sawNetscape = true;
        const c = parseNetscapeLine(line);
        if (c) netscape.push(c);
      }
    }
    if (sawNetscape) {
      result = netscape;
    } else {
      result = parseHeaderString(raw);
    }
  }

  result = result.filter((c) => c && c.name);
  if (!result.length) throw friendlyError();
  return result;
}

module.exports = { parseCookies };
