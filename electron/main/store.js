'use strict';

// Muzeel store — plain Node (no Electron imports) so it can be unit
// tested. Persistence is small JSON files in a directory the main process
// owns. Cookie vaults are encrypted by functions injected from the main
// process (Electron safeStorage on the outside; a test double in tests).
//
// v0.3: everything account-scoped — accounts, one vault per account,
// connection per account, style-setup state per account. The v0.2
// single-account files are migrated by the main process using the
// takeLegacy*/getLegacy* helpers below.

const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  appearance: 'light',
  backgroundBrowser: true,
  oneAtATime: false,
  autoDownload: true,
  videosFolderLabel: 'Videos / Muzeel',
  baseUrl: 'https://muse.ai/',
};

const isValidAccountId = /^acc_[a-z0-9]+$/i;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function isUsableAccountId(id) {
  return id === 'legacy' || (typeof id === 'string' && isValidAccountId.test(id));
}

class Store {
  constructor(dir, { encrypt, decrypt } = {}) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this._encrypt = encrypt || ((s) => Buffer.from(s, 'utf8').toString('base64'));
    this._decrypt = decrypt || ((s) => Buffer.from(s, 'base64').toString('utf8'));
    this._cache = {};
  }

  _file(name) {
    return path.join(this.dir, name);
  }

  _read(name, fallback) {
    if (this._cache[name] !== undefined) return this._cache[name];
    try {
      const file = this._file(name);
      const stat = fs.statSync(file);
      if (stat.size > MAX_FILE_BYTES) throw new Error('too large');
      const raw = fs.readFileSync(file, 'utf8');
      this._cache[name] = JSON.parse(raw);
    } catch {
      // Corruption recovery: try the .bak copy.
      try {
        const bak = this._file(name + '.bak');
        const stat = fs.statSync(bak);
        if (stat.size > MAX_FILE_BYTES) throw new Error('too large');
        const raw = fs.readFileSync(bak, 'utf8');
        this._cache[name] = JSON.parse(raw);
      } catch {
        this._cache[name] = fallback;
      }
    }
    return this._cache[name];
  }

  _write(name, data) {
    this._cache[name] = data;
    // Back up the previous good copy before overwriting.
    try {
      const target = this._file(name);
      if (fs.existsSync(target)) {
        const stat = fs.statSync(target);
        if (stat.size <= MAX_FILE_BYTES) {
          const raw = fs.readFileSync(target, 'utf8');
          JSON.parse(raw); // only back up if it parses
          fs.copyFileSync(target, this._file(name + '.bak'));
        }
      }
    } catch { /* no usable previous copy — nothing to back up */ }
    const tmp = this._file(name + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this._file(name));
  }

  // settings ---------------------------------------------------------------
  getSettings() {
    return { ...DEFAULT_SETTINGS, ...this._read('settings.json', {}) };
  }

  saveSettings(partial) {
    const current = this.getSettings();
    const next = { ...current };
    const p = partial || {};
    if (p.appearance === 'light' || p.appearance === 'dark') next.appearance = p.appearance;
    if (typeof p.backgroundBrowser === 'boolean') next.backgroundBrowser = p.backgroundBrowser;
    if (typeof p.oneAtATime === 'boolean') next.oneAtATime = p.oneAtATime;
    if (typeof p.autoDownload === 'boolean') next.autoDownload = p.autoDownload;
    if (typeof p.videosFolderLabel === 'string') next.videosFolderLabel = p.videosFolderLabel.slice(0, 120);
    // baseUrl is NEVER changeable via settings — keep the current (default) value.
    next.baseUrl = current.baseUrl || DEFAULT_SETTINGS.baseUrl;
    this._write('settings.json', next);
    return next;
  }

  // meta (small key/value bookkeeping, e.g. counters) ------------------------
  getMeta(key) {
    const doc = this._read('meta.json', {});
    return doc && typeof doc === 'object' ? doc[key] : undefined;
  }

  setMeta(key, val) {
    const doc = { ...(this._read('meta.json', {}) || {}) };
    doc[key] = val;
    this._write('meta.json', doc);
    return val;
  }

  // accounts ---------------------------------------------------------------
  getAccounts() {
    return [...this._read('accounts.json', [])];
  }

  saveAccounts(list) {
    this._write('accounts.json', list || []);
    return this.getAccounts();
  }

  // jobs -------------------------------------------------------------------
  getJobs() {
    return [...this._read('jobs.json', [])];
  }

  saveJobs(jobs) {
    this._write('jobs.json', jobs);
  }

  // videos -----------------------------------------------------------------
  getVideos() {
    return [...this._read('videos.json', [])];
  }

  saveVideos(videos) {
    this._write('videos.json', videos);
  }

  // cookie vaults (one per account) ------------------------------------------
  _vaultMap() {
    const doc = this._read('vault.json', null);
    if (!doc) return {};
    if (doc.v === 2 && doc.map) return { ...doc.map };
    return {};
  }

  _saveVaultMap(map) {
    this._write('vault.json', { v: 2, map });
  }

  setVaultFor(accountId, cookieArray) {
    if (!isUsableAccountId(accountId)) return;
    const map = this._vaultMap();
    map[accountId] = this._encrypt(JSON.stringify(cookieArray || []));
    this._saveVaultMap(map);
  }

  getVaultFor(accountId) {
    if (!isUsableAccountId(accountId)) return null;
    const enc = this._vaultMap()[accountId];
    if (!enc) return null;
    try {
      const arr = JSON.parse(this._decrypt(enc));
      return Array.isArray(arr) && arr.length ? arr : null;
    } catch {
      return null;
    }
  }

  clearVaultFor(accountId) {
    if (!isUsableAccountId(accountId)) return;
    const map = this._vaultMap();
    delete map[accountId];
    this._saveVaultMap(map);
  }

  // connection (per account) -------------------------------------------------
  getConnectionFor(accountId) {
    if (!isUsableAccountId(accountId)) return { connected: false, reason: 'Not connected yet' };
    const doc = this._read('connection.json', {});
    const all = doc && doc.accounts ? doc.accounts : {};
    return { ...(all[accountId] || { connected: false, reason: 'Not connected yet' }) };
  }

  setConnectionFor(accountId, conn) {
    if (!isUsableAccountId(accountId)) return { connected: false, reason: 'Not connected yet' };
    const doc = this._read('connection.json', {});
    const all = { ...(doc && doc.accounts ? doc.accounts : {}) };
    all[accountId] = { ...conn, updatedAt: Date.now() };
    this._write('connection.json', { accounts: all });
    return all[accountId];
  }

  clearConnectionFor(accountId) {
    if (!isUsableAccountId(accountId)) return;
    const doc = this._read('connection.json', {});
    const all = { ...(doc && doc.accounts ? doc.accounts : {}) };
    delete all[accountId];
    this._write('connection.json', { accounts: all });
  }

  // style setup state (per account) --------------------------------------------
  getSetupFor(accountId) {
    if (!isUsableAccountId(accountId)) return {};
    const doc = this._read('setup.json', {});
    const all = doc && doc.accounts ? doc.accounts : {};
    return { ...(all[accountId] || {}) };
  }

  setSetupFor(accountId, map) {
    if (!isUsableAccountId(accountId)) return {};
    const doc = this._read('setup.json', {});
    const all = { ...(doc && doc.accounts ? doc.accounts : {}) };
    all[accountId] = map || {};
    this._write('setup.json', { accounts: all });
    return all[accountId];
  }

  clearSetupFor(accountId) {
    if (!isUsableAccountId(accountId)) return;
    const doc = this._read('setup.json', {});
    const all = { ...(doc && doc.accounts ? doc.accounts : {}) };
    delete all[accountId];
    this._write('setup.json', { accounts: all });
  }

  // legacy v0.2 single-account data (migration only) ---------------------------
  takeLegacyVault() {
    const doc = this._read('vault.json', null);
    if (!doc || doc.v === 2 || !doc.data) return null;
    let arr = null;
    try {
      const parsed = JSON.parse(this._decrypt(doc.data));
      if (Array.isArray(parsed) && parsed.length) arr = parsed;
    } catch { /* unreadable legacy vault — drop it */ }
    this._write('vault.json', { v: 2, map: {} });
    return arr;
  }

  getLegacyConnection() {
    const doc = this._read('connection.json', {});
    if (doc && !doc.accounts && typeof doc.connected === 'boolean') {
      return { connected: doc.connected, reason: doc.reason || '' };
    }
    return null;
  }

  getLegacySetup() {
    const doc = this._read('setup.json', {});
    if (doc && !doc.accounts && Object.keys(doc).length) return { ...doc };
    return null;
  }

  // legacy single-account accessors (kept for older tests/callers) -------------
  _legacyAccountId() {
    const accounts = this.getAccounts();
    return accounts.length ? accounts[0].id : 'legacy';
  }

  setVault(cookieArray) {
    this.setVaultFor(this._legacyAccountId(), cookieArray);
  }

  getVault() {
    return this.getVaultFor(this._legacyAccountId());
  }

  clearVault() {
    this.clearVaultFor(this._legacyAccountId());
  }

  getConnection() {
    return this.getConnectionFor(this._legacyAccountId());
  }

  setConnection(conn) {
    return this.setConnectionFor(this._legacyAccountId(), conn);
  }

  getSetup() {
    return this.getSetupFor(this._legacyAccountId());
  }

  setSetup(map) {
    return this.setSetupFor(this._legacyAccountId(), map);
  }
}

module.exports = { Store, DEFAULT_SETTINGS };
