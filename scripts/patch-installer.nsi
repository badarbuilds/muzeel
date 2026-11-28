; Muzeel patch installer — ships ONLY the new app.asar (the app's code).
; Heavy, rarely-changing content (Electron runtime, style assets in
; resources\assets, playwright-core in resources\pw-core) is untouched,
; so a patch is ~1-2 MB instead of the ~95 MB full installer.
;
; Valid ONLY for updating an existing Muzeel 0.9.2+ install (the first
; version with the split layout). The app's own updater quits Muzeel
; before running this silently (/S). Build with the Linux makensis:
;   makensis scripts/patch-installer.nsi   ->  dist\Muzeel-Patch-<ver>.exe
; Bump the version strings below together with package.json per release.
Unicode true
SetCompressor lzma
SetCompressorDictSize 32

!include "MUI2.nsh"

Name "Muzeel Update"
Caption "Muzeel 0.9.2 Update"
OutFile "..\dist\Muzeel-Patch-0.9.2.exe"
InstallDir "$LOCALAPPDATA\Programs\Muzeel"
InstallDirRegKey HKCU "Software\Muzeel" "InstallDir"
RequestExecutionLevel user
BrandingText "Muzeel 0.9.2 — Developed by Badar Bukhari"

!define MUI_ICON "..\build\icon.ico"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "MuzeelUpdate" SecMain
  SetOutPath "$INSTDIR\resources"
  SetOverwrite on
  File "..\dist\win-unpacked\resources\app.asar"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "DisplayName" "Muzeel 0.9.2"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "DisplayVersion" "0.9.2"
SectionEnd
