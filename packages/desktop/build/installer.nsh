; Per-profile Windows shortcuts.
;
; A .lnk cannot set environment variables, so each shortcut passes the profile
; as `--profile=<name>` instead; main.ts folds that flag into NERO_PROFILE
; before the engine loads. The plain electron-builder shortcuts are disabled in
; package.json (createDesktopShortcut / createStartMenuShortcut: false) so the
; three profile entries are the only ones installed, matching the Linux
; .desktop entries.
;
; The plain "Nero" shortcut is not wanted at all, so it is deleted explicitly:
; disabling it in package.json only stops electron-builder from creating it, and
; with DO_NOT_CREATE_* defined its own uninstaller skips removing the old one.
; Upgrading from a build that still shipped it would otherwise leave a stale
; `Nero.lnk` behind that launches the app with no profile flag.

!macro neroProfileShortcut link profile icon
  CreateShortCut "${link}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--profile=${profile}" "$INSTDIR\resources\${icon}" 0
  ClearErrors
!macroend

!macro neroRemovePlainShortcuts
  Delete "$DESKTOP\Nero.lnk"
  Delete "$SMPROGRAMS\Nero.lnk"
!macroend

!macro customInstall
  !insertmacro neroRemovePlainShortcuts

  !insertmacro neroProfileShortcut "$DESKTOP\Nero Developer.lnk" dev icon-dev.ico
  !insertmacro neroProfileShortcut "$DESKTOP\Nero Offensive.lnk" offensive icon-offensive.ico
  !insertmacro neroProfileShortcut "$DESKTOP\Nero Defensive.lnk" defensive icon-defensive.ico

  CreateDirectory "$SMPROGRAMS\Nero"
  !insertmacro neroProfileShortcut "$SMPROGRAMS\Nero\Nero Developer.lnk" dev icon-dev.ico
  !insertmacro neroProfileShortcut "$SMPROGRAMS\Nero\Nero Offensive.lnk" offensive icon-offensive.ico
  !insertmacro neroProfileShortcut "$SMPROGRAMS\Nero\Nero Defensive.lnk" defensive icon-defensive.ico
!macroend

!macro customUnInstall
  !insertmacro neroRemovePlainShortcuts

  Delete "$DESKTOP\Nero Developer.lnk"
  Delete "$DESKTOP\Nero Offensive.lnk"
  Delete "$DESKTOP\Nero Defensive.lnk"

  Delete "$SMPROGRAMS\Nero\Nero Developer.lnk"
  Delete "$SMPROGRAMS\Nero\Nero Offensive.lnk"
  Delete "$SMPROGRAMS\Nero\Nero Defensive.lnk"
  RMDir "$SMPROGRAMS\Nero"
!macroend
