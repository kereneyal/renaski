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
; stays in %LOCALAPPDATA%\Renaski Desktop after an uninstall. electron-builder's
; uninstaller also obeys `--delete-app-data` on its command line, whatever the
; configuration says, and would remove %APPDATA%\Renaski, which on Windows is
; the data folder of Renaski run from source. Both programs refuse that option
; before they change anything (customInit, customUnInit).

!include LogicLib.nsh
!include FileFunc.nsh

!define RENASKI_STOP_FILE "$LOCALAPPDATA\Renaski Desktop\stop-requested"
!define RENASKI_STOP_SECONDS 120

; $R0: 0 = something runs from the install folder, 1 = nothing does, anything else = Windows gave no answer.
; $R3: the names of what runs (at most five), for the person to see; empty when nothing does.
; The folder goes over in the environment, so no character of it is read as PowerShell. The uninstaller itself does not count.
!macro renaskiProbe
  System::Call 'kernel32::SetEnvironmentVariable(t "RENASKI_INSTALL_DIR", t "$INSTDIR")'
  nsExec::ExecToStack `"$PowerShellPath" -NoProfile -NonInteractive -Command "try { $$d = $$env:RENASKI_INSTALL_DIR.TrimEnd('\') + '\'; $$p = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($$d, 'OrdinalIgnoreCase') -and $$_.Name -notlike 'Uninstall *' }); if ($$p.Count -gt 0) { [Console]::Out.Write((@($$p | ForEach-Object { $$_.Name } | Select-Object -Unique -First 5)) -join ', '); exit 0 } else { exit 1 } } catch { exit 2 }"`
  Pop $R0
  Pop $R3
  ${If} $R0 != 0
    StrCpy $R3 ""
  ${EndIf}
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
    ; Nothing is ever ended by force: what still runs is named, and signing out ends it the way Windows always does.
    ${If} $R3 != ""
      StrCpy $R4 "Still running from Renaski's folder: $R3.$\r$\n$\r$\n"
    ${Else}
      StrCpy $R4 "Windows did not say whether Renaski is still running.$\r$\n$\r$\n"
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Setup could not confirm that Renaski has closed. Nothing was changed.$\r$\n$\r$\n$R4Close Renaski from its window. If no Renaski window is open, sign out of Windows and sign in again: that lets Renaski's database finish safely. Then choose Retry." /SD IDCANCEL IDRETRY +3
      SetErrorLevel 1
      Quit
  ${Loop}
!macroend

; `--delete-app-data`, in any letter case and with or without a value: refused, before anything is changed.
!macro renaskiRefuseDeleteAppData
  Push $R8
  Push $R9
  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} $R9 "--delete-app-data" $R8
  ${IfNot} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Renaski never deletes your data, so it does not accept --delete-app-data. Nothing was changed. To remove your data, delete the folder yourself after uninstalling (see docs/windows.md)." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  Pop $R9
  Pop $R8
!macroend

!macro customInit
  !insertmacro renaskiRefuseDeleteAppData
!macroend

!macro customUnInit
  !insertmacro renaskiRefuseDeleteAppData
!macroend
