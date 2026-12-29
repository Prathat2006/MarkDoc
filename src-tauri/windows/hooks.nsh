!macro NSIS_HOOK_POSTINSTALL
    DetailPrint "Checking MarkDoc export dependencies..."

    ; Append \. so a trailing backslash (e.g. a drive root) cannot escape the closing quote.
    ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\install-dependencies.ps1" -InstallRoot "$INSTDIR\."' $0

    ${If} $0 != 0
        MessageBox MB_ICONEXCLAMATION "MarkDoc finished installing, but one or more export dependencies (Pandoc, MiKTeX, Graphviz, or Mermaid) could not be set up automatically. Check install-dependencies.log in the installation folder (or %APPDATA%\com.markdoc.desktop) for details."
    ${Else}
        DetailPrint "MarkDoc export dependencies are ready."
    ${EndIf}
!macroend
