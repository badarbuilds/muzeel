; Muzeel 0.8.0 — NSIS installer script.
; electron-builder's NSIS step requires Wine on Linux, which this build
; machine does not have, so the win-unpacked payload is packaged with this
; script compiled by the Linux makensis binary (same proven ClipForge route).
Unicode true
; Non-solid lzma: /SOLID crashes this Linux makensis on large payloads.
SetCompressor lzma
SetCompressorDictSize 32

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "Muzeel"
Caption "Muzeel 0.8.0 Setup"
OutFile "..\dist\Muzeel-Setup-0.8.0.exe"
InstallDir "$LOCALAPPDATA\Programs\Muzeel"
InstallDirRegKey HKCU "Software\Muzeel" "InstallDir"
RequestExecutionLevel user
BrandingText "Muzeel 0.8.0 — Developed by Badar Bukhari"

!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"
!define MUI_FINISHPAGE_TEXT "Muzeel has been installed on your computer.$\r$\n$\r$\nDeveloped by Badar Bukhari$\r$\n$\r$\nClick Finish to close Setup."
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Muzeel" SecMain
  SetOutPath "$INSTDIR"
  File /r "..\dist\win-unpacked\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Muzeel.exe"
  WriteRegStr HKCU "Software\Muzeel" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "DisplayName" "Muzeel 0.8.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "DisplayVersion" "0.8.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "Publisher" "Badar Bukhari"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "DisplayIcon" "$INSTDIR\Muzeel.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel" "UninstallString" "$INSTDIR\Uninstall Muzeel.exe"
  CreateDirectory "$SMPROGRAMS\Muzeel"
  CreateShortcut "$SMPROGRAMS\Muzeel\Muzeel.lnk" "$INSTDIR\Muzeel.exe"
  CreateShortcut "$SMPROGRAMS\Muzeel\Uninstall.lnk" "$INSTDIR\Uninstall Muzeel.exe"
  CreateShortcut "$DESKTOP\Muzeel.lnk" "$INSTDIR\Muzeel.exe"
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\Muzeel.lnk"
  Delete "$SMPROGRAMS\Muzeel\Muzeel.lnk"
  Delete "$SMPROGRAMS\Muzeel\Uninstall.lnk"
  RMDir "$SMPROGRAMS\Muzeel"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Muzeel"
  DeleteRegKey HKCU "Software\Muzeel"
SectionEnd
