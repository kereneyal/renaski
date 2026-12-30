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
!include x64.nsh

!define RENASKI_STOP_FILE "$LOCALAPPDATA\Renaski Desktop\stop-requested"
!define RENASKI_STOP_SECONDS 120

; $R0: 0 = something runs from the install folder, 1 = nothing does, anything else = Windows gave no answer.
; $R3: the names of what runs (at most five), for the person to see; empty when nothing does.
; The folder goes over in the environment, so no character of it is read as PowerShell. The uninstaller itself does not count.
;
; Issue #314: Setup is a 32-bit program, and the PowerShell it finds in $SYSDIR is the 32-bit one. From there
; Get-Process cannot read the path of a 64-bit process (Renaski, its Postgres), so a check run that way saw
; nothing, the old uninstaller took the files of the running app, and a Cancel left a broken install with no
; uninstall entry. So the check runs 64-bit PowerShell (Sysnative) on 64-bit Windows, refuses to answer
; "nothing" from a 32-bit one there (exit 2), and counts a process of this session named like Renaski or
; Postgres whose path it cannot read as running. A process counts when its program lies under the install
; folder, its short (8.3) name, or this account's junction to Postgres (ADR 1076).
!macro renaskiProbe
  System::Call 'kernel32::SetEnvironmentVariable(t "RENASKI_INSTALL_DIR", t "$INSTDIR")'
  StrCpy $R7 ""
  ${If} ${FileExists} "$INSTDIR\*.*"
    GetFullPathName /SHORT $R7 "$INSTDIR"
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariable(t "RENASKI_INSTALL_DIR_SHORT", t "$R7")'
  StrCpy $R6 "$PowerShellPath"
  ${If} ${RunningX64}
  ${AndIf} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R6 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToStack `"$R6" -NoProfile -NonInteractive -Command "try { if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) { exit 2 }; $$r = @(@($$env:RENASKI_INSTALL_DIR, $$env:RENASKI_INSTALL_DIR_SHORT) | Where-Object { $$_ } | ForEach-Object { $$_.TrimEnd('\') + '\' }); if ($$r.Count -eq 0) { exit 2 }; if ($$env:ProgramData) { $$r += (Join-Path $$env:ProgramData ('Renaski-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value + '\pkg')) + '\' }; $$s = [Diagnostics.Process]::GetCurrentProcess().SessionId; $$p = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $$o = $$_; $$f = $$null; try { $$f = $$o.Path } catch { }; $$n = $$o.ProcessName; if ($$n -notlike 'Uninstall*' -and $$n -notlike '*Setup*' -and $$n -ne 'old-uninstaller') { if ($$f) { if (@($$r | Where-Object { $$f.StartsWith($$_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0) { $$o } } elseif ($$o.SessionId -eq $$s -and ($$n -eq 'Renaski' -or $$n -eq 'postgres')) { $$o } } }); if ($$p.Count -gt 0) { $$w = $$p[0].Path; if (-not $$w) { $$w = 'path not readable' }; [Console]::Out.Write(((@($$p | ForEach-Object { $$_.ProcessName + '.exe' } | Select-Object -Unique -First 5)) -join ', ') + ' (' + $$w + ')'); exit 0 } else { exit 1 } } catch { exit 2 }"`
  Pop $R0
  Pop $R3
  ${If} $R0 != 0
    StrCpy $R3 ""
  ${EndIf}
!macroend

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !insertmacro renaskiPrerequisite
  !endif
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

; This account's junctions in %ProgramData%\Renaski-<SID> (ADR 1076): each removed as a
; link, never what it leads to, then the folder only if that left it empty. Nothing is
; removed from a folder another account owns, and the data folder is never touched.
; An update runs this too; the next start makes the links again.
!macro customUnInstall
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -Command "try { $$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $$d = Join-Path $$env:ProgramData ('Renaski-' + $$sid); $$f = Get-Item -LiteralPath $$d -Force -ErrorAction SilentlyContinue; if ($$f -and -not $$f.LinkType -and $$f.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $$sid) { foreach ($$n in 'pkg', 'data') { $$l = Join-Path $$d $$n; $$i = Get-Item -LiteralPath $$l -Force -ErrorAction SilentlyContinue; if ($$i -and $$i.LinkType -eq 'Junction') { [IO.Directory]::Delete($$l, $$false) } }; if (@(Get-ChildItem -LiteralPath $$d -Force).Count -eq 0) { [IO.Directory]::Delete($$d, $$false) } }; exit 0 } catch { exit 1 }"`
  Pop $R0
!macroend

; --- Microsoft Visual C++ Runtime (x64) prerequisite ------------------------------------------------
; ADR 1081: Renaski does not carry Microsoft's installer. When the x64 runtime is missing or older than the
; minimum, setup downloads Microsoft's own vc_redist.x64.exe from Microsoft (vc-runtime-fetch.ps1 checks the
; host, the size, the Authenticode signature, the publisher and the version) and runs it in front of the person,
; so Microsoft's terms and UAC are shown. The rule is src/packaging/win-prereq.ts; the minimum below must match
; third-party/windows/record.json (a test holds them together). Renaski's files are copied only after it succeeds.
!ifndef BUILD_UNINSTALLER
  !define RENASKI_PREREQ_KEY "SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64"
  !define RENASKI_PREREQ_MIN_MAJOR 14
  !define RENASKI_PREREQ_MIN_MINOR 52
  !define RENASKI_PREREQ_MIN_BLD 37025
  !define RENASKI_PREREQ_MIN_RBLD 0
  !define RENASKI_PREREQ_MIN_TEXT "14.52.37025.0"
  !define RENASKI_PREREQ_URL "https://aka.ms/vc14/vc_redist.x64.exe"
  !define RENASKI_PREREQ_PAGE "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist"
  !define RENASKI_PREREQ_FETCH "${__FILEDIR__}\vc-runtime-fetch.ps1"
  !define RENASKI_PREREQ_MANUAL "Install it yourself from Microsoft: open ${RENASKI_PREREQ_PAGE} and choose the X64 Visual C++ Redistributable (${RENASKI_PREREQ_URL}). Then run Renaski Setup again."

  ; $R9 = "skip" when an x64 runtime of the minimum or newer is registered, otherwise "install".
  ; The installer is 32-bit, so the 64-bit registry view is read explicitly.
  Function RenaskiPrereqDecide
    StrCpy $R9 "install"
    SetRegView 64
    ClearErrors
    ReadRegDWORD $R0 HKLM "${RENASKI_PREREQ_KEY}" "Major"
    ReadRegDWORD $R1 HKLM "${RENASKI_PREREQ_KEY}" "Minor"
    ReadRegDWORD $R2 HKLM "${RENASKI_PREREQ_KEY}" "Bld"
    ReadRegDWORD $R3 HKLM "${RENASKI_PREREQ_KEY}" "Rbld"
    SetRegView 32
    ${If} ${Errors}
      ; Microsoft documents the key under the 32-bit view (Wow6432Node), where this installer reads by default.
      ClearErrors
      ReadRegDWORD $R0 HKLM "${RENASKI_PREREQ_KEY}" "Major"
      ReadRegDWORD $R1 HKLM "${RENASKI_PREREQ_KEY}" "Minor"
      ReadRegDWORD $R2 HKLM "${RENASKI_PREREQ_KEY}" "Bld"
      ReadRegDWORD $R3 HKLM "${RENASKI_PREREQ_KEY}" "Rbld"
      ${If} ${Errors}
        Return
      ${EndIf}
    ${EndIf}
    ${If} $R0 > ${RENASKI_PREREQ_MIN_MAJOR}
      StrCpy $R9 "skip"
    ${ElseIf} $R0 == ${RENASKI_PREREQ_MIN_MAJOR}
      ${If} $R1 > ${RENASKI_PREREQ_MIN_MINOR}
        StrCpy $R9 "skip"
      ${ElseIf} $R1 == ${RENASKI_PREREQ_MIN_MINOR}
        ${If} $R2 > ${RENASKI_PREREQ_MIN_BLD}
          StrCpy $R9 "skip"
        ${ElseIf} $R2 == ${RENASKI_PREREQ_MIN_BLD}
          ${If} $R3 >= ${RENASKI_PREREQ_MIN_RBLD}
            StrCpy $R9 "skip"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  FunctionEnd

  !macro renaskiPrerequisite
    Call RenaskiPrereqDecide
    ${If} $R9 == "skip"
      DetailPrint "Microsoft Visual C++ Runtime ${RENASKI_PREREQ_MIN_TEXT} or newer is already installed; it is not installed again."
    ${Else}
      ${If} ${Silent}
        ; Silent setup never runs Microsoft's installer and never installs a partial Renaski.
        SetErrorLevel 3
        Quit
      ${EndIf}
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Renaski needs a Microsoft component: Microsoft Visual C++ Runtime (x64), ${RENASKI_PREREQ_MIN_TEXT} or newer. Setup will download Microsoft's own installer from Microsoft (${RENASKI_PREREQ_URL}), check that Microsoft signed it, and open it in a window of its own. Microsoft's installer shows Microsoft's licence terms; installing it means you accept them with Microsoft. Windows then asks your permission (UAC). Renaski continues only if that installer finishes. If you cancel, nothing is installed and your data is not changed." IDOK +3
      SetErrorLevel 3
      Quit
      InitPluginsDir
      File /oname=$PLUGINSDIR\vc-runtime-fetch.ps1 "${RENASKI_PREREQ_FETCH}"
      DetailPrint "Downloading Microsoft Visual C++ Runtime (x64) from Microsoft..."
      nsExec::ExecToLog `"$PowerShellPath" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\vc-runtime-fetch.ps1" -OutDir "$PLUGINSDIR\vcrt" -MinVersion ${RENASKI_PREREQ_MIN_TEXT}`
      Pop $R8
      ${If} $R8 == 10
        MessageBox MB_OK|MB_ICONSTOP "Setup could not download Microsoft's installer. Check the internet connection and run Setup again. Nothing was installed and your data was not changed.$\r$\n$\r$\n${RENASKI_PREREQ_MANUAL}"
        SetErrorLevel 3
        Quit
      ${ElseIf} $R8 != 0
        MessageBox MB_OK|MB_ICONSTOP "The downloaded file did not pass the check that it is Microsoft's signed Visual C++ installer (code $R8), so it was not run. Nothing was installed and your data was not changed.$\r$\n$\r$\n${RENASKI_PREREQ_MANUAL}"
        SetErrorLevel 3
        Quit
      ${EndIf}
      ; WIN-001: Renaski's window stepped aside so Microsoft's window (its licence, then UAC) is never hidden
      ; behind it; it comes back in front however Microsoft's installer ends: finished, cancelled or failed.
      HideWindow
      ExecWait '"$PLUGINSDIR\vcrt\vc_redist.x64.exe"' $R8
      BringToFront
      ${If} $R8 == 1602
        MessageBox MB_OK|MB_ICONINFORMATION "Microsoft's installer was cancelled. Nothing was installed and your data was not changed. You can run Setup again."
        SetErrorLevel 3
        Quit
      ${ElseIf} $R8 == 1223
      ${OrIf} $R8 == 5
        MessageBox MB_OK|MB_ICONSTOP "Windows did not give Microsoft's installer the permission it needs (code $R8). An administrator can approve it at the UAC prompt. Nothing was installed and your data was not changed.$\r$\n$\r$\n${RENASKI_PREREQ_MANUAL}"
        SetErrorLevel 3
        Quit
      ${ElseIf} $R8 == 3010
        MessageBox MB_OK|MB_ICONINFORMATION "Microsoft's installer finished and asks for a restart of Windows. Setup continues now; restart Windows before you start Renaski."
      ${ElseIf} $R8 != 0
      ${AndIf} $R8 != 1638
        MessageBox MB_OK|MB_ICONSTOP "Microsoft's installer did not finish (code $R8). Nothing was installed and your data was not changed.$\r$\n$\r$\n${RENASKI_PREREQ_MANUAL}"
        SetErrorLevel 3
        Quit
      ${EndIf}
      Call RenaskiPrereqDecide
      ${If} $R9 != "skip"
        MessageBox MB_OK|MB_ICONSTOP "Renaski could not confirm that the Microsoft runtime is installed. Nothing was installed and your data was not changed.$\r$\n$\r$\n${RENASKI_PREREQ_MANUAL}"
        SetErrorLevel 3
        Quit
      ${EndIf}
    ${EndIf}
  !macroend
!endif
