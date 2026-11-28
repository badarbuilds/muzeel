'use strict';

/* Muzeel renderer v0.7 — talks to the app only through
   window.skillstudio (see CONTRACT-V5.md). When that bridge is absent
   (plain-browser preview), an internal mock bridge is used instead; it
   simulates the full flow: accounts are added one by one, all 15
   styles set up in parallel waves per account, several jobs run at the
   same time (spread across accounts), and mixture jobs complete with a
   style preview file as the finished video. */

/* ---------------- helpers ---------------- */
const $ = (id) => document.getElementById(id);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function toDate(v) {
  if (v == null || v === '') return null;
  let d;
  if (typeof v === 'number') d = new Date(v < 1e11 ? v * 1000 : v);
  else d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
function fmtWhen(v) {
  const d = toDate(v);
  if (!d) return '';
  const now = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((start(now) - start(d)) / 86400000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}
function fmtSize(bytes) {
  const n = Number(bytes);
  if (!isFinite(n) || n <= 0) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}
function clampPct(p) {
  const n = Number(p);
  return isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
}

/* ---------------- styles (CONTRACT-V3 fixed list) ---------------- */
const STYLE_DEFS = [
  ['sketch-explainer', 'Sketch Explainer'],
  ['sticky-notes', 'Sticky Notes'],
  ['kinetic-typography', 'Kinetic Typography'],
  ['countdown-top10', 'Countdown Top 10'],
  ['motion-graphics', 'Motion Graphics'],
  ['data-chart', 'Data Chart Story'],
  ['timeline-history', 'Timeline History'],
  ['map-animation', 'Map Animation'],
  ['ai-image-story', 'AI Image Story'],
  ['editorial-collage', 'Editorial Collage'],
  ['comic-story', 'Comic Story'],
  ['stock-image', 'Stock Image'],
  ['stock-footage', 'Stock Footage'],
  ['youtube-clip', 'YouTube Clip'],
  ['saas-promo', 'Product Promo']
];
const MAIN_STYLES = ['sketch-explainer', 'sticky-notes', 'kinetic-typography'];
const TOTAL_STYLES = STYLE_DEFS.length;
function normStatus(s) { return s === 'pending' ? 'not_setup' : (s || 'not_setup'); }
function styleDefName(slug) { const d = STYLE_DEFS.find(([x]) => x === slug); return d ? d[1] : slug; }
/* Asset files (posters, preview clips, style images, voice samples) sit NEXT
   TO the packaged app, not inside its bundle — the main process reports their
   base URL via getAssetsBase() (a 'file:///.../resources/assets' URL with no
   trailing slash). In dev / browser-preview the base is '' and the plain
   relative 'assets/...' paths apply. rel passed to assetUrl has NO 'assets/'
   prefix, e.g. assetUrl('posters/sketch-explainer.jpg'). */
let ASSETS_BASE = '';
function assetUrl(rel) { return ASSETS_BASE ? ASSETS_BASE + '/' + rel : 'assets/' + rel; }
function posterOf(slug) { return assetUrl('posters/' + slug + '.jpg'); }
const AUTO_LABEL = 'Auto — Muse chooses';

/* ---------------- voices (CONTRACT-V4 voice library) ---------------- */
const VOICES = [
  { id: 'helio', name: 'Helio — Gentle Male', desc: 'Gentle' },
  { id: 'aria', name: 'Aria — Warm Female', desc: 'Warm' },
  { id: 'melody', name: 'Melody — Dynamic Sparkler', desc: 'Dynamic' },
  { id: 'magnus', name: 'Magnus — Deep British Male', desc: 'Deep British' },
  { id: 'isabella', name: 'Isabella — Soothing British Female', desc: 'Soothing British' },
  { id: 'casper', name: 'Casper — Storyteller Male', desc: 'Storyteller' },
  { id: 'atlas', name: 'Atlas — Enthusiastic British Male', desc: 'Enthusiastic British' },
  { id: 'marisol', name: 'Marisol — Bright Female', desc: 'Bright' },
  { id: 'miles', name: 'Miles — Smooth Male', desc: 'Smooth' },
  { id: 'lumi', name: 'Lumi — Bubbly Female', desc: 'Bubbly' },
  { id: 'ronan', name: 'Ronan — Casual Male', desc: 'Casual' },
  { id: 'paloma', name: 'Paloma — Light British Female', desc: 'Light British' }
];
const DEFAULT_VOICE_ID = 'helio';
let appVoices = null; // replaced by getState().voices when the app provides it
function voiceList() { return (appVoices && appVoices.length) ? appVoices : VOICES; }
function findVoice(key) {
  if (!key) return null;
  return voiceList().find((v) => v.id === key || v.name === key) || null;
}
function selectedVoice() { return findVoice(createState.voiceId) || voiceList()[0]; }
function selectedVoiceName() { const v = selectedVoice(); return v ? v.name : ''; }

/* ---------------- mock bridge (browser preview only) ---------------- */
function createMockBridge() {
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let settings = { appearance: 'light', backgroundBrowser: true, oneAtATime: false, autoDownload: true, videosFolderLabel: 'Videos / Muzeel', baseUrl: 'https://muse.ai/' };
  let accounts = []; // { id, label, connected, reason, createdAt }
  let acctSeq = 0;
  const styleState = {}; // accountId -> { slug: status }
  const now = Date.now();
  let jobs = [];
  let videos = [
    { id: 'sample-video-1', jobId: '', title: 'How GPS Works in 30 Seconds', styles: ['sketch-explainer'], styleNames: ['Sketch Explainer'], accountLabel: '', format: '9:16', durationLabel: '30 seconds', sizeBytes: 21 * 1024 * 1024, createdAt: now - 26 * 3600000, url: assetUrl('previews/sketch-explainer.mp4') }
  ];
  const jobCbs = [], statusCbs = [], progressCbs = [], loginFinishedCbs = [], updateCbs = [];
  function emitLoginFinished(acct) { const evt = { connected: !!(acct && acct.connected), accountId: acct ? acct.id : '' }; loginFinishedCbs.forEach((cb) => { try { cb(clone(evt)); } catch (e) {} }); }
  const ACTIVE = ['queued', 'sending', 'working', 'downloading'];
  const isActive = (j) => ACTIVE.includes(j.status);

  function acctStyles(id) {
    if (!styleState[id]) {
      styleState[id] = {};
      STYLE_DEFS.forEach(([s]) => { styleState[id][s] = 'not_setup'; });
    }
    return styleState[id];
  }
  function readyCountFor(id) { return Object.values(acctStyles(id)).filter((s) => s === 'ready').length; }
  function publicAccounts() {
    return accounts.map((a) => ({ id: a.id, label: a.label, connected: a.connected, reason: a.reason || '', stylesReady: readyCountFor(a.id), stylesTotal: TOTAL_STYLES }));
  }
  function aggStyles() {
    const conn = accounts.filter((a) => a.connected);
    return STYLE_DEFS.map(([slug, name]) => {
      const sts = conn.map((a) => acctStyles(a.id)[slug]);
      let status = 'not_setup';
      if (sts.includes('ready')) status = 'ready';
      else if (sts.includes('setting')) status = 'setting';
      else if (sts.includes('failed')) status = 'failed';
      return { slug, name, status, image: assetUrl('styles/' + slug + '.jpg'), preview: assetUrl('previews/' + slug + '.mp4'), poster: posterOf(slug) };
    });
  }
  function state() {
    return {
      assetsOk: true,
      accounts: publicAccounts(),
      styles: aggStyles(),
      voices: clone(VOICES),
      settings: clone(settings),
      stats: {
        videos: videos.length,
        inProgress: jobs.filter(isActive).length,
        stylesReady: accounts.length ? Math.max.apply(null, accounts.map((a) => readyCountFor(a.id))) : 0,
        accountsConnected: accounts.filter((a) => a.connected).length
      }
    };
  }
  function emitStatus() { const s = state(); statusCbs.forEach((cb) => { try { cb(clone(s)); } catch (e) {} }); }
  function emitJob(job) { jobCbs.forEach((cb) => { try { cb(clone(job)); } catch (e) {} }); }
  function emitProgress(accountId, slug) {
    const evt = { accountId, slug, status: acctStyles(accountId)[slug], readyCount: readyCountFor(accountId), total: TOTAL_STYLES };
    progressCbs.forEach((cb) => { try { cb(clone(evt)); } catch (e) {} });
  }
  function runSetupAll(acct) {
    const st = acctStyles(acct.id);
    const todo = STYLE_DEFS.map(([s]) => s).filter((s) => st[s] !== 'ready');
    todo.forEach((slug, i) => {
      setTimeout(() => {
        if (!accounts.includes(acct)) return;
        st[slug] = 'setting'; emitProgress(acct.id, slug);
      }, Math.floor(i / 5) * 150);
    });
    todo.forEach((slug, i) => {
      setTimeout(() => {
        if (!accounts.includes(acct)) return;
        st[slug] = 'ready'; emitProgress(acct.id, slug); emitStatus();
      }, 550 + Math.floor(i / 4) * 450 + (i % 4) * 60);
    });
  }
  function addAccount() {
    acctSeq += 1;
    const acct = { id: 'acct-' + acctSeq, label: 'Account ' + acctSeq, connected: false, reason: 'Waiting for sign-in…', createdAt: Date.now() };
    accounts.push(acct);
    acctStyles(acct.id);
    return acct;
  }
  const timers = {};
  function simulate(job) {
    if (timers[job.id]) return;
    timers[job.id] = setInterval(() => {
      if (job.status === 'queued') { job.status = 'sending'; job.stageLabel = 'Sending to Muse'; job.progress = Math.max(job.progress, 6); }
      else if (job.status === 'sending' && job.progress >= 20) { job.status = 'working'; job.stageLabel = 'Muse is working'; }
      else if (job.status === 'working' && job.progress >= 86) { job.status = 'downloading'; job.stageLabel = 'Downloading your video'; }
      job.progress = Math.min(100, job.progress + 7 + Math.random() * 6);
      if (job.progress >= 100) {
        clearInterval(timers[job.id]); delete timers[job.id];
        job.status = 'done'; job.progress = 100; job.stageLabel = 'Completed'; job.finishedAt = Date.now();
        const v = { id: 'sample-video-' + Math.random().toString(36).slice(2, 8), jobId: job.id, title: job.title, styles: job.styles.slice(), styleNames: job.styleNames.slice(), auto: !!job.auto, accountLabel: job.accountLabel, format: job.format, durationLabel: job.durationLabel, sizeBytes: 16 * 1024 * 1024, createdAt: Date.now(), url: assetUrl('previews/' + (job.styles[0] || 'sketch-explainer') + '.mp4') };
        job.videoId = v.id; videos.unshift(v);
        emitStatus();
      }
      emitJob(job);
    }, 800);
  }
  return {
    getState: async () => state(),
    getAssetsBase: async () => '',
    accountsList: async () => publicAccounts(),
    accountsConnectLogin: async () => {
      const acct = addAccount();
      emitStatus();
      setTimeout(() => {
        if (!accounts.includes(acct)) { emitLoginFinished(acct); return; }
        acct.connected = true; acct.reason = '';
        emitStatus();
        emitLoginFinished(acct);
        runSetupAll(acct);
      }, 1300);
      return { ok: true, started: true, accountId: acct.id };
    },
    accountsConnectCookies: async (text) => {
      if (!text || !text.includes('=') || text.trim().length < 8) return { ok: false, count: 0, error: 'Those cookies did not work — please check them and try again.' };
      const acct = addAccount();
      acct.connected = true; acct.reason = '';
      emitStatus();
      runSetupAll(acct);
      return { ok: true, count: Math.max(1, text.split(';').filter((s) => s.includes('=')).length), accountId: acct.id };
    },
    accountsRemove: async (id) => {
      accounts = accounts.filter((a) => a.id !== id);
      delete styleState[id];
      emitStatus();
      return { ok: true };
    },
    accountsCheck: async (id) => {
      const a = accounts.find((x) => x.id === id);
      return { connected: !!(a && a.connected), reason: a ? (a.reason || '') : '' };
    },
    skillsList: async () => aggStyles(),
    skillsSetup: async (arg1, slugArg) => {
      let accountId = null, slug = slugArg;
      if (arg1 && typeof arg1 === 'object') { accountId = arg1.accountId || null; slug = arg1.slug || slugArg; }
      else if (typeof arg1 === 'string') { accountId = arg1; }
      const targets = accounts.filter((a) => a.connected && (!accountId || a.id === accountId));
      for (const acct of targets) {
        const st = acctStyles(acct.id);
        if (slug) {
          if (st[slug] !== 'ready') {
            st[slug] = 'setting'; emitProgress(acct.id, slug);
            setTimeout(() => { if (accounts.includes(acct)) { st[slug] = 'ready'; emitProgress(acct.id, slug); emitStatus(); } }, 900);
          }
        } else {
          runSetupAll(acct);
        }
      }
      await wait(50);
      const map = {};
      aggStyles().forEach((s) => { map[s.slug] = s.status; });
      return map;
    },
    onSkillsProgress: (cb) => { progressCbs.push(cb); },
    createJob: async (input) => {
      input = input || {};
      const conn = accounts.filter((a) => a.connected);
      if (!conn.length) return { error: 'Connect a Muse account first — then you can generate videos.' };
      const auto = !!input.auto;
      let slugs = [];
      let styleNames = [AUTO_LABEL];
      if (!auto) {
        slugs = Array.isArray(input.styles) && input.styles.length ? input.styles.slice() : [input.styleSlug || 'sketch-explainer'];
        slugs = slugs.filter((s) => STYLE_DEFS.some(([d]) => d === s));
        if (!slugs.length) slugs = ['sketch-explainer'];
        styleNames = slugs.map(styleDefName);
      }
      const activeBy = (id) => jobs.filter((j) => j.accountId === id && isActive(j)).length;
      const acct = conn.slice().sort((a, b) => activeBy(a.id) - activeBy(b.id))[0];
      const title = input.mode === 'script' ? (input.title || 'Video from your script') : (input.title || 'Untitled video');
      const job = {
        id: 'sample-job-' + Math.random().toString(36).slice(2, 8), title,
        styles: slugs, styleNames, auto,
        accountId: acct.id, accountLabel: acct.label,
        mode: input.mode || 'title', titleText: input.title || '', idea: input.idea || '', script: input.script || '', voice: input.voice || 'Helio — Gentle Male',
        format: input.format || '9:16', durationSec: input.durationSec || 30, durationLabel: input.durationLabel || '30 seconds',
        status: 'queued', progress: 0, stageLabel: 'Queued', createdAt: Date.now()
      };
      jobs.unshift(job); emitJob(job); simulate(job);
      return clone(job);
    },
    listJobs: async () => clone(jobs),
    jobsRetry: async (id) => {
      const j = jobs.find((x) => x.id === id);
      if (!j) return { error: 'That job is no longer available.' };
      if (isActive(j)) return { error: 'That video is still being made.' };
      const conn = accounts.filter((a) => a.connected);
      if (!conn.length) return { error: 'Connect a Muse account first — then you can generate videos.' };
      const activeBy = (aid) => jobs.filter((x) => x.accountId === aid && isActive(x)).length;
      const acct = conn.slice().sort((a, b) => activeBy(a.id) - activeBy(b.id))[0];
      const job = {
        id: 'sample-job-' + Math.random().toString(36).slice(2, 8), title: j.title,
        styles: j.styles.slice(), styleNames: j.styleNames.slice(), auto: !!j.auto,
        accountId: acct.id, accountLabel: acct.label,
        mode: j.mode, titleText: j.titleText, idea: j.idea, script: j.script, voice: j.voice,
        format: j.format, durationSec: j.durationSec, durationLabel: j.durationLabel,
        status: 'queued', progress: 0, stageLabel: 'Queued', createdAt: Date.now()
      };
      jobs.unshift(job); emitJob(job); simulate(job);
      return clone(job);
    },
    jobsRemove: async (id) => {
      const j = jobs.find((x) => x.id === id);
      if (!j) return { error: 'That job is no longer available.' };
      if (isActive(j)) return { error: 'Wait until this video finishes — or cancel it first.' };
      jobs = jobs.filter((x) => x.id !== id);
      emitStatus();
      return { ok: true };
    },
    cancelJob: async (id) => { const j = jobs.find((x) => x.id === id); if (j) { if (timers[id]) { clearInterval(timers[id]); delete timers[id]; } j.status = 'canceled'; j.stageLabel = 'Canceled'; emitJob(j); emitStatus(); } return { ok: true }; },
    listVideos: async () => clone(videos),
    deleteVideo: async (id) => { videos = videos.filter((v) => v.id !== id); emitStatus(); return { ok: true }; },
    downloadVideo: async () => ({ ok: true }),
    openVideoFolder: async () => ({ ok: true }),
    getSettings: async () => clone(settings),
    saveSettings: async (partial) => { settings = Object.assign({}, settings, partial || {}); return clone(settings); },
    onJobUpdate: (cb) => { jobCbs.push(cb); },
    onStatus: (cb) => { statusCbs.push(cb); },
    onLoginFinished: (cb) => { loginFinishedCbs.push(cb); },
    updatesCheck: async () => { await wait(400); return { state: 'uptodate', currentVersion: '0.9.2', latestVersion: '0.9.2', releaseDate: '', notes: '', assetName: '', assetSize: 0, progress: 0, downloadedPath: '', error: '' }; },
    updatesDownload: async () => ({ ok: false, error: 'Updates work in the installed app.' }),
    updatesInstall: async () => ({ ok: false, error: 'Updates work in the installed app.' }),
    onUpdatesStatus: (cb) => { updateCbs.push(cb); }
  };
}

/* ---------------- app state ---------------- */
const api = window.skillstudio || createMockBridge();
let appState = { stats: { videos: 0, inProgress: 0, stylesReady: 0, accountsConnected: 0 } };
let settings = { appearance: 'light', backgroundBrowser: true, oneAtATime: false, autoDownload: true, videosFolderLabel: 'Videos / Muzeel', baseUrl: '' };
let accounts = []; // { id, label, connected, reason, stylesReady, stylesTotal }
let styles = STYLE_DEFS.map(([slug, name]) => ({ slug, name, status: 'not_setup', image: assetUrl('styles/' + slug + '.jpg'), preview: assetUrl('previews/' + slug + '.mp4'), poster: posterOf(slug) }));
let jobs = [];
let videos = [];
let videosShown = 60;
let toastTimer = null;
let lastLoadErrorToastAt = 0;
function toast(msg, isErr) {
  const el = $('toast'); if (!el) return;
  el.textContent = msg; el.className = 'toast' + (isErr ? ' err' : ''); el.style.display = '';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = 'none'; }, 4000);
}
function toastLoadError() {
  const now = Date.now(); if (now - lastLoadErrorToastAt < 10000) return; lastLoadErrorToastAt = now;
  toast('Could not load the latest data — showing what was saved before.', true);
}
function announce(msg) { const el = $('liveRegion'); if (el) el.textContent = msg; }
let renderJobsRaf = 0, renderJobsDirty = false;
function scheduleRenderJobs() {
  renderJobsDirty = true;
  if (renderJobsRaf) return;
  const run = () => { renderJobsRaf = 0; if (renderJobsDirty) { renderJobsDirty = false; renderJobs(); renderDashboard(); } };
  if (typeof requestAnimationFrame === 'function') renderJobsRaf = requestAnimationFrame(run); else renderJobsRaf = setTimeout(run, 250);
}
let currentScreen = 'dashboard';
let currentVideo = null;
let loginWaiting = false;
let updateStatus = null;
let updateBusy = false;
let setupFocusAccountId = null;
const createState = { mode: 'title', selected: [], auto: false, voiceId: DEFAULT_VOICE_ID, format: '9:16', durationSec: 120, durationCustom: false, customMinutes: 2 }; // selected = style slugs, in pick order (no cap)
function durationLabelFor(sec) {
  const s = Number(sec) || 0;
  if (s > 0 && s % 60 === 0) { const m = s / 60; return m === 1 ? '1 minute' : m + ' minutes'; }
  return s === 1 ? '1 second' : s + ' seconds';
}
let playingVoiceId = null;
const ACTIVE = ['queued', 'sending', 'working', 'downloading'];
const TITLES = { dashboard: 'Dashboard', connect: 'Connect Muse', create: 'Create Video', jobs: 'Jobs', library: 'My Videos', player: 'Watch Video', styles: 'Styles', updates: 'Updates', settings: 'Settings' };

function styleBySlug(slug) { return styles.find((s) => s.slug === slug) || null; }
function styleStatus(slug) { const s = styleBySlug(slug); return s ? normStatus(s.status) : 'not_setup'; }
function aggReadyCount() { return styles.filter((s) => normStatus(s.status) === 'ready').length; }
function connectedAccounts() { return accounts.filter((a) => a.connected); }
function anyConnected() { return connectedAccounts().length > 0; }
function maxStylesReady() {
  if (appState.stats && typeof appState.stats.stylesReady === 'number') return appState.stats.stylesReady;
  if (accounts.length) return Math.max.apply(null, accounts.map((a) => a.stylesReady || 0).concat([0]));
  return aggReadyCount();
}
function namesOf(obj) {
  if (!obj) return 'Video';
  if (obj.auto) return AUTO_LABEL;
  if (Array.isArray(obj.styleNames) && obj.styleNames.length) return obj.styleNames.join(' + ');
  const slugs = (Array.isArray(obj.styles) && obj.styles.length) ? obj.styles : [obj.styleSlug || obj.theme || obj.slug].filter(Boolean);
  if (slugs.length) return slugs.map((s) => { const st = styleBySlug(s); return st ? st.name : styleDefName(s); }).join(' + ');
  return obj.styleName || 'Video';
}
function slugsOf(obj) {
  if (!obj || obj.auto) return [];
  if (Array.isArray(obj.styles) && obj.styles.length) return obj.styles.slice();
  const one = obj.styleSlug || obj.theme;
  return one ? [one] : [];
}
function isActive(job) { return ACTIVE.includes(job.status); }

/* ---------------- navigation ---------------- */
function go(screen) {
  const prevScreen = currentScreen;
  currentScreen = screen;
  $$('.screen').forEach((x) => x.classList.remove('active'));
  const el = $('s-' + screen);
  if (el) el.classList.add('active');
  $$('#nav button').forEach((b) => { const on = b.getAttribute('data-s') === screen; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  if (el) { const h = el.querySelector('h1'); if (h && h.focus) h.focus(); }
  $('topTitle').textContent = TITLES[screen] || screen;
  const body = document.querySelector('.body');
  if (body) body.scrollTop = 0;
  if (prevScreen === 'player' && screen !== 'player') {
    const wv = $('watchVideo');
    if (wv) { try { wv.pause(); } catch (e) {} wv.removeAttribute('src'); try { wv.load(); } catch (e) {} }
  }
  if (screen !== 'create') stopVoicePreview();
  pauseHoverVideos();
  // Entering My Videos or the Dashboard always shows the freshest library —
  // a video that finished while the user was elsewhere is simply there.
  if (screen === 'library' || screen === 'dashboard') refreshVideos();
  // First visit to Updates checks on its own — no click needed.
  if (screen === 'updates' && !updateStatus) checkForUpdates();
}
function pauseHoverVideos() {
  $$('.scardVideo').forEach((v) => {
    try { v.pause(); } catch (e) {}
    const w = v.closest('.scardMedia');
    if (w) w.classList.remove('hov');
  });
}

/* ---------------- updates ----------------
   The main process owns the whole update flow (check GitHub Releases,
   download the new installer, run it); this screen only renders the
   status it is given — via updatesCheck()'s return value and the
   onUpdatesStatus push events — and forwards the two button clicks. */
async function checkForUpdates() {
  if (typeof api.updatesCheck !== 'function') return;
  try { const s = await api.updatesCheck(); if (s) updateStatus = s; } catch (e) {}
  renderUpdates();
}
function renderUpdates() {
  const cur = $('updCurrent'); if (!cur) return;
  const st = updateStatus || { state: 'idle', currentVersion: '0.9.2' };
  const lat = $('updLatest'), msg = $('updMsg'), barWrap = $('updBarWrap'), bar = $('updBar');
  const checkBtn = $('updCheckBtn'), actBtn = $('updActionBtn');
  const notesWrap = $('updNotesWrap'), notes = $('updNotes'), badge = $('navUpdateBadge');
  cur.textContent = 'v' + (st.currentVersion || '0.9.2');
  msg.className = 'small';
  // The sidebar dot must show even when the user is on another screen.
  if (badge) badge.style.display = (st.state === 'available' || st.state === 'downloaded') ? '' : 'none';
  barWrap.style.display = 'none';
  actBtn.style.display = 'none';
  actBtn.disabled = !!updateBusy;
  notesWrap.style.display = 'none';
  checkBtn.disabled = false;
  if (st.state === 'idle') {
    lat.textContent = 'Not checked yet';
    msg.textContent = 'Muzeel checks for updates automatically. You can also check now.';
  } else if (st.state === 'checking') {
    msg.textContent = 'Checking for updates…';
    checkBtn.disabled = true;
  } else if (st.state === 'uptodate') {
    lat.textContent = 'v' + (st.currentVersion || '0.9.2');
    msg.textContent = 'You have the latest version of Muzeel.';
  } else if (st.state === 'available') {
    lat.textContent = 'v' + (st.latestVersion || '') + (st.releaseDate ? ' · ' + fmtWhen(st.releaseDate) : '');
    const isPatch = st.updateKind === 'patch';
    msg.textContent = isPatch
      ? 'A quick update for Muzeel is ready — small download, installs in seconds.'
      : 'A new version of Muzeel is ready.';
    actBtn.style.display = '';
    actBtn.textContent = (isPatch ? 'Download quick update' : 'Download update') + (st.assetSize ? ' (' + fmtSize(st.assetSize) + ')' : '');
    if (st.notes) { notesWrap.style.display = ''; notes.textContent = st.notes; }
  } else if (st.state === 'downloading') {
    const pct = clampPct(st.progress);
    barWrap.style.display = '';
    bar.style.width = pct + '%';
    msg.textContent = 'Downloading the update… ' + pct + '%';
    actBtn.style.display = '';
    actBtn.disabled = true;
    actBtn.textContent = 'Downloading… ' + pct + '%';
    checkBtn.disabled = true;
  } else if (st.state === 'downloaded') {
    barWrap.style.display = '';
    bar.style.width = '100%';
    msg.textContent = 'Download complete. Muzeel will close, install the update, and you can reopen it from your shortcut.';
    actBtn.style.display = '';
    actBtn.textContent = 'Install update & restart';
  } else if (st.state === 'error') {
    msg.textContent = st.error || 'Something went wrong while checking for updates.';
    msg.className = 'small msg-err';
  }
}

/* ---------------- hover-play preview videos (2x) ----------------
   The card face is ALWAYS the poster <img> underneath. The preview video
   sits on top of it, fully transparent, and only fades in while hovering —
   so a card can never look black or blank at rest. */
function attachHoverPlay(v) {
  if (!v || v.dataset.hoverWired) return;
  v.dataset.hoverWired = '1';
  const wrap = v.closest('.scardMedia');
  const start = () => {
    if (wrap) wrap.classList.add('hov');
    v.playbackRate = 2;
    const p = v.play();
    if (p && p.catch) p.catch(() => {});
  };
  const stop = () => {
    if (wrap) wrap.classList.remove('hov');
    try { v.pause(); } catch (e) {}
    try { v.currentTime = 0; } catch (e) {}
    v.playbackRate = 1;
  };
  v.addEventListener('mouseenter', start);
  v.addEventListener('mouseleave', stop);
  if (wrap && !wrap.dataset.hoverWired) {
    wrap.dataset.hoverWired = '1';
    wrap.addEventListener('mouseenter', start);
    wrap.addEventListener('mouseleave', stop);
    wrap.addEventListener('focusin', start);
    wrap.addEventListener('focusout', stop);
  }
  v.addEventListener('error', () => {
    v.style.display = 'none';
    if (wrap) wrap.classList.remove('hov');
  });
}
function wireHoverMedia(root) {
  $$('.scardVideo', root || document).forEach(attachHoverPlay);
}
/* Rebuild a container's children from [{key, html}] items, REUSING the
   existing element whenever its html is unchanged — so <video> elements
   (and their media players) survive re-renders instead of being recreated
   on every progress event. Clicks are handled by delegation (wireEvents),
   so reused or replaced elements need no per-render wiring. */
function syncChildren(container, items) {
  if (!container) return;
  const existing = new Map();
  Array.from(container.children).forEach((el) => {
    const k = el.getAttribute('data-key');
    if (k && !existing.has(k)) existing.set(k, el);
  });
  const frag = document.createDocumentFragment();
  items.forEach(({ key, html }) => {
    let el = existing.get(key);
    if (el && el.getAttribute('data-html') === html) { frag.appendChild(el); return; }
    const tpl = document.createElement('template');
    tpl.innerHTML = html.trim();
    el = tpl.content.firstElementChild;
    if (el) { el.setAttribute('data-html', html); frag.appendChild(el); }
  });
  container.innerHTML = '';
  container.appendChild(frag);
}
/* THE style card media + body — identical markup on every surface
   (Create grid, Styles gallery, Dashboard quick create), so every card
   is exactly the same size everywhere. */
function scardMediaHtml(s, extra) {
  const poster = s.poster || posterOf(s.slug);
  return '<span class="scardMedia" style="background-image:url(\'' + esc(poster) + '\')">' +
    '<img class="scardBg" src="' + esc(poster) + '" alt="" aria-hidden="true">' +
    '<img class="scardImg" src="' + esc(poster) + '" alt="">' +
    '<video class="scardVideo" preload="none" muted loop playsinline src="' + esc(s.preview) + '"></video>' +
    '<span class="playBadge"></span>' + (extra || '') + '</span>';
}
function scardBodyHtml(s) {
  return '<span class="scardBody"><span class="scardName">' + esc(s.name) + '</span>' +
    '<span class="scardMeta">' + styleBadgeHtml(s) + '</span></span>';
}
function styleBadgeHtml(s) {
  const status = normStatus(s.status);
  let h = '';
  if (MAIN_STYLES.includes(s.slug)) h += '<span class="tag">Popular</span>';
  if (status === 'ready') h += '<span class="badge ready">Ready</span>';
  else if (status === 'setting') h += '<span class="badge setting"><span class="spin sm"></span>Setting up…</span>';
  else if (status === 'failed') h += '<span class="badge failed">Setup needs a retry</span>';
  else h += '<span class="badge setup">Not set up yet</span>';
  return h;
}

/* ---------------- connection / accounts UI ---------------- */
function renderConnection() {
  const on = anyConnected();
  const n = connectedAccounts().length;
  $('topPill').innerHTML = on ? '<i class="gdot"></i>Muse Connected' : '<i class="gdot off"></i>Muse Not Connected';
  $('acctPill').innerHTML = accounts.length
    ? '<i class="gdot' + (on ? '' : ' off') + '"></i>' + n + ' connected'
    : '<i class="gdot off"></i>No accounts';
  $('acctInfo').innerHTML = accounts.length
    ? 'Styles ready: ' + maxStylesReady() + ' of ' + TOTAL_STYLES + '<br>Accounts: ' + accounts.length + ' (' + n + ' connected)'
    : 'Connect to start making videos';
  const loginBtn = $('loginBtn');
  if (loginWaiting) { loginBtn.textContent = 'Waiting for login…'; loginBtn.disabled = true; }
  else { loginBtn.textContent = 'Add account with Login'; loginBtn.disabled = false; }
}
function renderAccounts() {
  // Dashboard strip (chips reused across renders via syncChildren)
  const stripItems = accounts.map((a) => ({
    key: a.id,
    html: '<span class="acctChip" data-key="' + esc(a.id) + '"><i class="gdot' + (a.connected ? '' : ' off') + '"></i><b>' + esc(a.label) + '</b><span class="small">Styles ' + (a.stylesReady || 0) + '/' + TOTAL_STYLES + '</span></span>'
  }));
  if (!accounts.length) stripItems.push({ key: '__none', html: '<span class="small" data-key="__none" style="margin-right:2px">No accounts yet.</span>' });
  stripItems.push({ key: '__add', html: '<button class="btn sm" data-key="__add" id="addAccountBtn">+ Add account</button>' });
  syncChildren($('acctStrip'), stripItems);

  // Connect screen list
  const list = $('accountList');
  $('accountEmpty').style.display = accounts.length ? 'none' : '';
  syncChildren(list, accounts.map((a) => ({
    key: a.id,
    html: '<div class="acctRow" data-key="' + esc(a.id) + '"><i class="gdot' + (a.connected ? '' : ' off') + '"></i>' +
      '<div class="grow"><b style="font-size:13.5px">' + esc(a.label) + '</b>' +
      '<div class="small">' + (a.connected ? 'Connected' : 'Not connected') + ' · Styles ready: ' + (a.stylesReady || 0) + ' of ' + TOTAL_STYLES + (a.connected ? '' : (a.reason ? ' · ' + esc(a.reason) : '')) + '</div></div>' +
      '<span class="pill' + (a.connected ? '' : ' gray') + '">' + (a.connected ? 'Connected' : 'Not connected') + '</span>' +
      '<button class="btn sm" data-check-acct="' + esc(a.id) + '">Check</button>' +
      '<button class="btn sm" data-remove-acct="' + esc(a.id) + '">Remove</button></div>'
  })));

  // Settings summary
  $('settingsAccounts').innerHTML =
    '<div class="kv"><span>Accounts</span><b>' + accounts.length + '</b></div>' +
    '<div class="kv"><span>Connected</span><b>' + connectedAccounts().length + '</b></div>' +
    accounts.map((a) => '<div class="kv"><span>' + esc(a.label) + '</span><b>' + (a.connected ? 'Connected · ' + (a.stylesReady || 0) + '/' + TOTAL_STYLES + ' styles' : 'Not connected') + '</b></div>').join('');
  renderSetupPanel();
}

/* ---------------- setup progress (connect screen) ---------------- */
function setupFocusAccount() {
  if (setupFocusAccountId) {
    const a = accounts.find((x) => x.id === setupFocusAccountId);
    if (a) return a;
  }
  const conn = connectedAccounts();
  for (let i = conn.length - 1; i >= 0; i--) {
    if ((conn[i].stylesReady || 0) < TOTAL_STYLES) return conn[i];
  }
  return null;
}
function renderSetupPanel() {
  const panel = $('setupPanel');
  if (!panel) return;
  const acct = setupFocusAccount();
  const anySetting = styles.some((s) => normStatus(s.status) === 'setting');
  if (!acct || !acct.connected || ((acct.stylesReady || 0) >= TOTAL_STYLES && !anySetting)) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = '';
  const n = acct.stylesReady || 0;
  const failed = styles.some((s) => normStatus(s.status) === 'failed');
  $('setupPanelBody').innerHTML =
    '<div class="row"><span class="small grow">Setting up styles on ' + esc(acct.label) + ' — one after another, each in its own new chat, all in a single tab</span><b style="font-size:12.5px">' + n + ' of ' + TOTAL_STYLES + '</b></div>' +
    '<div class="bar"><i style="width:' + Math.round((n / TOTAL_STYLES) * 100) + '%"></i></div>' +
    (failed
      ? '<p class="small msg-err" style="margin:10px 0 0">A style could not be set up. Your videos still work — or try setup again.</p><button class="btn black" data-setup-retry="' + esc(acct.id) + '" style="margin-top:10px">Try again</button>'
      : '<p class="small" style="margin:10px 0 0">This finishes in moments. You can already create videos — setup never blocks a video.</p>');
}

/* ---------------- dashboard ---------------- */
function renderDashboard() {
  const stats = appState.stats || {};
  $('statGrid').innerHTML =
    '<div class="card stat"><b>' + esc(stats.videos != null ? stats.videos : videos.length) + '</b><span>Videos created</span></div>' +
    '<div class="card stat"><b>' + esc(stats.inProgress != null ? stats.inProgress : jobs.filter(isActive).length) + '</b><span>In progress</span></div>' +
    '<div class="card stat"><b>' + maxStylesReady() + ' <span style="font-size:13px;color:var(--muted)">/ ' + TOTAL_STYLES + '</span></b><span>Styles ready</span></div>' +
    '<div class="card stat"><b>' + connectedAccounts().length + '</b><span>Accounts connected</span></div>';

  renderAccounts();

  // Quick create — the 3 Popular styles, same card component as everywhere
  const qt = $('quickStyles');
  syncChildren(qt, MAIN_STYLES.map((slug) => {
    const s = styleBySlug(slug);
    if (!s) return null;
    return {
      key: s.slug,
      html: '<button class="scard" data-key="' + esc(s.slug) + '" data-quick-style="' + esc(s.slug) + '">' + scardMediaHtml(s) + scardBodyHtml(s) + '</button>'
    };
  }).filter(Boolean));
  wireHoverMedia(qt);

  // Active jobs — all of them, with progress bars
  const active = jobs.filter(isActive);
  const da = $('dashActiveJobs');
  if (!active.length) {
    da.innerHTML = '<div class="card"><p class="mut" style="margin:0">No video is being made right now.</p><button class="btn black" data-dash-create="1" style="margin-top:10px">Create Video</button></div>';
  } else {
    da.innerHTML = active.slice(0, 4).map((job) =>
      '<div class="item"><div class="row"><div class="grow"><b style="font-size:13.5px">' + esc(job.title) + '</b>' +
      '<div class="jobMeta"><span class="mut">' + esc(namesOf(job)) + '</span>' + (job.accountLabel ? '<span class="mut">· ' + esc(job.accountLabel) + '</span>' : '') + '</div>' +
      liveStageHtml(job) + '</div>' + jobPill(job) + '</div></div>'
    ).join('') + (active.length > 4 ? '<p class="small" style="margin:2px 0 0">And ' + (active.length - 4) + ' more — see the Jobs page for all of them.</p>' : '');
  }

  // Latest videos
  const sorted = videos.slice().sort((a, b) => (toDate(b.createdAt) || 0) - (toDate(a.createdAt) || 0));
  $('dashLatestEmpty').style.display = sorted.length ? 'none' : '';
  const lg = $('dashLatestGrid');
  lg.innerHTML = sorted.slice(0, 6).map((v, i) =>
    '<button class="vcard" data-dash-video="' + esc(v.id) + '"><div class="vthumb t' + ((i % 6) + 1) + '">' +
    (v.url ? '<video preload="metadata" muted playsinline src="' + esc(v.url) + '"></video>' : '') +
    '<span class="playBadge"></span></div><div class="vmeta"><b>' + esc(v.title) + '</b><span class="small">' + esc(namesOf(v)) + ' · ' + esc(fmtWhen(v.createdAt)) + '</span></div></button>'
  ).join('');
}

/* ---------------- jobs ---------------- */
/* Process-style stage text for active jobs ("Sending… / Muse is
   working… / Downloading…") with a softly pulsing dot, and the live
   (shimmer) progress bar — shared by the Jobs screen and the Dashboard. */
function stageProcessText(job) {
  switch (job.status) {
    case 'queued': return 'Queued…';
    case 'sending': return 'Sending…';
    case 'working': return 'Muse is working…';
    case 'downloading': return 'Downloading…';
    default: return (job.stageLabel || 'Working…').replace(/\.+$/, '') + '…';
  }
}
function liveStageHtml(job) {
  return '<div class="stageLine"><span class="pulseDot"></span><span>' + esc(stageProcessText(job)) + '</span></div>' +
    '<div class="bar live"><i style="width:' + clampPct(job.progress) + '%"></i></div>';
}
function jobPill(job) {
  const pct = clampPct(job.progress);
  switch (job.status) {
    case 'queued': return '<span class="pill gray">Queued</span>';
    case 'sending': return '<span class="pill amber">' + esc(job.stageLabel || 'Sending to Muse') + ' · ' + pct + '%</span>';
    case 'working': return '<span class="pill">' + esc(job.stageLabel || 'Muse is working') + ' · ' + pct + '%</span>';
    case 'downloading': return '<span class="pill">' + esc(job.stageLabel || 'Downloading your video') + ' · ' + pct + '%</span>';
    case 'done': return '<span class="pill">Completed</span>';
    case 'failed': return '<span class="pill red">Something went wrong</span>';
    case 'needs_login': return '<span class="pill red">Needs login again</span>';
    case 'canceled': return '<span class="pill gray">Canceled</span>';
    default: return '<span class="pill gray">' + esc(job.stageLabel || 'Waiting') + '</span>';
  }
}
function jobThumbHtml(job) {
  const slugs = slugsOf(job);
  if (job.auto || !slugs.length) {
    return '<div class="jobThumb jobThumbAuto"><span>Auto</span></div>';
  }
  const s = styleBySlug(slugs[0]);
  const poster = (s && s.poster) || posterOf(slugs[0]);
  return '<div class="jobThumb"><img class="jobThumbImg" src="' + esc(poster) + '" alt=""></div>';
}
function jobChipsHtml(job) {
  let h = '<div class="chips"><span class="chip">' + esc(namesOf(job)) + '</span>';
  if (job.accountLabel) h += '<span class="chip">' + esc(job.accountLabel) + '</span>';
  if (job.voice) h += '<span class="chip">' + esc(job.voice) + '</span>';
  if (job.format) h += '<span class="chip">' + esc(job.format) + '</span>';
  if (job.durationLabel) h += '<span class="chip">' + esc(job.durationLabel) + '</span>';
  const when = fmtWhen(job.createdAt);
  if (when) h += '<span class="chip">' + esc(when) + '</span>';
  return h + '</div>';
}
function renderJobs() {
  const badge = $('jobsBadge');
  const activeCount = jobs.filter(isActive).length;
  badge.style.display = activeCount ? '' : 'none';
  badge.textContent = activeCount;
  const list = $('jobList');
  if (!jobs.length) {
    list.innerHTML = '<div class="empty">No jobs yet — create your first video and it will appear here.</div>';
    return;
  }
  const FINISHED = ['done', 'failed', 'canceled', 'needs_login'];
  list.innerHTML = jobs.map((job) => {
    let inner = '<div class="item jobCard" data-job-card="' + esc(job.id) + '">' + jobThumbHtml(job) +
      '<div class="grow"><b style="font-size:13.5px">' + esc(job.title) + '</b>' + jobChipsHtml(job);
    if (isActive(job)) inner += liveStageHtml(job);
    if (job.status === 'failed' && job.error) inner += '<div class="small msg-err" style="margin-top:6px">' + esc(job.error) + '</div>';
    if (job.status === 'needs_login') inner += '<div class="small" style="margin-top:6px">This account needs you to sign in again — reconnect it to continue.</div>';
    inner += '</div><div class="jobActions">' + jobPill(job);
    if (isActive(job)) inner += '<button class="btn sm" data-cancel="' + esc(job.id) + '">Cancel</button>';
    if (job.status === 'needs_login') inner += '<button class="btn black sm" data-reconnect="1">Reconnect</button>';
    if (job.status === 'done' && job.videoId) inner += '<button class="btn black sm" data-watch-video="' + esc(job.videoId) + '">Watch</button>';
    if (job.status === 'failed' || job.status === 'canceled') inner += '<button class="btn black sm" data-retry="' + esc(job.id) + '">Retry</button>';
    if (FINISHED.includes(job.status)) inner += '<button class="btn sm" data-remove="' + esc(job.id) + '">Remove</button>';
    inner += '</div></div>';
    return inner;
  }).join('');
}

/* ---------------- create ---------------- */
function toggleStyle(slug) {
  if (!styleBySlug(slug)) return;
  const i = createState.selected.indexOf(slug);
  if (i >= 0) createState.selected.splice(i, 1);
  else { createState.selected.push(slug); createState.auto = false; }
  renderCreateStyles();
  updateSummary();
  updateCreateGate();
}
function toggleAuto() {
  createState.auto = !createState.auto;
  if (createState.auto) createState.selected = [];
  renderCreateStyles();
  updateSummary();
  updateCreateGate();
}
function autoCardHtml() {
  const sel = createState.auto;
  return '<button class="scard autoCard' + (sel ? ' sel' : '') + '" data-key="__auto" data-auto="1">' +
    '<span class="scardMedia autoMedia"><span class="autoMark">Auto</span><span class="autoSub">Muse chooses for you</span></span>' +
    (sel ? '<span class="numBadge">✓</span>' : '') +
    '<span class="scardBody"><span class="scardName">Auto</span><span class="scardMeta"><span class="small">Muse chooses the best style</span></span></span></button>';
}
function renderCreateStyles() {
  const grid = $('styleGrid');
  const warn = $('assetsWarn'); if (warn) warn.style.display = (typeof appState !== 'undefined' && appState && appState.assetsOk === false) ? '' : 'none';
  const items = [{ key: '__auto', html: autoCardHtml() }];
  styles.forEach((s) => {
    const idx = createState.selected.indexOf(s.slug);
    items.push({
      key: s.slug,
      html: '<button class="scard' + (idx >= 0 ? ' sel' : '') + '" data-key="' + esc(s.slug) + '" data-style="' + esc(s.slug) + '">' +
        scardMediaHtml(s) +
        (idx >= 0 ? '<span class="numBadge">' + (idx + 1) + '</span>' : '') +
        scardBodyHtml(s) + '</button>'
    });
  });
  syncChildren(grid, items);
  wireHoverMedia(grid);
}
function currentInputText() {
  return createState.mode === 'title' ? $('titleInput').value.trim() : $('scriptInput').value.trim();
}
function updateSummary() {
  const el = $('sumLine');
  if (!el) return;
  const tail = ' · Voice: ' + selectedVoiceName() + ' · ' + createState.format + ' · ' + durationLabelFor(createState.durationSec);
  if (createState.auto) {
    el.textContent = 'Style: ' + AUTO_LABEL + tail;
  } else if (createState.selected.length) {
    const names = createState.selected.map((slug) => { const s = styleBySlug(slug); return s ? s.name : styleDefName(slug); });
    el.textContent = 'Style: ' + names.join(' + ') + tail;
  } else {
    el.textContent = 'No style selected yet — go back to Step 1 and pick styles, or choose Auto.';
  }
}
function updateCreateGate() {
  const gen = $('genBtn');
  if (!gen) return;
  const hint = $('genHint');
  let ok = true, msg = 'You can keep using your PC while it works.', err = false;
  if (!anyConnected()) { ok = false; msg = 'Connect a Muse account first — then you can generate videos.'; err = true; }
  else if (!createState.auto && !createState.selected.length) { ok = false; msg = 'Choose at least one style — or pick Auto and let Muse decide.'; }
  else if (!currentInputText()) { ok = false; msg = createState.mode === 'title' ? 'Write your topic to enable the button.' : 'Paste your script to enable the button.'; }
  if (ok && createState.mode === 'title') {
    const t = $('titleInput').value, idea = $('ideaInput').value;
    if (t.length > 500 || idea.length > 4000) { ok = false; msg = 'Your topic/idea is too long (topic max 500, idea max 4,000 characters).'; err = true; }
  } else if (ok && createState.mode === 'script') {
    if ($('scriptInput').value.length > 30000) { ok = false; msg = 'Your script is too long — maximum 30,000 characters.'; err = true; }
  }
  gen.disabled = !ok;
  hint.textContent = msg;
  hint.className = 'small' + (err ? ' msg-err' : '');
}

/* ---------------- create wizard (3 steps) ----------------
   Pure presentation over the SAME createState and the SAME conditions
   updateCreateGate() enforces: stepOk(1) is the gate's style condition,
   stepOk(2) is the gate's content condition (non-empty input for the
   active tab + the v0.7 length caps). The connection condition stays
   with the Generate button's own gate on step 3. */
let createStep = 1;
function stepOk(n) {
  if (n === 1) return createState.auto || createState.selected.length > 0;
  if (n === 2) {
    if (!currentInputText()) return false;
    if (createState.mode === 'title') {
      return $('titleInput').value.length <= 500 && $('ideaInput').value.length <= 4000;
    }
    return $('scriptInput').value.length <= 30000;
  }
  return true;
}
function stepFailMsg(n) {
  return n === 1
    ? 'Pick at least one style — or choose Auto — to continue.'
    : 'Add a topic (and your idea) — or paste your script — to continue.';
}
function showStep(n) {
  createStep = Math.max(1, Math.min(3, n));
  $('createStep1').style.display = createStep === 1 ? '' : 'none';
  $('createStep2').style.display = createStep === 2 ? '' : 'none';
  $('createStep3').style.display = createStep === 3 ? '' : 'none';
  $$('#wizSteps .wizStep').forEach((b) => {
    const s = parseInt(b.getAttribute('data-step'), 10);
    b.classList.toggle('active', s === createStep);
    b.classList.toggle('done', s < createStep);
  });
  $('wizBack').style.visibility = createStep === 1 ? 'hidden' : '';
  $('wizNext').style.display = createStep === 3 ? 'none' : '';
  if (createStep === 3) renderReview();
}
function renderReview() {
  const box = $('reviewBox');
  if (!box) return;
  let stylesHtml;
  if (createState.auto) {
    stylesHtml = esc(AUTO_LABEL);
  } else if (createState.selected.length) {
    const thumbs = createState.selected.map((slug) => {
      const s = styleBySlug(slug);
      return '<img src="' + esc(s ? (s.poster || posterOf(slug)) : posterOf(slug)) + '" alt="">';
    }).join('');
    const names = createState.selected.map((slug) => { const s = styleBySlug(slug); return s ? s.name : styleDefName(slug); }).join(' + ');
    stylesHtml = '<span class="reviewThumbs">' + thumbs + '</span>' + esc(names);
  } else {
    stylesHtml = 'No style selected yet';
  }
  let contentHtml;
  if (createState.mode === 'title') {
    const t = $('titleInput').value.trim();
    const idea = $('ideaInput').value.trim();
    contentHtml = 'Topic — ' + (t ? (idea ? t + ' · ' + idea : t) : '(nothing yet)');
  } else {
    const sc = $('scriptInput').value.trim();
    contentHtml = 'Script — ' + (sc ? (sc.length > 300 ? sc.slice(0, 300) + '…' : sc) : '(nothing yet)');
  }
  box.innerHTML =
    '<div class="kv"><span>Styles</span><b>' + stylesHtml + '</b></div>' +
    '<div class="kv"><span>Content</span><b style="white-space:pre-wrap;word-break:break-word;text-align:left">' + esc(contentHtml) + '</b></div>' +
    '<div class="kv"><span>Voice</span><b>' + esc(selectedVoiceName()) + '</b></div>' +
    '<div class="kv"><span>Format</span><b>' + esc(createState.format) + '</b></div>' +
    '<div class="kv"><span>Duration</span><b>' + esc(durationLabelFor(createState.durationSec)) + '</b></div>';
}

/* ---------------- format + duration controls ---------------- */
function renderFormatDur() {
  $$('#formatSeg button').forEach((b) => { const on = b.getAttribute('data-fmt') === createState.format; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  $$('#durationChips .dchip').forEach((b) => {
    const v = b.getAttribute('data-dur');
    const on = createState.durationCustom ? v === 'custom' : v === String(createState.durationSec);
    b.classList.toggle('sel', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const row = $('customDurRow');
  if (row) row.style.display = createState.durationCustom ? '' : 'none';
  const inp = $('customDurInput');
  if (inp && document.activeElement !== inp) inp.value = createState.customMinutes;
}

/* ---------------- voice selector ---------------- */
function renderVoices() {
  const list = $('voiceList');
  if (!list) return;
  list.innerHTML = voiceList().map((v) =>
    '<div class="voiceRow' + (v.id === createState.voiceId ? ' sel' : '') + '" data-voice="' + esc(v.id) + '">' +
      '<button class="vplay" data-vplay="' + esc(v.id) + '" aria-label="Hear this voice">▶</button>' +
      '<div class="grow"><b>' + esc(v.name) + '</b><div class="small">' + esc(v.desc || '') + '</div></div>' +
    '</div>'
  ).join('');
  updateVoiceIcons();
}
function updateVoiceIcons() {
  const audio = $('voiceAudio');
  $$('#voiceList .vplay').forEach((b) => {
    const active = audio && playingVoiceId === b.getAttribute('data-vplay') && !audio.paused;
    b.textContent = active ? '⏸' : '▶';
    b.classList.toggle('playing', !!active);
  });
}
function selectVoice(id) {
  if (!findVoice(id)) return;
  createState.voiceId = id;
  renderVoices();
  updateSummary();
}
function toggleVoicePlay(id) {
  const audio = $('voiceAudio');
  if (!audio) return;
  if (playingVoiceId === id && !audio.paused) {
    audio.pause();
    updateVoiceIcons();
    return;
  }
  playingVoiceId = id;
  audio.src = assetUrl('voices/' + id + '.mp3');
  const p = audio.play();
  if (p && p.catch) p.catch(() => { updateVoiceIcons(); });
  updateVoiceIcons();
}
function stopVoicePreview() {
  const audio = $('voiceAudio');
  if (audio && !audio.paused) { try { audio.pause(); } catch (e) {} }
  playingVoiceId = null;
  updateVoiceIcons();
}

/* ---------------- styles gallery ----------------
   Same card component as Create and Dashboard (same size); the only
   addition is a “Create like this” pill overlaid on the media, which
   does not change the card's height. */
function renderGallery() {
  const g = $('styleGallery');
  if (!g) return;
  syncChildren(g, styles.map((s) => ({
    key: s.slug,
    html: '<div class="scard hoverable" data-key="' + esc(s.slug) + '">' +
      scardMediaHtml(s, '<button class="scardCta" data-like="' + esc(s.slug) + '">Create like this</button>') +
      scardBodyHtml(s) +
    '</div>'
  })));
  wireHoverMedia(g);
}

/* ---------------- library & watch ---------------- */
function renderLibrary() {
  const grid = $('videoGrid');
  const sorted = videos.slice().sort((a, b) => (toDate(b.createdAt) || 0) - (toDate(a.createdAt) || 0));
  $('videoEmpty').style.display = sorted.length ? 'none' : '';
  const lm = $('loadMoreVideos'); if (lm) lm.style.display = sorted.length > videosShown ? '' : 'none';
  grid.innerHTML = sorted.slice(0, videosShown).map((v, i) =>
    '<button class="vcard" data-video="' + esc(v.id) + '"><div class="vthumb t' + ((i % 6) + 1) + '">' +
    (v.url ? '<video preload="metadata" muted playsinline src="' + esc(v.url) + '"></video>' : '') +
    '<span class="playBadge"></span></div><div class="vmeta"><b>' + esc(v.title) + '</b><span class="small">' + esc(namesOf(v)) + (v.accountLabel ? ' · ' + esc(v.accountLabel) : '') + ' · ' + esc(fmtWhen(v.createdAt)) + ' · ' + esc(fmtSize(v.sizeBytes)) + '</span></div></button>'
  ).join('');
}
function openWatch(video) {
  currentVideo = video;
  const wv = $('watchVideo');
  if (video.url) wv.src = video.url; else wv.removeAttribute('src');
  wv.classList.remove('portrait');
  $('watchTitle').textContent = video.title || 'Video';
  $('watchMeta').textContent = namesOf(video) + ' · ' + fmtSize(video.sizeBytes) + ' · Created ' + (fmtWhen(video.createdAt) || '').toLowerCase();
  const job = jobs.find((j) => j.id === video.jobId);
  const vFmt = video.format || (job && job.format) || '';
  const vDur = video.durationLabel || (job && job.durationLabel) || '';
  $('watchDetails').innerHTML =
    '<div class="kv"><span>Style</span><b>' + esc(namesOf(video)) + '</b></div>' +
    (vFmt ? '<div class="kv"><span>Format</span><b>' + esc(vFmt) + '</b></div>' : '') +
    (vDur ? '<div class="kv"><span>Duration</span><b>' + esc(vDur) + '</b></div>' : '') +
    '<div class="kv"><span>Account</span><b>' + esc(video.accountLabel || 'Your Muse account') + '</b></div>' +
    '<div class="kv"><span>Size</span><b>' + esc(fmtSize(video.sizeBytes)) + '</b></div>';
  const src = job || video;
  let req = '';
  if ((src.mode || src.inputType) === 'script') {
    const fullScript = src.script || src.text || '';
    if (fullScript.length > 500) {
      req += '<div class="kv"><span>Script</span><b style="max-width:60%;white-space:pre-wrap;word-break:break-word">' + esc(fullScript.slice(0, 500)) + '…</b></div>' +
        '<details><summary>Show full script</summary><div style="white-space:pre-wrap;word-break:break-word">' + esc(fullScript) + '</div></details>';
    } else {
      req += '<div class="kv"><span>Script</span><b style="max-width:60%;white-space:pre-wrap;word-break:break-word">' + esc(fullScript) + '</b></div>';
    }
  } else {
    req += '<div class="kv"><span>Topic</span><b style="max-width:60%">' + esc(src.titleText || src.title || src.text || '') + '</b></div>';
    if (src.idea) req += '<div class="kv"><span>Your idea</span><b style="max-width:60%">' + esc(src.idea) + '</b></div>';
  }
  if (src.voice) req += '<div class="kv"><span>Voice</span><b>' + esc(src.voice) + '</b></div>';
  $('watchRequest').innerHTML = req;
  $('deleteConfirm').style.display = 'none';
  $('watchDeleteBtn').style.display = '';
  go('player');
  const p = wv.play();
  if (p && p.catch) p.catch(() => {});
}

/* ---------------- settings ---------------- */
function applyAppearance() {
  $('app').classList.toggle('dark', settings.appearance === 'dark');
  setSegValue('appearanceSeg', settings.appearance === 'dark' ? 'dark' : 'light');
}
function setSegValue(segId, val) {
  $$('#' + segId + ' button').forEach((b) => b.classList.toggle('active', b.getAttribute('data-val') === val));
}
function renderSettings() {
  $$('[data-setting]').forEach((sw) => { const on = !!settings[sw.getAttribute('data-setting')]; sw.classList.toggle('on', on); sw.setAttribute('aria-checked', on ? 'true' : 'false'); });
  $('videosFolderLabel').textContent = settings.videosFolderLabel || 'Videos / Muzeel';
  $('settingsStylesReady').textContent = maxStylesReady() + ' of ' + TOTAL_STYLES + ' styles ready';
  applyAppearance();
}

/* ---------------- data refresh ---------------- */
function applyState(s) {
  if (!s) return;
  if (typeof s.assetsOk === 'boolean') appState.assetsOk = s.assetsOk;
  if (Array.isArray(s.accounts)) accounts = s.accounts;
  if (s.stats) appState.stats = s.stats;
  if (Array.isArray(s.voices) && s.voices.length) {
    appVoices = s.voices;
    if (!findVoice(createState.voiceId)) createState.voiceId = (voiceList()[0] || {}).id || DEFAULT_VOICE_ID;
    renderVoices();
  }
  const namedVoice = findVoice(s.defaultVoice || s.voice);
  if (namedVoice) { createState.voiceId = namedVoice.id; renderVoices(); updateSummary(); }
  if (Array.isArray(s.styles)) mergeStyles(s.styles);
  if (s.settings) settings = Object.assign({}, settings, s.settings);
}
function mergeStyles(list) {
  list.forEach((incoming) => {
    if (!incoming || !incoming.slug) return;
    const cur = styleBySlug(incoming.slug);
    // A relative 'assets/...' path arriving from the bridge is re-based onto
    // ASSETS_BASE too; with base '' assetUrl returns it unchanged.
    const rebased = (p) => (typeof p === 'string' && p.startsWith('assets/')) ? assetUrl(p.slice('assets/'.length)) : p;
    const normalized = {
      slug: incoming.slug,
      name: incoming.name || (cur ? cur.name : incoming.slug),
      status: normStatus(incoming.status),
      image: rebased(incoming.image) || (cur ? cur.image : assetUrl('styles/' + incoming.slug + '.jpg')),
      preview: rebased(incoming.preview) || (cur ? cur.preview : assetUrl('previews/' + incoming.slug + '.mp4')),
      poster: rebased(incoming.poster) || (cur ? cur.poster : posterOf(incoming.slug))
    };
    if (cur) Object.assign(cur, normalized); else styles.push(normalized);
  });
  styles.sort((a, b) => {
    const ia = STYLE_DEFS.findIndex(([d]) => d === a.slug);
    const ib = STYLE_DEFS.findIndex(([d]) => d === b.slug);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}
function renderStyleSurfaces() {
  renderDashboard();
  renderCreateStyles();
  renderGallery();
  renderSetupPanel();
  renderSettings();
}
async function refreshStyles() {
  if (typeof api.skillsList === 'function') {
    try { const list = await api.skillsList(); if (Array.isArray(list)) mergeStyles(list); } catch (e) {}
  }
  renderStyleSurfaces();
}
let accountsRefreshTimer = null;
function refreshAccountsSoon() {
  if (accountsRefreshTimer) return;
  accountsRefreshTimer = setTimeout(() => { accountsRefreshTimer = null; refreshAccounts(); }, 400);
}
async function refreshAccounts() {
  if (typeof api.accountsList === 'function') {
    try { const list = await api.accountsList(); if (Array.isArray(list)) accounts = list; } catch (e) { toastLoadError(); }
  }
  try { applyState(await api.getState()); } catch (e) { toastLoadError(); }
  renderConnection(); renderAccounts(); renderDashboard(); renderSettings(); updateCreateGate();
}
async function refreshState() {
  try { applyState(await api.getState()); } catch (e) {}
  renderConnection(); renderAccounts(); renderSettings();
  await refreshStyles();
}
async function refreshJobs() {
  try { jobs = (await api.listJobs()) || []; } catch (e) { toastLoadError(); }
  renderJobs(); renderDashboard();
}
async function refreshVideos() {
  videosShown = 60;
  try { videos = (await api.listVideos()) || []; } catch (e) { toastLoadError(); }
  renderLibrary(); renderDashboard();
}
function upsertJob(job) {
  const i = jobs.findIndex((j) => j.id === job.id);
  if (i >= 0) jobs[i] = Object.assign({}, jobs[i], job); else jobs.unshift(job);
}

/* ---------------- events ---------------- */
function wireEvents() {
  document.addEventListener('error', (e) => { const t = e.target; if (t && t.classList && (t.classList.contains('jobThumbImg') || t.classList.contains('scardImg') || t.classList.contains('scardBg'))) { t.style.display = 'none'; if (t.classList.contains('scardImg') || t.classList.contains('scardBg')) { const m = t.closest && t.closest('.scardMedia'); if (m) m.classList.add('noimg'); } } }, true);
  const lmBtn = $('loadMoreVideos'); if (lmBtn) lmBtn.addEventListener('click', () => { videosShown += 60; renderLibrary(); });
  const updCheckBtn = $('updCheckBtn'); if (updCheckBtn) updCheckBtn.addEventListener('click', () => { checkForUpdates(); });
  const updActionBtn = $('updActionBtn'); if (updActionBtn) updActionBtn.addEventListener('click', async () => {
    if (updateBusy || !updateStatus) return;
    if (updateStatus.state === 'available' && typeof api.updatesDownload === 'function') {
      updateBusy = true; renderUpdates();
      try { const r = await api.updatesDownload(); if (r && r.ok === false) toast(r.error || 'The update could not be downloaded.', true); }
      catch (e) { toast('The update could not be downloaded.', true); }
      updateBusy = false; renderUpdates();
    } else if (updateStatus.state === 'downloaded' && typeof api.updatesInstall === 'function') {
      updateBusy = true; renderUpdates();
      try { const r = await api.updatesInstall(); if (r && r.ok === false) { toast(r.error || 'The update could not be installed.', true); updateBusy = false; renderUpdates(); } }
      catch (e) { toast('The update could not be installed.', true); updateBusy = false; renderUpdates(); }
    }
  });
  $$('#nav button').forEach((b) => b.addEventListener('click', () => go(b.getAttribute('data-s'))));

  /* Delegated clicks for dynamically rendered lists/grids (their DOM is
     rebuilt or synced on updates, so listeners live on the containers). */
  $('styleGrid').addEventListener('click', (e) => {
    if (e.target.closest('[data-auto]')) { toggleAuto(); return; }
    const b = e.target.closest('[data-style]');
    if (b) toggleStyle(b.getAttribute('data-style'));
  });
  // Create wizard: Next validates the step being left, Back never does,
  // and stepper buttons jump backwards freely / forwards only past
  // steps that validate.
  $('wizNext').addEventListener('click', () => {
    if (!stepOk(createStep)) { toast(stepFailMsg(createStep), true); return; }
    showStep(createStep + 1);
  });
  $('wizBack').addEventListener('click', () => showStep(createStep - 1));
  $('wizSteps').addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    const n = parseInt(b.getAttribute('data-step'), 10);
    if (n === createStep) return;
    if (n < createStep) { showStep(n); return; }
    for (let s = createStep; s < n; s++) {
      if (!stepOk(s)) { toast(stepFailMsg(s), true); return; }
    }
    showStep(n);
  });
  showStep(1);
  $('quickStyles').addEventListener('click', (e) => {
    const b = e.target.closest('[data-quick-style]');
    if (!b) return;
    createState.auto = false;
    createState.selected = [b.getAttribute('data-quick-style')];
    renderCreateStyles(); updateSummary(); updateCreateGate();
    go('create');
    showStep(2);
  });
  $('styleGallery').addEventListener('click', (e) => {
    const b = e.target.closest('[data-like]');
    if (!b) return;
    createState.auto = false;
    createState.selected = [b.getAttribute('data-like')];
    renderCreateStyles(); updateSummary(); updateCreateGate();
    go('create');
  });
  $('videoGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-video]');
    if (!b) return;
    const v = videos.find((x) => x.id === b.getAttribute('data-video'));
    if (v) openWatch(v);
  });
  $('dashLatestGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dash-video]');
    if (!b) return;
    const v = videos.find((x) => x.id === b.getAttribute('data-dash-video'));
    if (v) openWatch(v);
  });
  $('dashActiveJobs').addEventListener('click', (e) => {
    if (e.target.closest('[data-dash-create]')) go('create');
  });
  $('acctStrip').addEventListener('click', (e) => {
    if (e.target.closest('#addAccountBtn')) go('connect');
  });
  $('accountList').addEventListener('click', async (e) => {
    const chk = e.target.closest('[data-check-acct]');
    if (chk) {
      chk.disabled = true;
      try { if (typeof api.accountsCheck === 'function') await api.accountsCheck(chk.getAttribute('data-check-acct')); } catch (err) {}
      await refreshAccounts();
      return;
    }
    const rem = e.target.closest('[data-remove-acct]');
    if (rem) {
      rem.disabled = true;
      try { await api.accountsRemove(rem.getAttribute('data-remove-acct')); } catch (err) {}
      await refreshAccounts();
    }
  });
  $('setupPanelBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-setup-retry]');
    if (!b) return;
    b.disabled = true;
    try { if (typeof api.skillsSetup === 'function') await api.skillsSetup({ accountId: b.getAttribute('data-setup-retry') }); } catch (err) {}
    await refreshAccounts();
  });
  $('jobList').addEventListener('click', async (e) => {
    const cancel = e.target.closest('[data-cancel]');
    if (cancel) {
      cancel.disabled = true;
      try { await api.cancelJob(cancel.getAttribute('data-cancel')); } catch (err) { toast('Could not cancel this job — please try again.', true); }
      await refreshJobs();
      return;
    }
    const retry = e.target.closest('[data-retry]');
    if (retry) {
      retry.disabled = true;
      try {
        if (typeof api.jobsRetry === 'function') {
          const fresh = await api.jobsRetry(retry.getAttribute('data-retry'));
          if (fresh && fresh.id) upsertJob(fresh);
        }
      } catch (err) {}
      await refreshJobs();
      return;
    }
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      remove.disabled = true;
      try { if (typeof api.jobsRemove === 'function') await api.jobsRemove(remove.getAttribute('data-remove')); } catch (err) {}
      await refreshJobs();
      return;
    }
    if (e.target.closest('[data-reconnect]')) { go('connect'); return; }
    const watch = e.target.closest('[data-watch-video]');
    if (watch) {
      await refreshVideos();
      const v = videos.find((x) => x.id === watch.getAttribute('data-watch-video'));
      if (v) openWatch(v);
    }
  });
  $('newVideoBtn').addEventListener('click', () => go('create'));
  $('emptyCreateBtn').addEventListener('click', () => go('create'));
  $('manageConnBtn').addEventListener('click', () => go('connect'));
  $('backToLibraryBtn').addEventListener('click', () => go('library'));

  // Connect — each action ADDS an account
  $('loginBtn').addEventListener('click', async () => {
    if (loginWaiting) return;
    loginWaiting = true;
    setTimeout(() => { if (loginWaiting) { loginWaiting = false; renderConnection(); refreshAccounts(); } }, 10.5 * 60 * 1000);
    $('loginMsg').textContent = 'A window has opened — log in there. The new account appears here automatically, and all its styles set up right after.';
    $('loginMsg').className = 'small';
    renderConnection();
    try { await api.accountsConnectLogin(); } catch (e) {
      loginWaiting = false;
      $('loginMsg').textContent = 'The login window could not be opened — please try again.';
      $('loginMsg').className = 'small msg-err';
      renderConnection();
    }
  });
  $('cookieBtn').addEventListener('click', async () => {
    const box = $('cookieText');
    const text = box.value;
    box.value = ''; // never keep or re-show cookie text after submit
    const msg = $('cookieMsg');
    if (!text.trim()) { msg.textContent = 'Please paste your cookies first.'; msg.className = 'small msg-err'; return; }
    msg.textContent = 'Adding your account…'; msg.className = 'small';
    try {
      const res = await api.accountsConnectCookies(text);
      if (res && res.ok) {
        msg.textContent = 'Account added and connected. All 15 styles are setting up now, one after another.';
        msg.className = 'small msg-ok';
        await refreshAccounts();
        await refreshStyles();
      } else {
        msg.textContent = (res && res.error) ? res.error : 'Those cookies did not work — please check them and try again.';
        msg.className = 'small msg-err';
      }
    } catch (e) {
      msg.textContent = 'Those cookies did not work — please check them and try again.';
      msg.className = 'small msg-err';
    }
  });

  // Create
  $$('.tab').forEach((b) => b.addEventListener('click', () => {
    createState.mode = b.getAttribute('data-tab');
    $$('.tab').forEach((x) => x.classList.toggle('active', x === b));
    $('tab-title').style.display = createState.mode === 'title' ? '' : 'none';
    $('tab-script').style.display = createState.mode === 'script' ? '' : 'none';
    updateSummary();
    updateCreateGate();
  }));
  $('titleInput').addEventListener('input', updateCreateGate);
  $('ideaInput').addEventListener('input', updateCreateGate);
  $('scriptInput').addEventListener('input', updateCreateGate);
  // Format segmented control
  $('formatSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fmt]');
    if (!b) return;
    createState.format = b.getAttribute('data-fmt');
    renderFormatDur();
    updateSummary();
  });
  // Duration chips + custom minutes
  $('durationChips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-dur]');
    if (!b) return;
    const v = b.getAttribute('data-dur');
    if (v === 'custom') {
      createState.durationCustom = true;
      createState.durationSec = createState.customMinutes * 60;
      const inp = $('customDurInput');
      if (inp) { inp.focus(); inp.select(); }
    } else {
      createState.durationCustom = false;
      createState.durationSec = parseInt(v, 10) || 120;
    }
    renderFormatDur();
    updateSummary();
  });
  $('customDurInput').addEventListener('input', () => {
    const m = parseInt($('customDurInput').value, 10);
    if (!isFinite(m)) return;
    createState.customMinutes = Math.max(1, Math.min(30, m));
    if (createState.durationCustom) {
      createState.durationSec = createState.customMinutes * 60;
      updateSummary();
    }
  });
  $('customDurInput').addEventListener('change', () => {
    $('customDurInput').value = createState.customMinutes;
    renderFormatDur();
  });
  // Voice selector: row click selects, round button plays/stops the preview
  $('voiceList').addEventListener('click', (e) => {
    const play = e.target.closest('[data-vplay]');
    if (play) {
      e.stopPropagation();
      toggleVoicePlay(play.getAttribute('data-vplay'));
      return;
    }
    const row = e.target.closest('[data-voice]');
    if (row) selectVoice(row.getAttribute('data-voice'));
  });
  $('voiceList').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('[data-voice]');
    if (row && !e.target.closest('[data-vplay]')) { e.preventDefault(); selectVoice(row.getAttribute('data-voice')); }
  });
  const vAudio = $('voiceAudio');
  if (vAudio) {
    ['play', 'pause', 'ended', 'error'].forEach((evt) => vAudio.addEventListener(evt, () => {
      if (evt === 'ended' || evt === 'error') playingVoiceId = null;
      updateVoiceIcons();
    }));
  }
  $('genBtn').addEventListener('click', async () => {
    if ($('genBtn').disabled) return;
    const payload = {
      styles: createState.selected.slice(),
      auto: createState.auto,
      mode: createState.mode,
      title: createState.mode === 'title' ? $('titleInput').value.trim() : '',
      idea: createState.mode === 'title' ? $('ideaInput').value.trim() : '',
      script: createState.mode === 'script' ? $('scriptInput').value.trim() : '',
      voice: selectedVoiceName(),
      format: createState.format,
      durationSec: createState.durationSec,
      durationLabel: durationLabelFor(createState.durationSec)
    };
    const btn = $('genBtn');
    btn.disabled = true; btn.textContent = 'Starting…';
    try {
      const job = await api.createJob(payload);
      if (job && job.id) {
        upsertJob(job);
        await refreshJobs();
        go('jobs');
      } else {
        const hint = $('genHint');
        hint.textContent = (job && job.error) ? job.error : 'Your video could not be started — please try again.';
        hint.className = 'small msg-err';
      }
    } catch (e) {
      const hint = $('genHint');
      hint.textContent = 'Your video could not be started — please try again.';
      hint.className = 'small msg-err';
    } finally {
      btn.textContent = 'Generate Video';
      updateCreateGate();
    }
  });

  // Settings — re-run setup on all accounts
  $('rerunSetupBtn').addEventListener('click', async () => {
    const btn = $('rerunSetupBtn');
    const msg = $('rerunSetupMsg');
    if (!anyConnected()) { msg.textContent = 'Connect a Muse account first.'; msg.className = 'small msg-err'; return; }
    btn.disabled = true;
    msg.textContent = 'Setting up styles on your accounts…'; msg.className = 'small';
    try {
      if (typeof api.skillsSetup === 'function') await api.skillsSetup();
      await refreshAccounts();
      await refreshStyles();
      msg.textContent = 'Done — ' + maxStylesReady() + ' of ' + TOTAL_STYLES + ' styles ready.';
      msg.className = 'small msg-ok';
    } catch (e) {
      msg.textContent = 'Setup could not finish — please try again.';
      msg.className = 'small msg-err';
    } finally {
      btn.disabled = false;
    }
  });

  // Watch
  $('watchDownloadBtn').addEventListener('click', async () => { if (currentVideo) { try { const res = await api.downloadVideo(currentVideo.id); if (res && res.ok === false && !res.canceled) toast(res.error || 'Download failed', true); else if (res && res.ok) toast('Video saved'); } catch (e) { toast('Download failed', true); } } });
  $('watchFolderBtn').addEventListener('click', async () => { if (currentVideo) { try { await api.openVideoFolder(currentVideo.id); } catch (e) { toast('Could not open the folder — please try again.', true); } } });
  $('watchSimilarBtn').addEventListener('click', () => {
    if (!currentVideo) return;
    const job = jobs.find((j) => j.id === currentVideo.jobId);
    const src = job || currentVideo;
    createState.mode = (src.mode || src.inputType) === 'script' ? 'script' : 'title';
    if (createState.mode === 'script') $('scriptInput').value = src.script || src.text || '';
    else { $('titleInput').value = src.titleText || src.title || src.text || ''; $('ideaInput').value = src.idea || ''; }
    if (src.voice) { const v = findVoice(src.voice); if (v) createState.voiceId = v.id; }
    if (src.format && ['9:16', '16:9', '1:1'].indexOf(src.format) >= 0) createState.format = src.format;
    if (src.durationSec) {
      const presets = [30, 60, 120, 180, 300, 600];
      if (presets.indexOf(src.durationSec) >= 0) { createState.durationCustom = false; createState.durationSec = src.durationSec; }
      else if (src.durationSec % 60 === 0 && src.durationSec / 60 >= 1 && src.durationSec / 60 <= 30) {
        createState.durationCustom = true;
        createState.customMinutes = src.durationSec / 60;
        createState.durationSec = src.durationSec;
      }
    }
    if (src.auto) { createState.auto = true; createState.selected = []; }
    else {
      createState.auto = false;
      createState.selected = slugsOf(src);
      if (!createState.selected.length) createState.selected = ['sketch-explainer'];
    }
    $$('.tab').forEach((x) => x.classList.toggle('active', x.getAttribute('data-tab') === createState.mode));
    $('tab-title').style.display = createState.mode === 'title' ? '' : 'none';
    $('tab-script').style.display = createState.mode === 'script' ? '' : 'none';
    renderVoices();
    renderFormatDur();
    renderCreateStyles();
    updateSummary();
    updateCreateGate();
    go('create');
  });
  $('watchDeleteBtn').addEventListener('click', () => { $('deleteConfirm').style.display = ''; $('watchDeleteBtn').style.display = 'none'; });
  $('deleteNoBtn').addEventListener('click', () => { $('deleteConfirm').style.display = 'none'; $('watchDeleteBtn').style.display = ''; });
  $('deleteYesBtn').addEventListener('click', async () => {
    if (!currentVideo) return;
    try { await api.deleteVideo(currentVideo.id); toast('Video deleted'); } catch (e) { toast('Could not delete this video — please try again.', true); }
    currentVideo = null;
    const wv = $('watchVideo'); wv.removeAttribute('src'); try { wv.load(); } catch (e) {}
    await refreshVideos();
    await refreshState();
    go('library');
  });

  // Settings toggles
  $$('[data-setting]').forEach((sw) => {
    const toggle = async () => {
      const key = sw.getAttribute('data-setting');
      const next = !settings[key];
      settings[key] = next;
      sw.classList.toggle('on', next);
      try { const saved = await api.saveSettings({ [key]: next }); if (saved) settings = Object.assign({}, settings, saved); } catch (e) {}
      renderSettings();
    };
    sw.addEventListener('click', toggle);
    sw.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  });
  $$('#appearanceSeg button').forEach((b) => b.addEventListener('click', async () => {
    settings.appearance = b.getAttribute('data-val');
    applyAppearance();
    try { const saved = await api.saveSettings({ appearance: settings.appearance }); if (saved) settings = Object.assign({}, settings, saved); } catch (e) {}
    applyAppearance();
  }));
}

/* ---------------- subscriptions & boot ---------------- */
function subscribe() {
  if (typeof api.onJobUpdate === 'function') {
    api.onJobUpdate((job) => {
      if (!job || !job.id) return;
      upsertJob(job);
      scheduleRenderJobs();
      if (job.status === 'done') announce('Video finished: ' + (job.title || 'Your video'));
      if (job.status === 'failed') announce('A video failed: ' + (job.title || ''));
      if (job.status === 'needs_login') announce('An account needs you to sign in again.');
      if (job.status === 'done') {
        // The finished video must simply appear — in My Videos and in the
        // Dashboard's Latest videos — with no manual refresh, wherever the
        // user is sitting. Fetch now, and once more shortly after in case
        // the video record lands a beat behind the job update.
        refreshVideos();
        setTimeout(() => { refreshVideos(); }, 1500);
        refreshAccounts();
      }
      if (job.status === 'needs_login') { refreshAccounts(); }
    });
  }
  if (typeof api.onStatus === 'function') {
    api.onStatus((status) => {
      applyState(status);
      renderConnection(); renderAccounts(); renderSettings(); renderDashboard();
      refreshStyles();
      updateCreateGate();
    });
  }
  if (typeof api.onLoginFinished === 'function') {
    api.onLoginFinished((evt) => {
      loginWaiting = false;
      const connected = !!(evt && (evt.connected || evt.ok));
      if (!connected) { $('loginMsg').textContent = 'Sign-in was not completed. You can try again any time.'; $('loginMsg').className = 'small msg-err'; }
      renderConnection();
      refreshAccounts();
    });
  }
  if (typeof api.onUpdatesStatus === 'function') {
    api.onUpdatesStatus((status) => {
      if (!status) return;
      updateStatus = status;
      renderUpdates();
    });
  }
  if (typeof api.onSkillsProgress === 'function') {
    api.onSkillsProgress((evt) => {
      if (!evt || !evt.slug) return;
      if (evt.accountId) setupFocusAccountId = evt.accountId;
      const before = styles.map((x) => normStatus(x.status)).join(',');
      const s = styleBySlug(evt.slug);
      if (s && evt.status) {
        const st = normStatus(evt.status);
        if (st === 'ready') s.status = 'ready';
        else if (st === 'setting' && normStatus(s.status) !== 'ready') s.status = 'setting';
        else if (st === 'failed' && normStatus(s.status) !== 'ready') s.status = 'failed';
      }
      const after = styles.map((x) => normStatus(x.status)).join(',');
      if (before !== after) renderStyleSurfaces();
      renderConnection();
      refreshAccountsSoon();
    });
  }
}

(async function init() {
  wireEvents();
  subscribe();
  // Asset files sit next to the packaged app, not inside it — learn their
  // base URL BEFORE the first render that shows a poster, preview or voice
  // sample. '' in dev / browser-preview (mock bridge), where the plain
  // relative 'assets/...' paths apply and nothing changes.
  if (typeof api.getAssetsBase === 'function') {
    try { ASSETS_BASE = (await api.getAssetsBase()) || ''; } catch (e) { ASSETS_BASE = ''; }
  }
  if (ASSETS_BASE) {
    // The initial styles state was built at script-load time, when the base
    // was not known yet — rebuild its asset fields against the real base.
    styles.forEach((s) => {
      s.image = assetUrl('styles/' + s.slug + '.jpg');
      s.preview = assetUrl('previews/' + s.slug + '.mp4');
      s.poster = posterOf(s.slug);
    });
  }
  try { applyState(await api.getState()); } catch (e) {}
  if (!appState.settingsLoaded) {
    try { const s = await api.getSettings(); if (s) settings = Object.assign({}, settings, s); } catch (e) {}
  }
  applyAppearance();
  renderSettings();
  renderUpdates();
  renderConnection();
  renderAccounts();
  renderVoices();
  renderFormatDur();
  await refreshStyles();
  await refreshJobs();
  await refreshVideos();
  updateSummary();
  updateCreateGate();
  go('dashboard');
})();
