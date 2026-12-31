# Ajouts à l'installateur Windows, repris par electron-builder d'après le nom de ce fichier.
# Mise à jour lancée par Triskell (« --updated ») : l'installateur se montre, mais ne demande rien.

# Pour qui installer : comme la version en place. Pour tous, Windows demande l'autorisation.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ${if} $hasPerMachineInstallation == "1"
      ${andIf} $hasPerUserInstallation == "0"
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endIf}
    ${endIf}
  !endif
!macroend

# Page de progression : la barre resterait figée pendant la copie des fichiers, qui peut durer plusieurs minutes. Elle défile donc en continu.
!macro customPageAfterChangeDir
  !define /ifndef PBS_MARQUEE 0x08

  Function animateIfUpdated
    ${if} ${isUpdated}
      # Les variables de cette page ($mui.InstFilesPage…) ne sont déclarées que plus loin.
      FindWindow $0 "#32770" "" $HWNDPARENT
      GetDlgItem $1 $0 1004
      GetDlgItem $2 $0 1006
      ${NSD_AddStyle} $1 ${PBS_MARQUEE}
      SendMessage $1 ${PBM_SETMARQUEE} 1 30
      # 1036 : français. L'installateur suit la langue de Windows.
      ${if} $LANGUAGE == 1036
        SendMessage $2 ${WM_SETTEXT} 0 "STR:Copie des fichiers, cela peut prendre plusieurs minutes…"
      ${else}
        SendMessage $2 ${WM_SETTEXT} 0 "STR:Copying files, this may take several minutes…"
      ${endIf}
    ${endIf}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_SHOW animateIfUpdated
!macroend

# Dernière page : celle d'electron-builder (assistedInstaller.nsh), sautée après une mise à jour pour rouvrir Triskell aussitôt.
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function reopenIfUpdated
    ${if} ${isUpdated}
      HideWindow
      Call StartApp
      Abort
    ${endif}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE reopenIfUpdated
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend
