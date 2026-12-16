; Renaski's part of the Windows installer (electron-builder's NSIS templates
; include it through desktop/electron-builder.win.config.cjs).
;
; The template's own check ends every process that runs from the install folder,
; Postgres among them. This one replaces it, in the installer and the
; uninstaller both: it asks Renaski to stop through the file its launcher
; watches, waits until the app and its database have left, and gives up rather
; than end anything by force.
;
; Nothing here, and no option of this project, removes the person's data: it
; stays in %LOCALAPPDATA%\Renaski Desktop after an uninstall.

!include LogicLib.nsh

!define RENASKI_STOP_FILE "$LOCALAPPDATA\Renaski Desktop\stop-requested"
!define RENASKI_STOP_SECONDS 120

; $R0: 0 = something runs from the install folder, 1 = nothing does, anything else = Windows gave no answer.
; The folder goes over in the environment, so no character of it is read as PowerShell. The uninstaller itself does not count.
!macro renaskiProbe
  System::Call 'kernel32::SetEnvironmentVariable(t "RENASKI_INSTALL_DIR", t "$INSTDIR")'
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -Command "try { $$d = $$env:RENASKI_INSTALL_DIR.TrimEnd('\') + '\'; $$p = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, 'OrdinalIgnoreCase') -and $$_.Name -notlike 'Uninstall *' }); if ($$p.Count -gt 0) { exit 0 } else { exit 1 } } catch { exit 2 }"`
  Pop $R0
!macroend

!macro customCheckAppRunning
  ${Do}
    !insertmacro renaskiProbe
    ${If} $R0 == 1
      ${ExitDo}
    ${EndIf}

    ${If} $R0 == 0
      ${IfNot} ${Silent}
        MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Renaski is running. Setup will ask it to close and wait until your data is safely stored." IDOK +3
          SetErrorLevel 1
          Quit
      ${EndIf}
      DetailPrint "Waiting for Renaski to close"
      ClearErrors
      FileOpen $R1 "${RENASKI_STOP_FILE}" w
      ${IfNot} ${Errors}
        FileClose $R1
      ${EndIf}
      StrCpy $R2 0
      ${DoWhile} $R0 == 0
        ${If} $R2 >= ${RENASKI_STOP_SECONDS}
          ${ExitDo}
        ${EndIf}
        Sleep 1000
        IntOp $R2 $R2 + 1
        !insertmacro renaskiProbe
      ${Loop}
      ; Read and removed by Renaski when it stops; one nobody read must not stop the next start.
      Delete "${RENASKI_STOP_FILE}"
      ${If} $R0 == 1
        ${ExitDo}
      ${EndIf}
    ${EndIf}

    ; Still running, or no answer: the person closes it and tries again. A silent run stops here with an error.
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Setup could not confirm that Renaski has closed. Close Renaski, then choose Retry. Nothing was changed." /SD IDCANCEL IDRETRY +3
      SetErrorLevel 1
      Quit
  ${Loop}
!macroend
