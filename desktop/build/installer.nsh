# Overrides electron-builder's default app-running check. The stock macro treats
# any process whose path starts with $INSTDIR as the app, so the update package
# downloaded into <install>\data\updates matches and blocks in-app updates even
# when EasyVoice itself is already closed. Match by exact image name instead.
!include "getProcessInfo.nsh"
Var pid

!macro FIND_APP_BY_NAME _RETURN
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::Exec `"$CmdPath" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
    Pop ${_RETURN}
  !else
    nsExec::Exec `"$CmdPath" /C tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
    Pop ${_RETURN}
  !endif
!macroend

!macro KILL_APP_BY_NAME _FORCE
  Push $0
  ${if} ${_FORCE} == 1
    StrCpy $0 "/F"
  ${else}
    StrCpy $0 ""
  ${endif}
  !ifdef INSTALL_MODE_PER_ALL_USERS
    nsExec::Exec `taskkill $0 /IM "${APP_EXECUTABLE_FILENAME}" /FI "PID ne $pid"`
  !else
    nsExec::Exec `"$CmdPath" /C taskkill $0 /IM "${APP_EXECUTABLE_FILENAME}" /FI "PID ne $pid" /FI "USERNAME eq %USERNAME%"`
  !endif
  Pop $0
!macroend

!macro customCheckAppRunning
  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  ${if} $3 != "${APP_EXECUTABLE_FILENAME}"
    ${if} ${isUpdated}
      # allow app to exit without explicit kill
      Sleep 300
    ${endif}

    !insertmacro FIND_APP_BY_NAME $R0
    ${if} $R0 == 0
      ${if} ${isUpdated}
        # allow app to exit without explicit kill
        Sleep 1000
        Goto doStopProcess
      ${endif}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK doStopProcess
      Quit

      doStopProcess:

      DetailPrint "$(appClosing)"

      !insertmacro KILL_APP_BY_NAME 0
      # to ensure that files are not "in-use"
      Sleep 300

      StrCpy $R1 0

      loop:
        IntOp $R1 $R1 + 1

        !insertmacro FIND_APP_BY_NAME $R0
        ${if} $R0 == 0
          # wait to give a chance to exit gracefully
          Sleep 1000
          !insertmacro KILL_APP_BY_NAME 1 # 1 = force kill
          !insertmacro FIND_APP_BY_NAME $R0
          ${if} $R0 == 0
            DetailPrint `Waiting for "${PRODUCT_NAME}" to close.`
            Sleep 2000
          ${else}
            Goto not_running
          ${endif}
        ${else}
          Goto not_running
        ${endif}

        ${if} $R1 > 1
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY loop
          Quit
        ${else}
          Goto loop
        ${endif}
      not_running:
    ${endif}
  ${endif}
!macroend
