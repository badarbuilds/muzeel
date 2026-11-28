'use strict';

// Muzeel auto-updater — pure Node (https / fs / path / crypto /
// child_process), no Electron imports. Electron bits are injected by
// electron/main/index.js: the current app version, the updates folder,
// the app Store (for the last-check timestamp) and a send() that pushes
// status objects to the renderer.
//
// Source of truth: the latest GitHub Release of badarbuilds/muzeel.
// A release counts as an update when its tag is newer than the running
// version AND it carries a Windows installer asset. PATCH installers
// (Muzeel-Patch-*.exe — tiny, they replace only app.asar) are preferred
// over the full installer (Muzeel-Setup-*.exe) when a release has both;
// the chosen kind rides along in the status as updateKind.
// Downloads are verified against a SHA-256 checksum when the release
// notes carry one, then launched silently ('/S') so the app updates in
// place — no manual re-download of the EXE ever again.

const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const RELEASES_LATEST_URL = 'https://api.github.com/repos/badarbuilds/muzeel/releases/latest';
const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
const REQUEST_HEADERS = {
  'User-Agent': 'Muzeel-Updater',
  Accept: 'application/vnd.github+json',
};

const CHECK_FAILED_MSG = 'Could not check for updates. Check your internet connection and try again.';
const NO_INSTALLER_MSG = 'The latest release has no installer attached.';
const DOWNLOAD_FAILED_MSG = 'The update download was interrupted. Check your connection and try again.';
const CHECKSUM_FAILED_MSG = 'The downloaded update did not pass its safety check (checksum mismatch). It was deleted.';

// ---------------------------------------------------------------------------
// pure helpers

// Semver-ish numeric compare: tolerates a leading 'v' and missing parts
// ('1.0' == '1.0.0'). Returns 1 when a > b, -1 when a < b, 0 when equal.
function compareVersions(a, b) {
  const parts = (v) => String(v == null ? '' : v).replace(/^v/i, '').split('.');
  const pa = parts(a);
  const pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const na = parseInt(pa[i], 10) || 0;
    const nb = parseInt(pb[i], 10) || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

// Turns a GitHub "latest release" JSON payload into update info.
// Returns null when the release is NOT newer than currentVersion.
// When the release IS newer but has no installer asset, the release info
// is still returned with assetName / assetSize / downloadUrl = null —
// callers (check()) map that case to the "no installer attached" error,
// which is deliberately distinct from "you are up to date".
function parseLatestRelease(json, currentVersion) {
  if (!json || typeof json !== 'object') return null;
  const latestVersion = String(json.tag_name || '').replace(/^v/i, '');
  if (!latestVersion) return null;
  if (compareVersions(latestVersion, currentVersion) <= 0) return null;

  const assets = Array.isArray(json.assets) ? json.assets : [];
  // Prefer the tiny patch installer (replaces only app.asar); fall back
  // to the full installer, then to any other .exe asset.
  const patchAsset = assets.find((a) => a && /^Muzeel-Patch-.*\.exe$/i.test(a.name || '')) || null;
  const fullAsset = assets.find((a) => a && /^Muzeel-Setup-.*\.exe$/i.test(a.name || ''))
    || assets.find((a) => a && /\.exe$/i.test(a.name || ''))
    || null;
  const asset = patchAsset || fullAsset;
  const updateKind = patchAsset ? 'patch' : (fullAsset ? 'full' : null);

  const body = typeof json.body === 'string' ? json.body : '';
  // Checksums: a patch verifies against its PATCH_SHA256 line when one is
  // present, else the generic SHA256 line. The generic pattern must NOT
  // capture the PATCH_SHA256 label (its preceding '_' disqualifies it),
  // so a full installer never verifies against the patch's hash.
  let sha256 = null;
  if (updateKind === 'patch') {
    const patchSha = body.match(/PATCH_SHA256[:\s]+([a-f0-9]{64})/i);
    if (patchSha) sha256 = patchSha[1].toLowerCase();
  }
  if (!sha256) {
    const genericSha = body.match(/(?:^|[^A-Z0-9_])SHA256[:\s]+([a-f0-9]{64})/im);
    if (genericSha) sha256 = genericSha[1].toLowerCase();
  }

  return {
    latestVersion,
    releaseDate: json.published_at || null,
    notes: body,
    assetName: asset ? asset.name : null,
    assetSize: asset ? (Number(asset.size) || 0) : null,
    downloadUrl: asset ? (asset.browser_download_url || null) : null,
    sha256,
    updateKind,
  };
}

// ---------------------------------------------------------------------------
// http helpers

function fetchJson(url, redirectsLeft = 1) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: REQUEST_HEADERS }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) { reject(new Error('Too many redirects')); return; }
        resolve(fetchJson(res.headers.location, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        const err = new Error(`Update server replied ${res.statusCode}`);
        err.statusCode = res.statusCode;
        reject(err);
        return;
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
      res.on('error', reject);
    });
    req.setTimeout(15000, () => req.destroy(new Error('Update check timed out')));
    req.on('error', reject);
  });
}

// Streams url to destPath, following up to 5 redirects (GitHub asset URLs
// redirect to storage). 30s of inactivity aborts. onProgress receives a
// 0..100 percentage, or -1 when the total size is unknown.
function downloadToFile(url, destPath, total, onProgress, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Muzeel-Updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) { reject(new Error('Too many redirects')); return; }
        resolve(downloadToFile(res.headers.location, destPath, total, onProgress, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download server replied ${res.statusCode}`));
        return;
      }
      const out = fs.createWriteStream(destPath);
      let received = 0;
      res.on('data', (chunk) => {
        received += chunk.length;
        if (onProgress) {
          onProgress(total ? Math.min(100, Math.floor((received / total) * 100)) : -1);
        }
      });
      res.on('error', (err) => { out.destroy(); reject(err); });
      out.on('error', reject);
      out.on('finish', resolve);
      res.pipe(out);
    });
    req.setTimeout(30000, () => req.destroy(new Error('Download timed out')));
    req.on('error', reject);
  });
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// ---------------------------------------------------------------------------

class MuzeelUpdater {
  constructor({ version, updatesDir, store, send } = {}) {
    this.version = version || '0.0.0';
    this.updatesDir = updatesDir;
    this.store = store || null;
    this.send = typeof send === 'function' ? send : () => {};
    // Assigned by the main process: called after the installer launches
    // (it quits the app so the installer can replace the files).
    this.onInstallRequested = null;
    this._release = null; // parsed release incl. downloadUrl + sha256 (not sent to renderer)
    this._lastProgressSentAt = 0;
    this.status = {
      state: 'idle',
      currentVersion: this.version,
      latestVersion: null,
      releaseDate: null,
      notes: null,
      assetName: null,
      assetSize: null,
      updateKind: null,
      progress: 0,
      downloadedPath: null,
      error: null,
    };
  }

  getStatus() {
    return { ...this.status };
  }

  _set(patch) {
    Object.assign(this.status, patch);
    try { this.send(this.getStatus()); } catch { /* a broken sender never breaks updates */ }
  }

  // Never throws: every outcome lands in the status object.
  async check() {
    if (this.status.state === 'checking' || this.status.state === 'downloading') {
      return this.getStatus();
    }
    this._set({ state: 'checking', error: null });
    try {
      const json = await fetchJson(RELEASES_LATEST_URL, 1);
      if (this.store) {
        try { this.store.setMeta('updatesLastCheck', Date.now()); } catch { /* bookkeeping only */ }
      }
      const rel = parseLatestRelease(json, this.version);
      if (!rel) {
        this._release = null;
        this._set({
          state: 'uptodate',
          latestVersion: null, releaseDate: null, notes: null,
          assetName: null, assetSize: null, updateKind: null, progress: 0,
          downloadedPath: null, error: null,
        });
        return this.getStatus();
      }
      if (!rel.assetName || !rel.downloadUrl) {
        this._release = null;
        this._set({
          state: 'error',
          latestVersion: rel.latestVersion, releaseDate: rel.releaseDate, notes: rel.notes,
          assetName: null, assetSize: null, updateKind: null, progress: 0, downloadedPath: null,
          error: NO_INSTALLER_MSG,
        });
        return this.getStatus();
      }
      this._release = rel;
      this._set({
        state: 'available',
        latestVersion: rel.latestVersion, releaseDate: rel.releaseDate, notes: rel.notes,
        assetName: rel.assetName, assetSize: rel.assetSize, updateKind: rel.updateKind, progress: 0,
        downloadedPath: null, error: null,
      });
      return this.getStatus();
    } catch (err) {
      // GitHub replies 404 when the repo has no releases yet — that simply
      // means nothing has been published, i.e. the app is up to date.
      if (err && err.statusCode === 404) {
        if (this.store) {
          try { this.store.setMeta('updatesLastCheck', Date.now()); } catch { /* bookkeeping only */ }
        }
        this._release = null;
        this._set({
          state: 'uptodate',
          latestVersion: null, releaseDate: null, notes: null,
          assetName: null, assetSize: null, updateKind: null, progress: 0,
          downloadedPath: null, error: null,
        });
        return this.getStatus();
      }
      this._set({ state: 'error', error: CHECK_FAILED_MSG });
      return this.getStatus();
    }
  }

  async download() {
    if (this.status.state !== 'available' || !this._release) {
      return { ok: false, error: 'No update is ready to download.' };
    }
    const rel = this._release;
    const partPath = path.join(this.updatesDir, `${rel.assetName}.part`);
    const finalPath = path.join(this.updatesDir, rel.assetName);
    this._lastProgressSentAt = 0;
    this._set({ state: 'downloading', progress: rel.assetSize ? 0 : -1, error: null });
    try {
      fs.mkdirSync(this.updatesDir, { recursive: true });
      await downloadToFile(rel.downloadUrl, partPath, rel.assetSize || 0, (pct) => {
        const now = Date.now();
        if (now - this._lastProgressSentAt >= 250) {
          this._lastProgressSentAt = now;
          this._set({ progress: pct });
        }
      });
    } catch {
      try { fs.unlinkSync(partPath); } catch { /* already gone */ }
      this._set({ state: 'available', progress: 0, error: DOWNLOAD_FAILED_MSG });
      return { ok: false, error: DOWNLOAD_FAILED_MSG };
    }

    if (rel.sha256) {
      const actual = await hashFile(partPath).catch(() => null);
      if (!actual || actual.toLowerCase() !== rel.sha256.toLowerCase()) {
        try { fs.unlinkSync(partPath); } catch { /* already gone */ }
        this._set({ state: 'error', progress: 0, error: CHECKSUM_FAILED_MSG });
        return { ok: false, error: CHECKSUM_FAILED_MSG };
      }
    }

    try {
      fs.renameSync(partPath, finalPath);
    } catch {
      this._set({ state: 'available', progress: 0, error: DOWNLOAD_FAILED_MSG });
      return { ok: false, error: DOWNLOAD_FAILED_MSG };
    }
    this._set({ state: 'downloaded', progress: 100, downloadedPath: finalPath, error: null });
    return { ok: true };
  }

  install() {
    if (this.status.state !== 'downloaded'
      || !this.status.downloadedPath
      || !fs.existsSync(this.status.downloadedPath)) {
      return { ok: false, error: 'No downloaded update is ready to install.' };
    }
    try {
      // '/S' = NSIS silent install. Detached + unref: the installer must
      // outlive this app, which quits right after (onInstallRequested).
      const child = spawn(this.status.downloadedPath, ['/S'], { detached: true, stdio: 'ignore' });
      child.unref();
    } catch {
      return { ok: false, error: 'The update installer could not be started.' };
    }
    if (typeof this.onInstallRequested === 'function') {
      try { this.onInstallRequested(); } catch { /* the install already launched */ }
    }
    return { ok: true };
  }

  // Quiet background check on startup, at most once every 4 hours.
  startAutoCheck() {
    let last = 0;
    try { last = Number(this.store && this.store.getMeta('updatesLastCheck')) || 0; } catch { /* no store */ }
    if (Date.now() - last < AUTO_CHECK_INTERVAL_MS) return;
    const timer = setTimeout(() => { this.check().catch(() => {}); }, 10000);
    if (typeof timer.unref === 'function') timer.unref();
  }
}

module.exports = { MuzeelUpdater, compareVersions, parseLatestRelease };
