; UrbanSafe 安装包（自建 NSIS 脚本）
; 为什么不用 tauri build 的 nsis 打包：bundler 要从 GitHub 下载 nsis-3.13.zip 与
; nsis_tauri_utils.zip，本机直连 GitHub 超时，且后者会被 Defender 误判隔离。
; 由 scripts\build-installer.ps1 调用 makensis 编译，可传 /DAPP_VERSION /DSRCDIR /DSRCEXE /DICONFILE /DOUTFILE
;
; 两个约定（改之前先读）：
; 1. 数据在 $INSTDIR\data —— tauri.conf.json 的 appDirectoriesOverride（"./data"）让库、
;    photos\、exports\ 全都跟着 exe 走（备份不在这里，在 文档\UrbanSafe备份\）。所以安装目录必须可写，
;    默认装在 %LOCALAPPDATA%\Programs\UrbanSafe（当前用户，免管理员）。
; 2. 升级 = 同目录覆盖 exe，data 一秒不动；卸载时先把 data 挪到
;    %LOCALAPPDATA%\UrbanSafe\ 保留，绝不跟着 uninstall 一起删。

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

; 编译期日期，用来给卸载时保留的数据目录打时间戳
!define /date DATESTAMP "%Y%m%d-%H%M"

!ifndef APP_VERSION
  !define APP_VERSION "0.1.0"
!endif
!ifndef SRCDIR
  !define SRCDIR "..\src-tauri\target\release"
!endif
!ifndef SRCEXE
  !define SRCEXE "${SRCDIR}\urbsafe.exe"
!endif
!ifndef ICONFILE
  !define ICONFILE "..\src-tauri\icons\icon.ico"
!endif
!ifndef OUTFILE
  !define OUTFILE "UrbanSafe_${APP_VERSION}_x64-setup.exe"
!endif

!define APP_NAME "UrbanSafe"
!define APP_DISPLAY "UrbanSafe 房屋市政工程安全管理工具合集"
!define APP_EXE "urbsafe.exe"
!define APP_PUBLISHER "UrbanSafe"
!define APP_ID "com.urbsafe.desktop"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
!define KEEP_ROOT "$LOCALAPPDATA\UrbanSafe"

Name "${APP_DISPLAY}"
BrandingText "UrbanSafe v${APP_VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\UrbanSafe"
InstallDirRegKey HKCU "Software\UrbanSafe" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "${APP_NAME}"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "FileDescription" "${APP_DISPLAY} 安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "© 2026 UrbanSafe"

!define MUI_ICON "${ICONFILE}"
!define MUI_UNICON "${ICONFILE}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "${APP_DISPLAY}"
!define MUI_WELCOMEPAGE_TEXT "本向导将把 UrbanSafe v${APP_VERSION} 安装到你的电脑。$\r$\n$\r$\n装在当前用户目录下，不需要管理员权限，装完开始菜单和桌面都有快捷方式。$\r$\n$\r$\n台账数据放在安装目录的 data 文件夹里：以后升级直接覆盖安装，数据不动；卸载时数据会先搬到 ${KEEP_ROOT} 保留。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 UrbanSafe"
!define MUI_FINISHPAGE_TEXT "安装完成。$\r$\n$\r$\n台账数据在 $INSTDIR\data\。以后换新版本，直接运行新的安装包覆盖安装即可，数据不受影响。"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "将卸载 ${APP_DISPLAY}。$\r$\n$\r$\n台账数据不会被删除：会先搬到 ${KEEP_ROOT}\data-保留-<日期>，需要彻底清除请手动删除该目录。"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

!macro CloseRunningApp
  ; 覆盖安装前先请旧实例退出：taskkill 不带 /F 是发 WM_CLOSE，应用会先把手上的
  ; 输入落库再退，比强杀安全；没在跑时它只是快速返回非 0，不影响安装。
  nsExec::Exec '"$SYSDIR\taskkill.exe" /IM ${APP_EXE}'
  Pop $0
  ${If} $0 == 0
    DetailPrint "已请正在运行的 UrbanSafe 退出，等它把数据写完…"
    Sleep 1500
  ${EndIf}
!macroend

Function .onInit
  ; WebView2 运行时：Win11 自带，老系统/精简系统可能没有，缺了应用会白屏
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${EndIf}
  ${If} $0 == ""
    MessageBox MB_YESNO|MB_ICONQUESTION \
      "这台电脑没检测到 Microsoft Edge WebView2 运行时，UrbanSafe 需要它才能显示界面。$\r$\n$\r$\n现在打开官方下载页吗？（装完再回来继续安装即可）" \
      IDNO +2
    ExecShell "open" "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
  ${EndIf}

  ; 升级场景：旧版本还开着，先请它退出，避免 exe 被占用写不进去
  IfFileExists "$INSTDIR\${APP_EXE}" 0 done
    !insertmacro CloseRunningApp
  done:
FunctionEnd

Section "UrbanSafe 主程序" SecMain
  SetOutPath "$INSTDIR"
  SetOverwrite on

  File "${SRCEXE}"
  ; GNU 工具链构建的 tauri 应用在加载期依赖 exe 同目录的 WebView2Loader.dll，
  ; 少了它会以 0xC0000135（STATUS_DLL_NOT_FOUND）静默退出。
  !if /FileExists "${SRCDIR}\WebView2Loader.dll"
    File "/oname=WebView2Loader.dll" "${SRCDIR}\WebView2Loader.dll"
  !endif
  ; AGPL 要求分发时随附许可证与第三方声明（便携目录里已由 make-portable.ps1 放好）
  !if /FileExists "${SRCDIR}\LICENSE"
    File "/oname=LICENSE" "${SRCDIR}\LICENSE"
  !endif
  !if /FileExists "${SRCDIR}\NOTICE"
    File "/oname=NOTICE" "${SRCDIR}\NOTICE"
  !endif
  !if /FileExists "${SRCDIR}\THIRD-PARTY-NOTICES.md"
    File "/oname=THIRD-PARTY-NOTICES.md" "${SRCDIR}\THIRD-PARTY-NOTICES.md"
  !endif
  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateDirectory "$SMPROGRAMS\UrbanSafe"
  CreateShortCut "$SMPROGRAMS\UrbanSafe\UrbanSafe.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortCut "$SMPROGRAMS\UrbanSafe\卸载 UrbanSafe.lnk" "$INSTDIR\uninstall.exe"
  CreateShortCut "$DESKTOP\UrbanSafe.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  WriteRegStr HKCU "Software\UrbanSafe" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\UrbanSafe" "Version" "${APP_VERSION}"

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_DISPLAY}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::Exec '"$SYSDIR\taskkill.exe" /IM ${APP_EXE}'
  Pop $0
  Sleep 1200

  Delete "$DESKTOP\UrbanSafe.lnk"
  Delete "$SMPROGRAMS\UrbanSafe\UrbanSafe.lnk"
  Delete "$SMPROGRAMS\UrbanSafe\卸载 UrbanSafe.lnk"
  RMDir "$SMPROGRAMS\UrbanSafe"

  ; 数据保全：整份挪出安装目录。改名失败（同名已存在 / 文件被占用）也不要紧，
  ; 下面用的是不递归的 RMDir，非空目录它删不掉，数据照样留在 $INSTDIR\data。
  ${If} ${FileExists} "$INSTDIR\data\*.*"
    CreateDirectory "${KEEP_ROOT}"
    ClearErrors
    Rename "$INSTDIR\data" "${KEEP_ROOT}\data-保留-${DATESTAMP}"
    IfErrors 0 +2
      DetailPrint "数据目录改名未成功，原样保留在 $INSTDIR\data"
    ${If} ${FileExists} "${KEEP_ROOT}\data-保留-${DATESTAMP}\urbsafe.db"
      DetailPrint "台账数据已保留到 ${KEEP_ROOT}\data-保留-${DATESTAMP}"
    ${EndIf}
  ${EndIf}

  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR\data"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\UrbanSafe"
SectionEnd