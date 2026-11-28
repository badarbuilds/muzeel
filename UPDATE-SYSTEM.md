# Muzeel update system (v0.8.0+, patch updates from v0.9.0)

Muzeel updates itself from this GitHub repository's **Releases**. Users
never need a fresh manual download after installing once.

## Two kinds of update

- **Quick patch (~1–2 MB)** — the normal case. Since v0.9.0 the app's own
  code lives in one small file, `resources/app.asar`; everything heavy and
  rarely-changing (Electron runtime, style assets in `resources/assets`,
  the playwright library in `resources/pw-core`) sits outside it. A patch
  release ships a tiny installer that replaces only `app.asar`.
- **Full update (~95 MB)** — only when the framework itself changes
  (Electron version, native parts, the asset library). The updater falls
  back to the full installer automatically when a release has no patch.

## How it works

- On startup (at most once every 4 hours) and whenever the user opens the
  **Updates** screen or clicks **Check for updates**, the app asks GitHub
  for the latest release of `badarbuilds/muzeel`.
- If the release tag (e.g. `v0.9.1`) is newer than the installed version,
  the Updates screen shows the new version, its notes and a download
  button ("Download quick update" for a patch), and a red dot appears on
  the Updates menu. The patch asset is preferred when both are attached.
- Downloads stream with a progress bar and are checksum-verified when the
  release notes carry the matching hash line (see below); a mismatch
  deletes the file.
- **Install update & restart** closes Muzeel and runs the installer
  silently over the existing installation. User data (accounts, jobs,
  videos, settings) lives outside the program folder and is untouched.
- Patch updates only apply to **v0.9.0 and later** installs (the first
  split-layout version). Users on v0.7/v0.8 need one last full install.

## How to publish an update (maintainer)

1. Bump `"version"` in `package.json` and the matching strings in
   `scripts/installer.nsi`, `scripts/patch-installer.nsi` and
   `scripts/stamp-exe.mjs`.
2. Build:
   ```bash
   npm install
   npx electron-builder --win dir
   node scripts/stamp-exe.mjs
   makensis scripts/installer.nsi        # full:  dist/Muzeel-Setup-<ver>.exe
   makensis scripts/patch-installer.nsi  # patch: dist/Muzeel-Patch-<ver>.exe
   ```
   (On Windows, `npm run dist` also produces the full installer.)
3. Hash both installers (SHA-256).
4. GitHub → **Releases → Draft a new release**: tag `v<version>`, title
   `Muzeel <version>`, changelog in the notes, and these two lines at the
   end of the notes:
   ```
   PATCH_SHA256: <patch installer hash>
   SHA256: <full installer hash>
   ```
   Attach **both** installers (attach only the full one for a framework
   update). Publish.
5. Done — installed copies offer the update on their next check; 0.9.0+
   copies take the small patch automatically.

Rules that make it work: the tag is the version with a leading `v`;
installer names must be `Muzeel-Setup-*.exe` / `Muzeel-Patch-*.exe`;
a repo with no releases simply reads as "up to date".
