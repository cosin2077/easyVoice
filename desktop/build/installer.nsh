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

# --- user data preservation ------------------------------------------------
# An update runs the previous version's uninstaller first, and that uninstaller
# deletes the whole install directory (the --updated flow in
# templates/nsis/uninstaller.nsh). Move the data folder next to the install
# directory before that happens, restore it once the new files are in place,
# and keep it on manual uninstall as well.

!ifndef BUILD_UNINSTALLER
  Var evDataOrigPath
  Var evDataBackupPath

  # MUI2 owns .onUserAbort; this hook runs inside it when the wizard is cancelled.
  !define MUI_CUSTOMFUNCTION_ABORT evOnUserAbort
!endif

!ifdef BUILD_UNINSTALLER
  # 1 when the uninstaller is asked to remove user data (--delete-app-data).
  Var evDeleteAllData
!endif

!macro evDataHelpers
  !ifndef BUILD_UNINSTALLER
  # Move a directory: Rename is instant within one volume, robocopy covers the
  # case where the new install directory is on another drive.
  # Caller: Push "<dst>"; Push "<src>"; Call evMoveDir; Pop $R0; Pop $R1
  Function evMoveDir
    Exch $R0
    Exch
    Exch $R1
    Push $R2
    ClearErrors
    Rename "$R0" "$R1"
    ${If} ${Errors}
      nsExec::ExecToStack `"$SYSDIR\robocopy.exe" "$R0" "$R1" /E /MOVE /NFL /NDL /NJH /NJS /R:2 /W:1`
      Pop $R2
      Pop $R2
    ${EndIf}
    Pop $R2
    Exch $R1
    Exch
    Exch $R0
  FunctionEnd

  Function evBackupUserData
    StrCpy $evDataOrigPath "$INSTDIR\data"
    StrCpy $evDataBackupPath "$INSTDIR\..\EasyVoice.data.keep"

    # Heal a backup left behind by an interrupted earlier attempt.
    ${If} ${FileExists} "$evDataBackupPath\*.*"
      ${IfNot} ${FileExists} "$evDataOrigPath\*.*"
        Push "$evDataOrigPath"
        Push "$evDataBackupPath"
        Call evMoveDir
        Pop $R0
        Pop $R1
      ${Else}
        RMDir /r "$evDataBackupPath"
      ${EndIf}
    ${EndIf}

    ${IfNot} ${FileExists} "$evDataOrigPath\*.*"
      StrCpy $evDataOrigPath ""
      StrCpy $evDataBackupPath ""
      Return
    ${EndIf}

    StrCpy $R2 0
    evDataBackupRetry:
      IntOp $R2 $R2 + 1
      Push "$evDataBackupPath"
      Push "$evDataOrigPath"
      Call evMoveDir
      Pop $R0
      Pop $R1
      ${IfNot} ${FileExists} "$evDataOrigPath\*.*"
        Goto evDataBackupDone
      ${EndIf}
      ${If} $R2 < 5
        Sleep 800
        Goto evDataBackupRetry
      ${EndIf}
      MessageBox MB_ICONSTOP|MB_OK "无法移动用户数据目录，请关闭 EasyVoice 后重新运行安装程序。$\r$\nCould not move the user data folder. Close EasyVoice and run the installer again." /SD IDOK
      Quit
    evDataBackupDone:
  FunctionEnd

  Function evRestoreUserData
    ${If} $evDataBackupPath == ""
      Return
    ${EndIf}
    ${IfNot} ${FileExists} "$evDataBackupPath\*.*"
      Return
    ${EndIf}

    CreateDirectory "$INSTDIR"
    # Never overwrite a data folder that already exists at the new location.
    ${If} ${FileExists} "$INSTDIR\data\*.*"
      RMDir /r "$INSTDIR\..\EasyVoice.data.keep.old"
      Push "$INSTDIR\..\EasyVoice.data.keep.old"
      Push "$INSTDIR\data"
      Call evMoveDir
      Pop $R0
      Pop $R1
    ${EndIf}

    Push "$INSTDIR\data"
    Push "$evDataBackupPath"
    Call evMoveDir
    Pop $R0
    Pop $R1

    ${IfNot} ${FileExists} "$INSTDIR\data\*.*"
      Sleep 1200
      Push "$INSTDIR\data"
      Push "$evDataBackupPath"
      Call evMoveDir
      Pop $R0
      Pop $R1
    ${EndIf}
  FunctionEnd

  Function evOnUserAbort
    ${If} $evDataBackupPath == ""
      Return
    ${EndIf}
    ${IfNot} ${FileExists} "$evDataBackupPath\*.*"
      Return
    ${EndIf}
    ${If} ${FileExists} "$evDataOrigPath\*.*"
      Return
    ${EndIf}
    Push "$evDataOrigPath"
    Push "$evDataBackupPath"
    Call evMoveDir
    Pop $R0
    Pop $R1
  FunctionEnd

  !else
  # Used by the uninstaller: delete the install directory but keep data.
  Function un.evRemoveFilesKeepData
    Exch $R0
    Push $R1
    Push $R2
    Push $R3
    Push $R4

    StrCpy $R1 "$R0\*.*"
    FindFirst $R2 $R3 "$R1"

    evRemoveLoop:
      StrCmp $R3 "" evRemoveDone
      StrCmp $R3 "." evRemoveNext
      StrCmp $R3 ".." evRemoveNext

      StrCmp $R0 "$INSTDIR" 0 evRemoveNotRoot
        StrCmp $evDeleteAllData "1" evRemoveNotRoot
        StrCmp $R3 "data" evRemoveNext
      evRemoveNotRoot:

      IfFileExists "$R0\$R3\*.*" evRemoveDir evRemoveFile

    evRemoveFile:
      Delete "$R0\$R3"
      Goto evRemoveNext

    evRemoveDir:
      Push "$R0\$R3"
      Call un.evRemoveFilesKeepData
      Pop $R4
      RMDir "$R0\$R3"
      Goto evRemoveNext

    evRemoveNext:
      FindNext $R2 $R3
      Goto evRemoveLoop

    evRemoveDone:
      FindClose $R2
      Pop $R4
      Pop $R3
      Pop $R2
      Pop $R1
      Exch $R0
  FunctionEnd
  !endif
!macroend

!macro customHeader
  !insertmacro evDataHelpers
!macroend

!macro customInit
  ${IfNot} ${UAC_IsInnerInstance}
    Call evBackupUserData
  ${EndIf}
!macroend

!macro customInstall
  Call evRestoreUserData
!macroend

!macro customRemoveFiles
  StrCpy $evDeleteAllData "0"
  ${GetParameters} $R9
  ${GetOptions} $R9 "--delete-app-data" $R8
  ${IfNot} ${Errors}
    StrCpy $evDeleteAllData "1"
  ${EndIf}

  Push "$INSTDIR"
  Call un.evRemoveFilesKeepData
  Pop $R0
  # Only succeeds when everything (including data) was removed.
  RMDir "$INSTDIR"
  SetOutPath $TEMP
!macroend

# Shown as an unchecked option on the uninstaller's components page.
!macro customUnInstallSection
  Section /o "同时删除所有用户数据（音频、下载、设置） / Delete all user data"
    RMDir /r "$INSTDIR\data"
    RMDir /r "$INSTDIR\..\EasyVoice.data.keep"
    RMDir /r "$INSTDIR\..\EasyVoice.data.keep.old"
    RMDir "$INSTDIR"
  SectionEnd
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
