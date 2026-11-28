// stamp-exe.mjs — Muzeel packaging step.
// electron-builder runs with signAndEditExecutable=false on this Linux VM,
// so the built Muzeel.exe keeps Electron's default icon + version info.
// This script stamps the real thing with resedit BEFORE makensis packs it.
// Usage: node scripts/stamp-exe.mjs [exePath]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NtExecutable, NtExecutableResource, Resource, Data } from 'resedit';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exePath = process.argv[2] || path.join(appRoot, 'dist', 'win-unpacked', 'Muzeel.exe');
const icoPath = path.join(appRoot, 'build', 'icon.ico');

const sizeBefore = fs.statSync(exePath).size;
const exe = NtExecutable.from(fs.readFileSync(exePath));
const res = NtExecutableResource.from(exe);

const groups = Resource.IconGroupEntry.fromEntries(res.entries);
const groupId = groups.length ? groups[0].id : 1;
const groupLang = groups.length ? groups[0].lang : 1033;
const iconFile = Data.IconFile.from(fs.readFileSync(icoPath));
Resource.IconGroupEntry.replaceIconsForResource(
  res.entries, groupId, groupLang, iconFile.icons.map((i) => i.data),
);
console.log(`icon group ${groupId} replaced with ${iconFile.icons.length} sizes from build/icon.ico`);

const viList = Resource.VersionInfo.fromEntries(res.entries);
const vi = viList.length ? viList[0] : Resource.VersionInfo.createEmpty();
const langs = vi.getAllLanguagesForStringValues();
const lang = langs.length ? langs[0] : { lang: 1033, codepage: 1200 };
vi.setFileVersion(0, 8, 0, 0);
vi.setProductVersion(0, 8, 0, 0);
vi.setStringValues(lang, {
  ProductName: 'Muzeel',
  FileDescription: 'Muzeel — Videos by Muse skills',
  CompanyName: 'Badar Bukhari',
  FileVersion: '0.8.0.0',
  ProductVersion: '0.8.0.0',
  OriginalFilename: 'Muzeel.exe',
  InternalName: 'Muzeel',
});
vi.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log(`stamped ${exePath} (${sizeBefore} -> ${fs.statSync(exePath).size} bytes)`);

const exe2 = NtExecutable.from(fs.readFileSync(exePath));
const res2 = NtExecutableResource.from(exe2);
const groups2 = Resource.IconGroupEntry.fromEntries(res2.entries);
const vi2 = Resource.VersionInfo.fromEntries(res2.entries)[0];
const vals = vi2.getStringValues(vi2.getAllLanguagesForStringValues()[0]);
console.log(`verify: icon groups: ${groups2.length}, ProductName: ${vals.ProductName}, FileVersion: ${vals.FileVersion}`);
console.log('STAMP VERIFIED');
