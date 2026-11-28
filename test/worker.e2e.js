'use strict';

// Standalone fake e2e: drives the real worker against the fake Muse page
// in a real (headless) Chrome and asserts a video file lands on disk.
// Run: node test/worker.e2e.js   ->   prints "FAKE E2E PASS"
//
// v0.5 proofs: the worker launches Chrome EXACTLY ONCE for the whole
// waitForLogin -> checkSession -> jobs -> setup sequence (the v0.4
// login/background relaunch is gone — the login window is the same
// window, moved on-screen and back over CDP); exactly ONE tab is used;
// setup runs sequentially in that tab (submit -> reply -> submit -> ...
// in the server event log); two concurrent runJob calls still both
// complete, because the monitor loop cycles between their chats while
// Muse "generates" server-side.
//
// v0.6 proof: the fake chat presents a finished job's video EXACTLY like
// the real muse.ai — a data-hatch-video-wrapper <video> element and NO
// download link anywhere — so every job below can only complete through
// the worker's video-element detection + in-page download path.

process.env.SKILLSTUDIO_HEADLESS = '1';
process.env.SKILLSTUDIO_TEST = '1';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { once } = require('events');

const { startFakeServer } = require('./fake-server');
const { MuseWorker, findChrome } = require('../electron/worker/muse-worker');
const { buildPrompt } = require('../electron/worker/templates');

async function main() {
  const chromePath = findChrome();
  assert.ok(chromePath, 'findChrome() should locate Chrome on this machine');
  console.log('chrome:', chromePath);

  const server = startFakeServer(0);
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/`;
  console.log('fake muse:', baseUrl);

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillstudio-e2e-profile-'));
  const videosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillstudio-e2e-videos-'));
  const cdpPort = 19556 + Math.floor(Math.random() * 500);

  const worker = new MuseWorker({
    profileDir,
    videosDir,
    baseUrl,
    port: cdpPort,
    chromePath,
  });

  const job = {
    id: 'e2e-job-1',
    styles: ['sketch-explainer'],
    mode: 'title',
    title: 'Why Banks Freeze Accounts Without Warning',
    voice: 'Helio — Calm Male',
  };

  const tabCount = () => (worker._context ? worker._context.pages().length : 0);
  const launchCount = () => worker._launchCount;

  try {
    // ------------------------------------------------------------------
    // v0.5: waitForLogin must exercise the window-move path (on-screen,
    // poll, back off-screen) on the worker's ONE Chrome — launched here
    // for the first time and never relaunched again below.
    const loginTicks = [];
    const login = await worker.waitForLogin({
      timeoutMs: 20000,
      onTick: (s) => loginTicks.push(s),
    });
    console.log('waitForLogin:', JSON.stringify(login), 'ticks:', loginTicks.length);
    assert.equal(login.connected, true, 'fake page should read as signed in during waitForLogin');
    assert.ok(loginTicks.length >= 1, 'waitForLogin should report ticks');
    assert.equal(launchCount(), 1, 'ONE LAUNCH: Chrome spawned exactly once for login');
    assert.equal(tabCount(), 1, 'ONE TAB: exactly one page after login');
    console.log('LOGIN (ONE CHROME) E2E PASS');

    const session = await worker.checkSession();
    console.log('checkSession:', JSON.stringify(session));
    assert.equal(session.connected, true, 'fake page should read as connected');
    assert.equal(launchCount(), 1, 'ONE LAUNCH: checkSession must not relaunch Chrome');
    assert.equal(tabCount(), 1, 'ONE TAB: exactly one page after connecting');

    const stages = [];
    const result = await worker.runJob(job, buildPrompt(job), {
      jobTimeoutMs: 60000,
      pollIntervalMs: 400,
      isCanceled: () => false,
      onProgress: (p) => stages.push(p),
    });
    console.log('stages:', stages.map((s) => `${s.status}:${s.progress}`).join(' '));
    console.log('result:', JSON.stringify(result));

    assert.ok(result.filePath, 'runJob should return a filePath');
    assert.ok(fs.existsSync(result.filePath), 'output file should exist');
    const size = fs.statSync(result.filePath).size;
    assert.ok(size > 0, 'output file should be non-empty');
    console.log('output bytes:', size);
    assert.ok(result.sourceUrl.endsWith('/fake.mp4'), 'sourceUrl should be the fake video');
    assert.ok(stages.some((s) => s.status === 'done'), 'single job should report done');
    assert.equal(launchCount(), 1, 'ONE LAUNCH: a job must not relaunch Chrome');
    assert.equal(tabCount(), 1, 'ONE TAB: still exactly one page after a job');
    console.log('SINGLE JOB E2E PASS');

    // ------------------------------------------------------------------
    // v0.4: two runJob calls CONCURRENTLY on the same worker. Submits are
    // serialized in the one tab, but both jobs are then in flight at
    // once server-side and the monitor cycles between their chats — both
    // must complete with their own correct files.
    const jobB = {
      id: 'e2e-job-2',
      styles: ['kinetic-typography'],
      mode: 'title',
      title: 'Post It Anyway',
      idea: 'A motivational push to publish the first video.',
      voice: 'Helio — Calm Male',
    };
    const jobC = {
      id: 'e2e-job-3',
      styles: ['kinetic-typography', 'data-chart'],
      mode: 'title',
      title: 'How GTA 6 Boosts the Economy',
      voice: 'Helio — Calm Male',
    };
    const stagesB = [];
    const stagesC = [];
    const jobOpts = (arr) => ({
      jobTimeoutMs: 90000,
      pollIntervalMs: 400,
      isCanceled: () => false,
      onProgress: (p) => arr.push(p),
    });
    const [resB, resC] = await Promise.all([
      worker.runJob(jobB, buildPrompt(jobB), jobOpts(stagesB)),
      worker.runJob(jobC, buildPrompt(jobC), jobOpts(stagesC)),
    ]);
    console.log('concurrent job B:', JSON.stringify(resB));
    console.log('concurrent job C:', JSON.stringify(resC));
    assert.notEqual(resB.filePath, resC.filePath, 'concurrent jobs must write distinct files');
    for (const res of [resB, resC]) {
      assert.ok(fs.existsSync(res.filePath), `concurrent output should exist: ${res.filePath}`);
      assert.equal(fs.statSync(res.filePath).size, size, 'concurrent output should be the full fake video');
      assert.ok(res.sourceUrl.endsWith('/fake.mp4'));
    }
    assert.ok(stagesB.some((s) => s.status === 'done'), 'job B should report done');
    assert.ok(stagesC.some((s) => s.status === 'done'), 'job C should report done');
    assert.equal(launchCount(), 1, 'ONE LAUNCH: concurrent jobs must not relaunch Chrome');
    assert.equal(tabCount(), 1, 'ONE TAB: still exactly one page after concurrent jobs');
    console.log('CONCURRENT JOBS E2E PASS');

    // ------------------------------------------------------------------
    // v0.4 setupSkills — SEQUENTIAL in the one tab: 3 slugs, each taught
    // in a fresh chat in the same tab, each awaited before the next
    // starts. The server event log proves the strict sequencing: every
    // reply lands before the next submit goes out (the exact opposite
    // of the v0.3 parallel batch).
    const setupMark = server.events.length;
    const setupEvents = [];
    const setup = await worker.setupSkills({
      slugs: ['sketch-explainer', 'sticky-notes', 'kinetic-typography'],
      timeoutMs: 30000,
      pollIntervalMs: 300,
      onProgress: (e) => setupEvents.push(e),
    });
    console.log('setupSkills (sequential x3):', JSON.stringify(setup));
    console.log('setup events:', JSON.stringify(setupEvents));
    assert.deepEqual(setup, {
      'sketch-explainer': 'ready',
      'sticky-notes': 'ready',
      'kinetic-typography': 'ready',
    });
    for (const slug of ['sketch-explainer', 'sticky-notes', 'kinetic-typography']) {
      const settingAt = setupEvents.findIndex((e) => e.slug === slug && e.status === 'setting');
      const readyAt = setupEvents.findIndex((e) => e.slug === slug && e.status === 'ready');
      assert.ok(settingAt !== -1, `${slug} should emit 'setting'`);
      assert.ok(readyAt > settingAt, `${slug} should emit 'ready' after 'setting'`);
    }
    const setupNet = server.events.slice(setupMark);
    const setupSubmits = setupNet.filter((e) => e.kind === 'submit' && e.type === 'setup');
    const setupReplies = setupNet.filter((e) => e.kind === 'reply' && e.type === 'setup');
    assert.equal(setupSubmits.length, 3, 'all three setups should have submitted');
    assert.equal(setupReplies.length, 3, 'all three setups should have replies');
    assert.ok(
      setupReplies[0].t <= setupSubmits[1].t,
      'SEQUENTIAL: first setup reply arrived before the second setup was submitted'
    );
    assert.ok(
      setupReplies[1].t <= setupSubmits[2].t,
      'SEQUENTIAL: second setup reply arrived before the third setup was submitted'
    );
    assert.equal(launchCount(), 1, 'ONE LAUNCH: setup must not relaunch Chrome');
    assert.equal(tabCount(), 1, 'ONE TAB: still exactly one page after setup');
    console.log('SEQUENTIAL SETUP E2E PASS');

    // Repeat call for one more slug on the same tab/profile (the lazy
    // on-demand path) still works after the sequential batch.
    const setupAgain = await worker.setupSkills({
      slugs: ['data-chart'],
      timeoutMs: 30000,
      pollIntervalMs: 300,
    });
    console.log('setupSkills (repeat, one slug):', JSON.stringify(setupAgain));
    assert.deepEqual(setupAgain, { 'data-chart': 'ready' });
    assert.equal(launchCount(), 1, 'ONE LAUNCH: Chrome was spawned exactly once across the whole run');
    assert.equal(tabCount(), 1, 'ONE TAB: exactly one page at the end of the run');
    console.log('SETUP SKILLS E2E PASS');

    console.log('FAKE E2E PASS');
  } finally {
    await worker.close().catch(() => {});
    // The worker deliberately never kills Chrome; the e2e owns the spawned
    // test browser, so clean it up here.
    const proc = worker._chromeProc;
    if (proc && proc.pid) {
      try { process.kill(-proc.pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch { /* already gone */ } }
    }
    server.close();
    fs.rmSync(profileDir, { recursive: true, force: true });
    fs.rmSync(videosDir, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('FAKE E2E FAIL:', err && err.stack ? err.stack : err);
    process.exit(1);
  }
);
