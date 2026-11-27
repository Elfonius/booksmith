; BookSmith - "Open with" registration: seven formats (.pdf .epub .cbz .cbr .txt .md .docx), per user only (HKCU), ADDITIVE only.
;
; Source: ADR-011 (installer spike, measured result) and ADR-055.
; Tauri's ready-made `bundle.fileAssociations` registration is NOT used: in the spike measurement (variant A)
; it overwrote the extension's DEFAULT ProgId (`.pdf` = BookSmith.Pdf, moving the previous one to the `_backup` value),
; did not write to the "Open with" list (`OpenWithProgids`) and left two leftovers on uninstall. Product decision: the
; default application is never changed by force; BookSmith only joins the "Open with" list and the user chooses. This hook only writes:
;   - `HKCUSoftwareClasses.<extension>OpenWithProgidsBookSmith.<Format>` (does not change the default)
;   - `HKCUSoftwareClassesBookSmith.<Format>shellopencommand`
;   - `HKCUSoftwareClassesApplications<exe>` (Explorer "Open with" / "Choose another app")
; On uninstall only these keys/values are deleted; another application's ProgId, the extension default and
; UserChoice are left alone (a registry diff of 0 was measured in the spike).
;
; Status: this file has not yet been compiled and tested with a real installation on a real machine; the first NSIS build and
; install evidence is a release-checklist step (docs/release/install.md).

; ProgId + "Open with" + Applications support for a single extension. The description is in English (the shell shows it).
!macro BS_REGISTER_EXT EXT PROGID LABEL
  WriteRegStr HKCU "Software\Classes\${PROGID}" "" "${LABEL} (${PRODUCTNAME})"
  WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open" "" "Open with ${PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  ; Explorer "Open with" list: extra ProgId (does not overwrite the extension's default ProgId).
  WriteRegStr HKCU "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}" ""
  ; "Choose another app" list.
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" "${EXT}" ""
!macroend

!macro BS_UNREGISTER_EXT EXT PROGID
  DeleteRegValue HKCU "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
  DeleteRegKey HKCU "Software\Classes\${PROGID}"
!macroend

!macro NSIS_HOOK_PREINSTALL
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  !insertmacro BS_REGISTER_EXT ".pdf" "BookSmith.Pdf" "PDF document"
  !insertmacro BS_REGISTER_EXT ".epub" "BookSmith.Epub" "EPUB ebook"
  !insertmacro BS_REGISTER_EXT ".cbz" "BookSmith.Cbz" "Comic book archive (CBZ)"
  !insertmacro BS_REGISTER_EXT ".cbr" "BookSmith.Cbr" "Comic book archive (CBR)"
  !insertmacro BS_REGISTER_EXT ".txt" "BookSmith.Txt" "Plain text document"
  !insertmacro BS_REGISTER_EXT ".md" "BookSmith.Md" "Markdown document"
  !insertmacro BS_REGISTER_EXT ".docx" "BookSmith.Docx" "Word document"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro BS_UNREGISTER_EXT ".pdf" "BookSmith.Pdf"
    !insertmacro BS_UNREGISTER_EXT ".epub" "BookSmith.Epub"
    !insertmacro BS_UNREGISTER_EXT ".cbz" "BookSmith.Cbz"
    !insertmacro BS_UNREGISTER_EXT ".cbr" "BookSmith.Cbr"
    !insertmacro BS_UNREGISTER_EXT ".txt" "BookSmith.Txt"
    !insertmacro BS_UNREGISTER_EXT ".md" "BookSmith.Md"
    !insertmacro BS_UNREGISTER_EXT ".docx" "BookSmith.Docx"
    DeleteRegKey HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    ; On a silent uninstall the template does not delete the manufacturer/product key (installer spike).
    DeleteRegKey HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"
  ${EndIf}
!macroend
