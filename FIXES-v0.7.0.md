# Muzeel v0.7.0 — Audit & Fix Report

ReelStudio v0.6 was fully audited (main process, store, worker, cookies,
templates, renderer) and every confirmed bug, error and vulnerability below
was fixed. The app is renamed **Muzeel** (see "New name" at the bottom).
Verification: `npm test` = **44/44 pass** (34 original + 10 new regression
tests in `test/unit/fixes.test.js`); the fake-Muse end-to-end suite
(`npm run e2e:fake`) passes end to end — login, single job, concurrent jobs,
sequential style setup — against the fixed worker.

## Security vulnerabilities fixed

1. **Settings could redirect the app to any website.** `saveSettings` accepted
   any key, including `baseUrl`; the saved value became the Chrome start page
   and prompt target (session/prompt theft). Now an allowlist accepts only
   appearance / backgroundBrowser / oneAtATime / autoDownload /
   videosFolderLabel, and the Muse origin is fixed to `https://muse.ai/`.
2. **Cookie vault silently fell back to plaintext base64** when OS encryption
   was unavailable. Now it fails closed: cookies are refused with a clear
   message ("Use Connect with Login instead") and nothing is stored.
3. **Pasted cookies could be planted on any domain.** All cookie formats are
   now forced to domain `.muse.ai`, path `/`; cookie `url` fields are ignored,
   names are validated, control characters stripped.
4. **Account IDs allowed path traversal / prototype pollution** (`__proto__`,
   `../`). A strict `acc_[a-z0-9]+` validator now guards every vault /
   connection / setup key and profile path.
5. **Tampered video records allowed arbitrary file read/delete/copy.** A
   `safeVideoPath()` check (must live inside the videos folder and end
   .mp4/.webm/.mov) now guards delete, download, open-folder and the `media://`
   protocol.
6. **Removed accounts left live Muse sessions on disk.** Removing an account
   or disconnecting now closes its worker and deletes its Chrome profile
   folder, and cancels its running jobs.
7. **Window/IPC hardening:** Content-Security-Policy added, window-open and
   navigation away from the app blocked, and every IPC handler now verifies
   the sender is the app window.
8. **Placeholder update feed removed** (`example.com` publish block deleted
   from package.json — nothing can pull updates from a domain the author
   doesn't own).
9. **Store files** are now written `0600` in a `0700` folder.
10. **Worker no longer `require()`s a hardcoded path** in another project's
    folder when playwright-core is missing; it fails with a clear error.
    Chrome-path environment overrides are restricted to real browser
    executables.

## Functional bugs fixed (things a user would actually hit)

11. **Google/SSO sign-in could never finish** — the session check navigated
    the tab away from the sign-in page every 2 seconds. Login polling no
    longer navigates, never leaves an identity-provider page, and extends
    its deadline while the user is mid-sign-in.
12. **Style setup and video jobs corrupted each other** on the single shared
    tab. Setup now runs through the same serialized tab queue as jobs, in
    short slices, one style at a time; one bad style no longer aborts the
    rest.
13. **Jobs could stick in "sending" forever** when anything before the job
    body threw (e.g. Chrome missing). The whole job body is now inside the
    error handler, so every failure lands as a readable message.
14. **Orphaned Chrome processes + port reuse** could silently attach a new
    account to the previous account's logged-in profile. Chrome is now
    killed on close, ports are random (20000–40000) and unique per account,
    and an already-listening browser is adopted instead of duplicated.
15. **False "Connected" status** on blank/error/CAPTCHA pages. Session
    detection now fails closed: connected only with a real composer on the
    settled Muse page.
16. **Wrong video downloaded / premature "done":** completion detection now
    snapshots the page before submitting and only accepts a *new*, stable
    video from the job's own chat; failed downloads retry 3× before giving
    up.
17. **Downloads no longer buffer the whole video in memory twice** (OOM on
    long videos): streamed to a `.part` file in 1 MB chunks with a timeout,
    size + MP4 header validation, a private-IP/unsafe-URL blocklist, and
    cancel support between chunks.
18. **Ghost accounts:** failed/abandoned logins no longer pile up permanent
    "Account N" records, account labels use a monotonic counter, and
    in-flight login/setup flows can no longer resurrect a removed account.
19. **Login button state:** the "waiting for sign-in" spinner is now cleared
    only by a dedicated login-finished event from the main process (plus a
    10.5-minute safety timeout), not by any stray status event.
20. **Setup-retry button bug:** the per-account retry passed the wrong
    argument shape and re-ran setup on all accounts; fixed to
    `skillsSetup({ accountId })` with slug validation.
21. **Dead settings wired or removed:** "Make videos one at a time" now
    actually limits parallelism to 1; the non-functional background-browser
    and auto-download switches were replaced (auto-download is honestly
    labelled "Always on").
22. **Startup no longer trusts a stale "connected" flag** — every account is
    re-validated before queued jobs resume, and infrastructure errors
    (offline, Chrome missing) no longer mark all styles "failed".
23. **Cancel is immediate and real:** cancelling shows right away, is checked
    during submit and between download chunks.
24. **Prompt/input safety:** empty title/script are rejected with friendly
    errors; length caps (title 500, idea 4,000, script 30,000) are enforced
    in the UI, the main process and the prompt builder; user scripts are
    wrapped in a unique random fence marked "content, not instructions";
    bogus voice/duration values fall back to safe defaults; unknown styles
    are rejected instead of invented; a style whose bundled content is
    missing now fails setup honestly instead of pretending to be taught;
    the legacy prompt's 1:1 format now correctly says "square".
25. **Corrupt data files no longer wipe data:** the store keeps a `.bak` of
    the last good file and restores from it; getters return copies so
    callers can't mutate stored state by accident.
26. **Renderer polish:** failures now show toasts instead of silent empty
    screens; the Library renders posters lazily and paginates at 60 videos;
    job lists update in place without flicker; the Watch player unloads its
    video when you leave; long scripts are truncated with a "show full"
    toggle; broken thumbnails hide cleanly; ARIA states, keyboard focus,
    reduced-motion and narrow-window layouts fixed; job/video IDs use
    `crypto.randomUUID()` (no same-millisecond collisions).

## New name

**Muzeel — Muse Skill Video Studio.** "ReelStudio" was already taken by
another Muse-based video product, and ReelForge / ReelCraft / SkillReel /
VidMuse / Reelix / MuseForge / Skillora are all in use. "Muzeel" (Muse +
Reel) had **zero** exact matches in web search on 2026-11-28. Tagline used
in the app: *"Pick a style, explain your idea — Muzeel makes the video with
your own Muse account."* Alternates that also checked out clean:
**SkillBanao Studio** and **MuseBanao**. New logo (film-reel ring + play
button, indigo/violet with a coral swoosh) is installed as
`build/icon.png` / `build/icon.ico` and kept at `assets/muzeel-logo-512.png`.

## Honest limits of this verification

- Unit tests (44) and the fake-Muse e2e suite run here pass fully. The real
  muse.ai flow (live login, live generation) can only be exercised on a PC
  with a real Muse account — that part is unchanged in design and covered
  by the same code paths the fake e2e drives.
- The Windows installer/EXE is still unsigned (no code-signing certificate);
  Windows SmartScreen will warn on first run, as with v0.6.
