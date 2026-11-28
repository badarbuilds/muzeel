# Muzeel update system (v0.8.0+)

Muzeel updates itself from this GitHub repository's **Releases**. Users
never need a fresh manual download after v0.8.0.

## How it works

- On startup (at most once every 4 hours) and whenever the user opens the
  **Updates** screen or clicks **Check for updates**, the app asks GitHub
  for the latest release of `badarbuilds/muzeel`.
- If the release tag (e.g. `v0.9.0`) is newer than the installed version,
  the Updates screen shows the new version, its release notes and a
  **Download update** button, and a red dot appears on the Updates menu.
- Download streams the installer with a progress bar. If the release notes
  contain a `SHA256: <hash>` line, the downloaded file is verified against
  it and deleted on mismatch.
- **Install update & restart** closes Muzeel and runs the installer
  silently over the existing installation. User data (accounts, jobs,
  videos, settings) lives outside the program folder and is untouched.

## How to publish an update (for the maintainer)

1. Bump `"version"` in `package.json` (and the matching strings in
   `scripts/installer.nsi` and `scripts/stamp-exe.mjs`).
2. Build the installer:
   ```bash
   npm install
   npx electron-builder --win dir
   node scripts/stamp-exe.mjs
   makensis scripts/installer.nsi        # or: npm run dist on Windows
   # -> dist/Muzeel-Setup-<version>.exe
   ```
3. Compute the installer's SHA-256 (`sha256sum` / `Get-FileHash`).
4. On GitHub: **Releases → Draft a new release**, tag `v<version>`
   (e.g. `v0.9.0`), title `Muzeel <version>`, write the changelog in the
   notes and add a line `SHA256: <hash>` at the end. Attach
   `Muzeel-Setup-<version>.exe`. Publish.
5. Done — every installed copy offers the update on its next check.

Notes: the tag must be the version with a leading `v`; the attached file
name must start with `Muzeel-Setup-` and end in `.exe` for the app to pick
it up. A repo with no releases simply reads as "up to date".
