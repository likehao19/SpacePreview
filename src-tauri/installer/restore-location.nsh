; v0.10.28 changed the publisher from spacepreview to likehao19.
; MUI runs this after Tauri's .onInit and before the directory page (/P too).
!define MUI_CUSTOMFUNCTION_GUIINIT RestoreLegacyLocation
Function RestoreLegacyLocation
  ; Respect explicit destinations and an existing installation under the new key.
  StrCmp $INSTDIR "$LOCALAPPDATA\SpacePreview" 0 done
  IfFileExists "$INSTDIR\space-preview.exe" done
  Push $0
  ReadRegStr $0 HKCU "Software\spacepreview\SpacePreview" ""
  StrCmp $0 "" restore
  IfFileExists "$0\space-preview.exe" 0 restore
  StrCpy $INSTDIR $0
restore:
  Pop $0
done:
FunctionEnd

; Recheck unattended updates at the write boundary. /S skips GUI initialization.
!macro NSIS_HOOK_PREINSTALL
  ${If} $UpdateMode = 1
  ${OrIf} ${Silent}
    Call RestoreLegacyLocation
    SetOutPath "$INSTDIR"
  ${EndIf}
!macroend
