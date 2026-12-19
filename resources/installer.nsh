; The kill switch must not outlive the app that can turn it off.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --unblock'
  ${endIf}
!macroend
