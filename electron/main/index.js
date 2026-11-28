'use strict';

// Muzeel main process.
// Owns: the window, the store (settings / accounts / per-account cookie
// vaults, connections and style-setup state / jobs / videos), one Muse
// worker per connected account, the parallel job scheduler (up to 3 videos
// at once, spread across accounts), and per-account parallel style setup.
// All user-facing strings are friendly: no paths, no logs, no error codes.

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { pathToFileURL } = require('url');
const {
  app, BrowserWindow, ipcMain, dialog, shell, protocol, net, safeStorage, session,
} = require('electron');

const { Store } = require('./store');
const { MuzeelUpdater } = require('./updater');
const { MuseWorker } = require('../worker/muse-worker');
const { parseCookies } = require('../worker/cookies');
const { STYLES, MAIN_STYLES, buildPrompt, VOICES } = require('../worker/templates');

// Custom scheme for app media (posters / previews / voice samples). Must be
// registered before app ready — file:// URLs for these files proved
// unreliable in the packaged Windows app, so media moves to this protocol.
protocol.registerSchemesAsPrivileged([{ scheme: 'muzeel-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// ---------------------------------------------------------------------------
let store = null;
let mainWindow = null;
let updater = null;
const workers = new Map(); // accountId -> { worker, baseUrl }
const canceledJobs = new Set();
const loginRunningFor = new Set();
const setupRunningFor = new Set();
const settingNowFor = new Map(); // accountId -> Set<slug>
const activeJobs = new Map(); // jobId -> accountId
const MAX_PARALLEL_JOBS = 3;

const ACTIVE_STATUSES = ['queued', 'sending', 'working', 'downloading'];

// Where the heavy media lives: resources/assets when packaged (kept outside
// app.asar so patch updates stay tiny), the renderer's bundled assets in dev.
const ASSETS_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'assets') : path.join(__dirname, '..', '..', 'renderer', 'assets');

function userDir() {
  return app.getPath('userData');
}

function videosDir() {
  const dir = path.join(userDir(), 'videos');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function profileDirFor(accountId) {
  const dir = path.join(userDir(), 'profiles', accountId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getAccount(accountId) {
  return store.getAccounts().find((a) => a.id === accountId) || null;
}

function getWorkerFor(account) {
  const { baseUrl } = store.getSettings();
  const existing = workers.get(account.id);
  if (existing && existing.baseUrl !== baseUrl) {
    workers.delete(account.id);
    existing.worker.close().catch(() => {});
  }
  if (!workers.has(account.id)) {
    workers.set(account.id, {
      baseUrl,
      worker: new MuseWorker({
        profileDir: profileDirFor(account.id),
        videosDir: videosDir(),
        baseUrl,
        port: account.port || 9556,
      }),
    });
  }
  return workers.get(account.id).worker;
}

// ---------------------------------------------------------------------------
// state helpers

function publicJob(job) {
  const { script, text, ...rest } = job;
  return {
    ...rest,
    script: job.mode === 'script' ? (script || text) : undefined,
    hasScript: Boolean(script || text),
  };
}

function publicVideo(video) {
  const { filePath, ...rest } = video;
  return {
    ...rest,
    url: `media://${video.id}`,
    missing: !filePath || !fs.existsSync(filePath) || !safeVideoPath(filePath),
  };
}

function accountsPayload() {
  return store.getAccounts().map((a) => {
    const conn = store.getConnectionFor(a.id);
    const setup = store.getSetupFor(a.id);
    return {
      id: a.id,
      label: a.label,
      connected: Boolean(conn.connected),
      reason: conn.reason || '',
      stylesReady: STYLES.filter((s) => setup[s.slug] === 'ready').length,
      stylesTotal: STYLES.length,
    };
  });
}

function styleAggregatedStatus(slug) {
  const accounts = store.getAccounts();
  let sawFailed = false;
  for (const a of accounts) {
    const conn = store.getConnectionFor(a.id);
    if (!conn.connected) continue;
    const setting = settingNowFor.get(a.id);
    if (setting && setting.has(slug)) return 'setting';
    const st = store.getSetupFor(a.id)[slug];
    if (st === 'ready') return 'ready';
    if (st === 'failed') sawFailed = true;
  }
  return sawFailed ? 'failed' : 'not_setup';
}

function stylesPayload() {
  return STYLES.map((s) => ({
    slug: s.slug,
    name: s.name,
    status: styleAggregatedStatus(s.slug),
    popular: MAIN_STYLES.includes(s.slug),
    image: `assets/styles/${s.slug}.jpg`,
    preview: `assets/previews/${s.slug}.mp4`,
  }));
}

function currentState() {
  const jobs = store.getJobs();
  const videos = store.getVideos();
  const accounts = accountsPayload();
  const styles = stylesPayload();
  return {
    connected: accounts.some((a) => a.connected),
    // Lets the renderer warn honestly if the media files are genuinely
    // missing from this install (rather than silently showing empty cards).
    assetsOk: fs.existsSync(path.join(ASSETS_ROOT, 'posters', 'sketch-explainer.jpg'))
      && fs.existsSync(path.join(ASSETS_ROOT, 'previews', 'sketch-explainer.mp4')),
    accounts,
    skills: styles,
    styles,
    voices: (VOICES || []).map((v) => ({ id: v.id, name: v.name, desc: v.desc })),
    settings: store.getSettings(),
    stats: {
      videos: videos.length,
      inProgress: jobs.filter((j) => ACTIVE_STATUSES.includes(j.status)).length,
      skills: styles.filter((s) => s.status === 'ready').length,
      stylesReady: styles.filter((s) => s.status === 'ready').length,
      stylesTotal: styles.length,
      accountsConnected: accounts.filter((a) => a.connected).length,
    },
  };
}

function sendStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('skillstudio:status', currentState());
  }
}

function sendSkills() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('skillstudio:skills', stylesPayload());
  }
}

function sendJobUpdate(job) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('skillstudio:jobUpdate', publicJob(job));
  }
}

function updateJob(id, patch) {
  const jobs = store.getJobs();
  const idx = jobs.findIndex((j) => j.id === id);
  if (idx === -1) return null;
  jobs[idx] = { ...jobs[idx], ...patch };
  store.saveJobs(jobs);
  sendJobUpdate(jobs[idx]);
  return jobs[idx];
}

// ---------------------------------------------------------------------------
// friendly errors — the renderer shows these verbatim

function friendlyError(err) {
  const code = err && err.code;
  switch (code) {
    case 'NEEDS_LOGIN':
      return { status: 'needs_login', error: 'A Muse account needs you to sign in again. Reconnect it and try again.' };
    case 'TIMEOUT':
      return { status: 'failed', error: 'Muse took too long to finish this video. You can try again — it is usually faster the second time.' };
    case 'NO_COMPOSER':
      return { status: 'failed', error: 'Muse could not be reached properly. Please try again in a moment.' };
    case 'NO_VIDEO':
      return { status: 'failed', error: 'Muse finished but no video file was attached. Please try again.' };
    case 'CHROME_NOT_FOUND':
      return { status: 'failed', error: 'Google Chrome could not be found on this computer. Muzeel needs Chrome to work with Muse.' };
    case 'CHROME_UNREACHABLE':
      return { status: 'failed', error: 'The browser could not be reached. Please try again in a moment.' };
    case 'EMPTY_INPUT':
      return { status: 'failed', error: 'There was nothing to send. Please add a title or a script and try again.' };
    case 'INPUT_TOO_LONG':
      return { status: 'failed', error: 'That text is too long. Please shorten it and try again.' };
    case 'UNKNOWN_STYLE':
      return { status: 'failed', error: 'That video style is not available. Please pick a different style.' };
    case 'SEND_UNCONFIRMED':
      return { status: 'failed', error: 'Muse did not confirm the request was sent. Please try again.' };
    case 'FILL_FAILED':
      return { status: 'failed', error: 'The message could not be typed into Muse. Please try again.' };
    case 'VAULT_UNAVAILABLE':
      return { status: 'failed', error: 'Secure storage is not available on this PC, so your sign-in cannot be saved safely.' };
    case 'PLAYWRIGHT_MISSING':
      return { status: 'failed', error: 'A required browser component is missing. Please reinstall Muzeel.' };
    case 'SETUP_CONTENT_MISSING':
      return { status: 'failed', error: 'A style guide is missing from this install. Please reinstall Muzeel.' };
    case 'CANCELED':
      return { status: 'canceled', error: '' };
    default:
      return { status: 'failed', error: 'Something went wrong while making this video. Please try again.' };
  }
}

// ---------------------------------------------------------------------------
// style setup — per account, all missing styles in parallel inside the
// worker (one tab each). Setup is preparation only: jobs carry their style
// instructions with them, so nothing ever blocks on setup.

function markSetting(accountId, slug, on) {
  if (!settingNowFor.has(accountId)) settingNowFor.set(accountId, new Set());
  const set = settingNowFor.get(accountId);
  if (on) set.add(slug); else set.delete(slug);
}

async function kickAccountSetup(accountId) {
  if (setupRunningFor.has(accountId)) return;
  const account = getAccount(accountId);
  if (!account) return;
  if (!store.getConnectionFor(accountId).connected) return;
  const setup = store.getSetupFor(accountId);
  const missing = STYLES.map((s) => s.slug).filter((slug) => setup[slug] !== 'ready');
  if (!missing.length) return;
  setupRunningFor.add(accountId);
  try {
    const w = getWorkerFor(account);
    const vault = store.getVaultFor(accountId);
    if (vault) await w.applyCookies(vault).catch(() => {});
    await w.setupSkills({
      slugs: missing,
      onProgress: ({ slug, status }) => {
        if (!getAccount(accountId)) return; // account removed mid-setup — abort silently
        if (status === 'setting') {
          markSetting(accountId, slug, true);
        } else {
          markSetting(accountId, slug, false);
          const map = store.getSetupFor(accountId);
          map[slug] = status === 'ready' ? 'ready' : 'failed';
          store.setSetupFor(accountId, map);
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('skillstudio:skillsProgress', { accountId, slug, status });
        }
        sendSkills();
        sendStatus();
      },
    });
  } catch (err) {
    for (const slug of missing) markSetting(accountId, slug, false);
    if (!getAccount(accountId)) return; // removed mid-setup — leave everything untouched
    if (err && err.code === 'NEEDS_LOGIN') {
      store.setConnectionFor(accountId, { connected: false, reason: 'This account needs you to sign in again.' });
    } else if (err && err.code) {
      // A real per-style failure — mark the missing styles failed.
      const map = store.getSetupFor(accountId);
      for (const slug of missing) {
        if (map[slug] !== 'ready') map[slug] = 'failed';
      }
      store.setSetupFor(accountId, map);
    }
    // Infrastructure errors (CHROME_NOT_FOUND / CHROME_UNREACHABLE /
    // PLAYWRIGHT_MISSING / no code) leave setup statuses untouched.
  } finally {
    setupRunningFor.delete(accountId);
    sendSkills();
    sendStatus();
  }
}

// ---------------------------------------------------------------------------
// connection flows (per account)

async function applyVaultAndCheck(accountId) {
  const account = getAccount(accountId);
  if (!account) return { connected: false, reason: 'Account not found' };
  const w = getWorkerFor(account);
  const vault = store.getVaultFor(accountId);
  if (vault) await w.applyCookies(vault).catch(() => {});
  const res = await w.checkSession();
  store.setConnectionFor(accountId, { connected: res.connected, reason: res.reason });
  sendStatus();
  if (res.connected) kickAccountSetup(accountId).catch(() => {});
  return res;
}

async function runLoginFlow(accountId) {
  if (loginRunningFor.has(accountId)) return;
  const account = getAccount(accountId);
  if (!account) return;
  loginRunningFor.add(accountId);
  let lastConnected = false;
  try {
    const w = getWorkerFor(account);
    const vault = store.getVaultFor(accountId);
    if (vault) {
      await w.applyCookies(vault).catch(() => {});
      const quick = await w.checkSession().catch(() => ({ connected: false }));
      if (quick.connected) {
        if (!getAccount(accountId)) return;
        lastConnected = true;
        store.setConnectionFor(accountId, { connected: true, reason: quick.reason || 'Connected to Muse' });
        sendStatus();
        kickAccountSetup(accountId).catch(() => {});
        return;
      }
    }
    const res = await w.waitForLogin({
      timeoutMs: 10 * 60 * 1000,
      onTick: (tick) => {
        if (tick && tick.connected) {
          if (!getAccount(accountId)) return;
          lastConnected = true;
          store.setConnectionFor(accountId, { connected: true, reason: tick.reason || 'Connected to Muse' });
          sendStatus();
        }
      },
    });
    if (!getAccount(accountId)) return;
    lastConnected = Boolean(res.connected);
    store.setConnectionFor(accountId, {
      connected: Boolean(res.connected),
      reason: res.connected ? (res.reason || 'Connected to Muse') : 'Sign-in was not completed. You can try again any time.',
    });
    sendStatus();
    if (res.connected) kickAccountSetup(accountId).catch(() => {});
  } catch {
    if (getAccount(accountId)) {
      store.setConnectionFor(accountId, { connected: false, reason: 'The browser could not be opened. Please try again.' });
      sendStatus();
    }
  } finally {
    loginRunningFor.delete(accountId);
    if (mainWindow && !mainWindow.isDestroyed()) {
      const conn = getAccount(accountId) ? store.getConnectionFor(accountId) : null;
      mainWindow.webContents.send('skillstudio:loginFinished', {
        accountId,
        connected: conn ? Boolean(conn.connected) : lastConnected,
      });
    }
  }
}

function createAccountRecord() {
  const accounts = store.getAccounts();
  const id = `acc_${crypto.randomUUID().replace(/-/g, '')}`;
  const usedPorts = new Set(accounts.map((a) => a.port).filter(Boolean));
  let port;
  do {
    port = 20000 + Math.floor(Math.random() * 20001); // 20000..40000
  } while (usedPorts.has(port));
  const seq = (Number(store.getMeta('accountSeq')) || 0) + 1;
  store.setMeta('accountSeq', seq);
  const account = {
    id,
    label: `Account ${seq}`,
    port,
    createdAt: Date.now(),
  };
  accounts.push(account);
  store.saveAccounts(accounts);
  return account;
}

// ---------------------------------------------------------------------------
// parallel job scheduler — up to MAX_PARALLEL_JOBS at once, each assigned to
// the connected account with the fewest active jobs.

function pickAccountForJob() {
  const connected = store.getAccounts()
    .filter((a) => store.getConnectionFor(a.id).connected);
  if (!connected.length) return null;
  let best = null;
  let bestLoad = Infinity;
  for (const a of connected) {
    const load = [...activeJobs.values()].filter((id) => id === a.id).length;
    if (load < bestLoad) { best = a; bestLoad = load; }
  }
  return best;
}

function processQueue() {
  const maxParallel = store.getSettings().oneAtATime ? 1 : MAX_PARALLEL_JOBS;
  while (activeJobs.size < maxParallel) {
    const next = store.getJobs().find((j) => j.status === 'queued');
    if (!next) return;
    const account = pickAccountForJob();
    if (!account) return; // nothing connected — jobs wait, UI explains
    activeJobs.set(next.id, account.id);
    runOneJob(next.id, account).catch(() => {}).finally(() => {
      activeJobs.delete(next.id);
      processQueue();
    });
  }
}

async function runOneJob(jobId, account) {
  const job = store.getJobs().find((j) => j.id === jobId);
  if (!job) return;

  let isAuto = Boolean(job.auto);
  let styles = [];
  try {
    updateJob(jobId, {
      status: 'sending',
      progress: 2,
      stageLabel: 'Sending to Muse',
      accountId: account.id,
      accountLabel: account.label,
    });

    const w = getWorkerFor(account);
    const vault = store.getVaultFor(account.id);
    if (vault) await w.applyCookies(vault).catch(() => {});

    isAuto = Boolean(job.auto);
    styles = isAuto
      ? []
      : (job.styles && job.styles.length ? job.styles : [job.styleSlug || job.theme || 'sketch-explainer'])
        .filter((slug) => STYLES.some((s) => s.slug === slug));
    const prompt = buildPrompt({
      styles: isAuto ? [] : (styles.length ? styles : ['sketch-explainer']),
      auto: isAuto,
      mode: job.mode === 'script' ? 'script' : 'title',
      title: job.title,
      idea: job.idea || '',
      script: job.script || '',
      voice: job.voice,
      format: job.format || '9:16',
      durationLabel: job.durationLabel || '30 seconds',
    });

    const result = await w.runJob(job, prompt, {
      isCanceled: () => canceledJobs.has(jobId),
      onProgress: ({ status, progress, stageLabel }) => {
        if (canceledJobs.has(jobId)) return;
        updateJob(jobId, { status, progress, stageLabel });
      },
    });

    const stat = fs.statSync(result.filePath);
    const videoId = `vid_${crypto.randomUUID()}`;
    const videos = store.getVideos();
    videos.unshift({
      id: videoId,
      jobId,
      title: job.title,
      theme: isAuto ? 'auto' : styles[0],
      style: isAuto ? 'auto' : styles[0],
      styles,
      auto: isAuto,
      skill: isAuto
        ? 'Auto — Muse chooses'
        : styles.map((slug) => (STYLES.find((s) => s.slug === slug) || {}).name || slug).join(' + '),
      format: job.format || '9:16',
      durationLabel: job.durationLabel || '30 seconds',
      accountLabel: account.label,
      sizeBytes: stat.size,
      createdAt: Date.now(),
      filePath: result.filePath,
    });
    store.saveVideos(videos);

    updateJob(jobId, {
      status: 'done', progress: 100, stageLabel: 'Completed', videoId, finishedAt: Date.now(), error: '',
    });
  } catch (err) {
    const friendly = friendlyError(err);
    if (friendly.status === 'needs_login') {
      store.setConnectionFor(account.id, { connected: false, reason: 'This account needs you to sign in again.' });
    }
    updateJob(jobId, {
      status: friendly.status,
      stageLabel: friendly.status === 'needs_login' ? 'Needs sign-in again' : friendly.status === 'canceled' ? 'Canceled' : 'Could not finish',
      error: friendly.error,
      finishedAt: Date.now(),
    });
  } finally {
    canceledJobs.delete(jobId);
    sendStatus();
  }
}

// ---------------------------------------------------------------------------
// video file safety — only files inside the videos dir with a video
// extension may be opened, copied or deleted.

function safeVideoPath(p) {
  if (!p || typeof p !== 'string') return false;
  const resolved = path.resolve(p);
  const root = path.resolve(videosDir());
  if (!resolved.startsWith(root + path.sep)) return false;
  return /\.(mp4|webm|mov)$/i.test(resolved);
}

// ---------------------------------------------------------------------------
// auto-updates — one lazily-created updater for the whole app. It checks
// GitHub Releases, downloads the new installer (checksum-verified when the
// release notes carry one) and launches it silently; onInstallRequested
// quits the app ~600ms later so the installer can replace the files.

function getUpdater() {
  if (updater) return updater;
  const updatesDir = path.join(userDir(), 'updates');
  fs.mkdirSync(updatesDir, { recursive: true });
  updater = new MuzeelUpdater({
    version: app.getVersion(),
    updatesDir,
    store,
    send: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('skillstudio:updatesStatus', status);
      }
    },
  });
  updater.onInstallRequested = () => setTimeout(() => app.quit(), 600);
  return updater;
}

// ---------------------------------------------------------------------------
// IPC

function registerIpc() {
  // Sender guard: only the app's own window may use these handlers.
  function handle(channel, fn) {
    ipcMain.handle(channel, (event, ...args) => {
      if (mainWindow && !mainWindow.isDestroyed() && event.sender !== mainWindow.webContents) {
        return { ok: false, error: 'Unauthorized' };
      }
      return fn(event, ...args);
    });
  }

  handle('skillstudio:getState', () => currentState());

  // -- updates ---------------------------------------------------------------
  handle('skillstudio:updatesCheck', () => getUpdater().check());
  handle('skillstudio:updatesDownload', () => getUpdater().download());
  handle('skillstudio:updatesInstall', () => getUpdater().install());

  // Heavy media (posters / previews / voice samples) ships OUTSIDE app.asar
  // in resources/assets (extraResources) so patch updates stay tiny. The
  // renderer builds media URLs from this base, served over the muzeel-asset
  // protocol — file:// URLs proved unreliable in the packaged Windows app.
  // '' in dev/unpackaged runs (the renderer then falls back to its bundled
  // relative paths).
  handle('skillstudio:assetsBase', () => (app.isPackaged
    ? 'muzeel-asset://a'
    : ''));

  handle('skillstudio:getSettings', () => store.getSettings());
  handle('skillstudio:saveSettings', (_e, partial) => {
    const next = store.saveSettings(partial || {});
    sendStatus();
    return next;
  });

  // -- accounts -------------------------------------------------------------
  handle('skillstudio:accountsList', () => accountsPayload());

  handle('skillstudio:accountsConnectLogin', () => {
    const account = createAccountRecord();
    sendStatus();
    runLoginFlow(account.id).catch(() => {});
    return { started: true, accountId: account.id };
  });

  handle('skillstudio:accountsConnectCookies', async (_e, text) => {
    let cookies;
    try {
      cookies = parseCookies(String(text || ''));
    } catch {
      return { ok: false, count: 0, error: 'No cookies were found in the pasted text. Copy the cookies again and try once more.' };
    }
    const account = createAccountRecord();
    try {
      store.setVaultFor(account.id, cookies);
    } catch (err) {
      if (err && err.code === 'VAULT_UNAVAILABLE') {
        store.saveAccounts(store.getAccounts().filter((a) => a.id !== account.id));
        sendStatus();
        return { ok: false, count: 0, error: 'Secure storage is not available on this PC, so cookies cannot be saved safely. Use Connect with Login instead.' };
      }
      throw err;
    }
    try {
      const res = await applyVaultAndCheck(account.id);
      return {
        ok: true,
        count: cookies.length,
        accountId: account.id,
        connected: res.connected,
        error: res.connected ? '' : 'Cookies were saved, but the account does not look signed in. Try Connect with Login for this account instead.',
      };
    } catch {
      return { ok: true, count: cookies.length, accountId: account.id, connected: false, error: 'Cookies were saved. Press Check on the account in a moment.' };
    }
  });

  handle('skillstudio:accountsCheck', async (_e, accountId) => {
    if (!getAccount(accountId)) {
      return { connected: false, reason: 'Account not found' };
    }
    try {
      const res = await applyVaultAndCheck(accountId);
      return { connected: res.connected, reason: res.reason };
    } catch {
      store.setConnectionFor(accountId, { connected: false, reason: 'Muse could not be reached. Please try again.' });
      sendStatus();
      return { connected: false, reason: 'Muse could not be reached. Please try again.' };
    }
  });

  handle('skillstudio:accountsRemove', async (_e, accountId) => {
    // Cancel this account's active jobs so nothing keeps running for it.
    for (const job of store.getJobs()) {
      if (job.accountId === accountId && ACTIVE_STATUSES.includes(job.status)) {
        canceledJobs.add(job.id);
        updateJob(job.id, { status: 'canceled', stageLabel: 'Canceled', finishedAt: Date.now() });
      }
    }
    loginRunningFor.delete(accountId);
    setupRunningFor.delete(accountId);
    settingNowFor.delete(accountId);
    const entry = workers.get(accountId);
    if (entry) {
      workers.delete(accountId);
      await entry.worker.close().catch(() => {});
    }
    try {
      fs.rmSync(profileDirFor(accountId), { recursive: true, force: true });
    } catch { /* profile dir already gone */ }
    store.clearVaultFor(accountId);
    store.clearSetupFor(accountId);
    store.clearConnectionFor(accountId);
    store.saveAccounts(store.getAccounts().filter((a) => a.id !== accountId));
    sendStatus();
    sendSkills();
    processQueue();
    return { ok: true };
  });

  // Legacy single-account connect entry points (kept for compatibility):
  // they now add an account, exactly like the accounts:* calls above.
  handle('skillstudio:connectLogin', () => {
    const account = createAccountRecord();
    sendStatus();
    runLoginFlow(account.id).catch(() => {});
    return { started: true, accountId: account.id };
  });

  handle('skillstudio:checkConnection', async () => {
    const first = store.getAccounts()[0];
    if (!first) return { connected: false, reason: 'No account connected yet' };
    try {
      const res = await applyVaultAndCheck(first.id);
      return { connected: res.connected, reason: res.reason };
    } catch {
      return { connected: false, reason: 'Muse could not be reached. Please try again.' };
    }
  });

  handle('skillstudio:addCookies', async (_e, text) => {
    let cookies;
    try {
      cookies = parseCookies(String(text || ''));
    } catch {
      return { ok: false, count: 0, error: 'No cookies were found in the pasted text. Copy the cookies again and try once more.' };
    }
    const account = createAccountRecord();
    try {
      store.setVaultFor(account.id, cookies);
    } catch (err) {
      if (err && err.code === 'VAULT_UNAVAILABLE') {
        store.saveAccounts(store.getAccounts().filter((a) => a.id !== account.id));
        sendStatus();
        return { ok: false, count: 0, error: 'Secure storage is not available on this PC, so cookies cannot be saved safely. Use Connect with Login instead.' };
      }
      throw err;
    }
    try {
      const res = await applyVaultAndCheck(account.id);
      return {
        ok: true, count: cookies.length, accountId: account.id,
        error: res.connected ? '' : 'Cookies were saved. If the account does not show as connected, try Connect with Login.',
      };
    } catch {
      return { ok: true, count: cookies.length, accountId: account.id, error: 'Cookies were saved. Press Check Connection in a moment.' };
    }
  });

  handle('skillstudio:disconnect', async () => {
    for (const job of store.getJobs()) {
      if (ACTIVE_STATUSES.includes(job.status)) {
        canceledJobs.add(job.id);
        updateJob(job.id, { status: 'canceled', stageLabel: 'Canceled', finishedAt: Date.now() });
      }
    }
    for (const a of store.getAccounts()) {
      const entry = workers.get(a.id);
      if (entry) {
        workers.delete(a.id);
        await entry.worker.close().catch(() => {});
      }
      loginRunningFor.delete(a.id);
      setupRunningFor.delete(a.id);
      settingNowFor.delete(a.id);
      try {
        fs.rmSync(profileDirFor(a.id), { recursive: true, force: true });
      } catch { /* profile dir already gone */ }
      store.clearVaultFor(a.id);
      store.clearSetupFor(a.id);
      store.clearConnectionFor(a.id);
    }
    workers.clear();
    store.saveAccounts([]);
    sendStatus();
    sendSkills();
    return { ok: true };
  });

  // -- styles / setup ---------------------------------------------------------
  handle('skillstudio:skillsList', () => stylesPayload());

  handle('skillstudio:skillsSetup', async (_e, arg) => {
    // arg: undefined | { accountId?, slug? }. A bare string is accepted only
    // when it is unambiguous: a real style slug, or an existing account id.
    let opts;
    if (typeof arg === 'string') {
      if (STYLES.some((s) => s.slug === arg)) opts = { slug: arg };
      else if (getAccount(arg)) opts = { accountId: arg };
      else return { ok: false, error: 'Unknown style or account.' };
    } else if (arg && typeof arg === 'object') {
      opts = arg;
    } else {
      opts = {};
    }
    if (opts.slug && !STYLES.some((s) => s.slug === opts.slug)) {
      return { ok: false, error: 'Unknown style.' };
    }
    const targets = opts.accountId
      ? store.getAccounts().filter((a) => a.id === opts.accountId)
      : store.getAccounts().filter((a) => store.getConnectionFor(a.id).connected);
    if (!targets.length) return { ok: false, error: 'Connect a Muse account first.' };
    for (const a of targets) {
      if (opts.slug) {
        const map = store.getSetupFor(a.id);
        if (map[opts.slug] === 'failed') { delete map[opts.slug]; store.setSetupFor(a.id, map); }
      } else {
        const map = store.getSetupFor(a.id);
        let changed = false;
        for (const slug of Object.keys(map)) {
          if (map[slug] === 'failed') { delete map[slug]; changed = true; }
        }
        if (changed) store.setSetupFor(a.id, map);
      }
      kickAccountSetup(a.id).catch(() => {});
    }
    return { ok: true, started: targets.map((a) => a.id) };
  });

  // -- jobs -------------------------------------------------------------------
  handle('skillstudio:createJob', (_e, input) => {
    input = input || {};
    const connected = store.getAccounts().some((a) => store.getConnectionFor(a.id).connected);
    if (!connected) {
      return { ok: false, error: 'Connect a Muse account first — then your video can start.' };
    }
    // v0.4 shape: { styles: [slug...] (any number), auto, mode, title, idea,
    // script, voice }. Legacy shapes ({ styleSlug } / { theme, inputType,
    // text }) still work.
    const auto = Boolean(input.auto);
    let slugs = Array.isArray(input.styles) && input.styles.length
      ? input.styles
      : [input.styleSlug || input.theme || 'sketch-explainer'];
    slugs = [...new Set(slugs.filter((s) => STYLES.some((x) => x.slug === s)))];
    if (!auto && !slugs.length) slugs = ['sketch-explainer'];
    if (auto) slugs = [];
    const mode = (input.mode || input.inputType) === 'script' ? 'script' : 'title';
    const script = String(input.script || (mode === 'script' ? input.text || '' : '') || '').trim();
    const idea = String(input.idea || '').trim();
    const titleInput = String(input.title || (mode === 'title' ? input.text || '' : '') || '').trim();
    if (mode === 'script' && !script) {
      return { ok: false, error: 'Paste your script first — script mode needs the full script text.' };
    }
    if (mode === 'title' && !titleInput) {
      return { ok: false, error: 'Give your video a title first.' };
    }
    if (titleInput.length > 500) return { ok: false, error: 'That title is too long — please keep it under 500 characters.' };
    if (idea.length > 4000) return { ok: false, error: 'That idea is too long — please keep it under 4,000 characters.' };
    if (script.length > 30000) return { ok: false, error: 'That script is too long — please keep it under 30,000 characters.' };
    const durationSec = Math.min(1800, Math.max(15, Math.round(Number(input.durationSec) || 30)));
    const durationLabel = durationSec % 60 === 0
      ? (durationSec / 60 === 1 ? '1 minute' : `${durationSec / 60} minutes`)
      : `${durationSec} seconds`;
    const voice = (VOICES || []).some((v) => v.name === input.voice)
      ? input.voice
      : ((VOICES && VOICES[0] && VOICES[0].name) || 'Helio — Gentle Male');
    const title = mode === 'script'
      ? (titleInput || script.split('\n')[0].slice(0, 60) || 'Script video')
      : (titleInput || 'Untitled video');
    const styleNames = auto ? ['Auto — Muse chooses'] : slugs.map((s) => STYLES.find((x) => x.slug === s).name);
    const job = {
      id: `job_${crypto.randomUUID()}`,
      title,
      theme: auto ? 'auto' : slugs[0],
      styleSlug: auto ? 'auto' : slugs[0],
      styles: slugs,
      auto,
      styleNames,
      skill: styleNames.join(' + '),
      mode,
      inputType: mode,
      idea,
      script,
      text: mode === 'script' ? script : title,
      format: ['9:16', '16:9', '1:1'].includes(input.format) ? input.format : '9:16',
      durationSec,
      durationLabel,
      length: ['30s', '60s', '90s'].includes(input.length) ? input.length : '30s',
      voice,
      status: 'queued',
      progress: 0,
      stageLabel: 'Waiting in queue',
      createdAt: Date.now(),
      error: '',
    };
    const jobs = store.getJobs();
    jobs.unshift(job);
    store.saveJobs(jobs);
    sendJobUpdate(job);
    sendStatus();
    processQueue();
    return publicJob(job);
  });

  handle('skillstudio:listJobs', () => store.getJobs().map(publicJob));

  handle('skillstudio:cancelJob', (_e, id) => {
    const job = store.getJobs().find((j) => j.id === id);
    if (!job) return { ok: false };
    if (job.status === 'queued') {
      updateJob(id, { status: 'canceled', stageLabel: 'Canceled', finishedAt: Date.now() });
    } else if (ACTIVE_STATUSES.includes(job.status)) {
      canceledJobs.add(id);
    }
    sendStatus();
    return { ok: true };
  });

  handle('skillstudio:jobsRetry', (_e, id) => {
    const old = store.getJobs().find((j) => j.id === id);
    if (!old || ACTIVE_STATUSES.includes(old.status)) return { ok: false };
    const connected = store.getAccounts().some((a) => store.getConnectionFor(a.id).connected);
    if (!connected) return { ok: false, error: 'Connect a Muse account first — then your video can start.' };
    const job = {
      id: `job_${crypto.randomUUID()}`,
      title: old.title,
      theme: old.theme,
      styleSlug: old.styleSlug,
      styles: old.styles || (old.styleSlug ? [old.styleSlug] : []),
      auto: Boolean(old.auto),
      styleNames: old.styleNames || [],
      skill: old.skill || '',
      mode: old.mode || 'title',
      inputType: old.inputType || old.mode || 'title',
      idea: old.idea || '',
      script: old.script || '',
      text: old.text || old.title,
      format: old.format || '9:16',
      durationSec: old.durationSec || 30,
      durationLabel: old.durationLabel || '30 seconds',
      length: old.length || '30s',
      voice: old.voice || 'Helio — Gentle Male',
      status: 'queued',
      progress: 0,
      stageLabel: 'Waiting in queue',
      createdAt: Date.now(),
      error: '',
    };
    const jobs = store.getJobs();
    jobs.unshift(job);
    store.saveJobs(jobs);
    sendJobUpdate(job);
    sendStatus();
    processQueue();
    return publicJob(job);
  });

  handle('skillstudio:jobsRemove', (_e, id) => {
    const job = store.getJobs().find((j) => j.id === id);
    if (!job || ACTIVE_STATUSES.includes(job.status)) return { ok: false };
    store.saveJobs(store.getJobs().filter((j) => j.id !== id));
    sendStatus();
    return { ok: true };
  });

  // -- videos -------------------------------------------------------------------
  handle('skillstudio:listVideos', () => store.getVideos().map(publicVideo));

  handle('skillstudio:deleteVideo', (_e, id) => {
    const videos = store.getVideos();
    const video = videos.find((v) => v.id === id);
    if (!video) return { ok: false };
    if (safeVideoPath(video.filePath)) {
      try { fs.unlinkSync(video.filePath); } catch { /* already gone */ }
    }
    store.saveVideos(videos.filter((v) => v.id !== id));
    sendStatus();
    return { ok: true };
  });

  handle('skillstudio:downloadVideo', async (_e, id) => {
    const video = store.getVideos().find((v) => v.id === id);
    if (!video || !safeVideoPath(video.filePath) || !fs.existsSync(video.filePath)) return { ok: false };
    const stem = (video.title.replace(/[<>:"/\\|?*]+/g, '').trim() || 'video').slice(0, 80);
    const safeName = `${stem}.mp4`;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save video',
      defaultPath: safeName,
      filters: [{ name: 'Video', extensions: ['mp4'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      fs.copyFileSync(video.filePath, result.filePath);
    } catch {
      return { ok: false, error: 'The video could not be saved there. Please pick a different folder and try again.' };
    }
    return { ok: true };
  });

  handle('skillstudio:openVideoFolder', (_e, id) => {
    const video = store.getVideos().find((v) => v.id === id);
    if (!video || !safeVideoPath(video.filePath) || !fs.existsSync(video.filePath)) return { ok: false };
    shell.showItemInFolder(video.filePath);
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------
// migration — fold a v0.2 single-account install into "Account 1"

function migrateLegacyAccount() {
  if (store.getAccounts().length) return;
  const legacyVault = store.takeLegacyVault();
  const legacyConn = store.getLegacyConnection();
  const legacySetup = store.getLegacySetup();
  if (!legacyVault && !legacyConn && !legacySetup) return;
  const account = {
    id: `acc_${crypto.randomUUID().replace(/-/g, '')}`,
    label: 'Account 1',
    port: 9556,
    createdAt: Date.now(),
  };
  store.saveAccounts([account]);
  if (legacyVault) store.setVaultFor(account.id, legacyVault);
  if (legacyConn) store.setConnectionFor(account.id, legacyConn);
  if (legacySetup) store.setSetupFor(account.id, legacySetup);
}

// ---------------------------------------------------------------------------
// window + startup

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#F5F5F4',
    autoHideMenuBar: true,
    title: 'Muzeel',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  mainWindow.loadFile(path.join(__dirname, '..', '..', 'renderer', 'index.html'));
}

// 6 single-instance lock
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  const encrypt = (s) => {
    if (!safeStorage.isEncryptionAvailable()) {
      const err = new Error('Secure storage is not available on this PC');
      err.code = 'VAULT_UNAVAILABLE';
      throw err;
    }
    return safeStorage.encryptString(s).toString('base64');
  };
  const decrypt = (s) => (safeStorage.isEncryptionAvailable()
    ? safeStorage.decryptString(Buffer.from(s, 'base64'))
    : Buffer.from(s, 'base64').toString('utf8'));
  store = new Store(userDir(), { encrypt, decrypt });
  videosDir();
  migrateLegacyAccount();

  // A new app version can ship new renderer/media files; drop the HTTP cache
  // once per version so a patched install never serves stale assets.
  try {
    const v = app.getVersion();
    if (store.getMeta('lastRunVersion') !== v) {
      const ses = session.defaultSession;
      if (ses) { await ses.clearCache(); }
      store.setMeta('lastRunVersion', v);
    }
  } catch (e) { /* cache hygiene only */ }

  // Jobs that were mid-flight when the app last closed cannot be resumed —
  // say so honestly instead of leaving them spinning forever.
  const jobs = store.getJobs();
  let changed = false;
  for (const job of jobs) {
    if (['sending', 'working', 'downloading'].includes(job.status)) {
      job.status = 'failed';
      job.stageLabel = 'Could not finish';
      job.error = 'The app was closed before this video finished. You can create it again.';
      job.finishedAt = Date.now();
      changed = true;
    }
  }
  if (changed) store.saveJobs(jobs);

  // muzeel-asset://a/<relpath> — serves posters / previews / voice samples
  // from ASSETS_ROOT. net.fetch on the file URL handles Range requests, so
  // preview <video> seeking keeps working.
  protocol.handle('muzeel-asset', (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const filePath = path.join(ASSETS_ROOT, rel);
      if (!filePath.startsWith(ASSETS_ROOT)) return new Response('Forbidden', { status: 403 });
      if (!fs.existsSync(filePath)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(filePath).toString());
    } catch (e) { return new Response('Not found', { status: 404 }); }
  });

  // media://<video-id> — serves finished videos to the in-app player only.
  protocol.handle('media', (request) => {
    const id = new URL(request.url).hostname;
    const video = store.getVideos().find((v) => v.id === id);
    if (!video || !safeVideoPath(video.filePath) || !fs.existsSync(video.filePath)) {
      return new Response('Not found', { status: 404 });
    }
    return net.fetch(pathToFileURL(video.filePath).toString());
  });

  registerIpc();
  createWindow();
  // Quiet update check on startup (the updater itself rate-limits this to
  // at most once every 4 hours via the store's updatesLastCheck meta).
  getUpdater().startAutoCheck();
  // Accounts that said "connected" last time: re-validate the session for
  // real before trusting it (applyVaultAndCheck kicks style setup when the
  // account is genuinely connected).
  for (const a of store.getAccounts()) {
    if (store.getConnectionFor(a.id).connected) {
      await applyVaultAndCheck(a.id).catch(() => {});
    }
  }
  processQueue();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  for (const { worker } of workers.values()) worker.close().catch(() => {});
});
