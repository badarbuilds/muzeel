# Muzeel — Muse Skill Video Studio

**Pick a style, explain your idea — Muzeel makes the video with your own Muse account.**

Muzeel is a Windows desktop app (Electron). You connect your own Muse
account, pick from 15 built-in video styles, describe your topic or paste a
finished script, choose a voice and length — and Muzeel drives a dedicated
Chrome profile on muse.ai to generate the video for you, then saves it to
your Videos folder. The 15 styles install themselves into your Muse
account as skills on first connect. Up to 3 videos can generate in parallel
(or one at a time, if you prefer), across multiple Muse accounts.

> Formerly "ReelStudio". Renamed in v0.7.0 — the old name was already used
> by another Muse-based video product. See **FIXES-v0.7.0.md** for the
> full v0.7.0 audit-and-fix report (security vulnerabilities, bugs and UX
> issues found in v0.6 and corrected).

## Run from source

```bash
npm install
npm start          # launch the app
npm test           # unit tests (44)
npm run e2e:fake   # end-to-end test against a fake Muse page
```

You need Google Chrome installed (Muzeel drives it over CDP with
playwright-core) and a Muse account to connect.

## Build the Windows installer

```bash
npx electron-builder --win dir                       # unpacked build
node scripts/stamp-exe.mjs                           # stamp icon + version info
npx electron-builder --win nsis --prepackaged dist/win-unpacked
# -> dist/Muzeel-Setup-0.8.0.exe
```

## Updates

From v0.8.0 the app updates itself from this repo's GitHub Releases — see
**UPDATE-SYSTEM.md** for how it works and how to publish an update.

## Layout

- `electron/main/` — app process: window, IPC, accounts, jobs queue, storage
- `electron/worker/` — the Muse driver (Chrome/CDP), prompt templates, cookie parsing
- `electron/preload.js` — the only bridge between UI and app process
- `renderer/` — the UI (vanilla HTML/CSS/JS)
- `test/` — unit tests + fake-Muse end-to-end suite
- `CONTRACT*.md` — the design/behaviour contracts the code is built against

## Note on binary assets

The app bundles binary assets (style posters, preview clips, voice samples,
icons) under `renderer/assets/` and `build/`. This initial GitHub upload was
made through a connector that only accepts text files, so those binaries are
not in this commit yet — add them from the release ZIP (same folder layout)
or any local checkout before building.
