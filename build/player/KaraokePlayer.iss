; Установщик караоке-плеера (Inno Setup 6).
; Обычно вызывается из build-player.ps1, но можно собрать и вручную:
;   ISCC.exe /DSourceDir=<папка сборки> KaraokePlayer.iss
#define AppVersion "2.0.0"
#ifndef SourceDir
  #define SourceDir "KaraokePlayer"
#endif
#ifndef OutDir
  #define OutDir "..\..\downloads"
#endif

[Setup]
AppId={{B3F1A2C7-6D4E-4A19-9E52-1C7B8F0D3A64}
AppName=Караоке-плеер
AppVersion={#AppVersion}
AppPublisher=Караоке
SetupIconFile=player.ico
UninstallDisplayIcon={app}\KaraokePlayer.exe
DefaultDirName={autopf}\KaraokePlayer
DefaultGroupName=Караоке
OutputDir={#OutDir}
OutputBaseFilename=KaraokePlayerSetup
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
Compression=lzma2/max
SolidCompression=yes
LZMAUseSeparateProcess=yes
DiskSpanning=no
DisableProgramGroupPage=yes
UninstallDisplayName=Караоке-плеер
WizardStyle=modern
VersionInfoVersion=2.0.0.0

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"

[Tasks]
Name: "desktopicon"; Description: "Ярлык на рабочем столе"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "README.txt"; DestDir: "{app}"; DestName: "Инструкция.txt"; Flags: ignoreversion

; Подчищаем файлы прежней версии плеера (на Python + браузер), если она была установлена.
[InstallDelete]
Type: files; Name: "{app}\launcher.py"
Type: files; Name: "{app}\Запустить караоке.bat"
Type: files; Name: "{app}\player.ico"
Type: filesandordirs; Name: "{app}\python"
Type: filesandordirs; Name: "{app}\__pycache__"

[Icons]
Name: "{group}\Караоке-плеер"; Filename: "{app}\KaraokePlayer.exe"
Name: "{group}\Остановить плеер"; Filename: "{app}\KaraokePlayer.exe"; Parameters: "--stop"
Name: "{autodesktop}\Караоке-плеер"; Filename: "{app}\KaraokePlayer.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\KaraokePlayer.exe"; Description: "Запустить Караоке-плеер"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\KaraokePlayer.exe"; Parameters: "--stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopPlayer"

[Code]
function StopOldPlayer(const Exe, Params: String): Boolean;
var
  ResultCode: Integer;
begin
  Result := False;
  if FileExists(Exe) then
  begin
    Exec(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Result := True;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  AppDir: String;
begin
  { Если плеер уже запущен (обновление), мягко останавливаем его,
    иначе установка не сможет заменить файлы. }
  AppDir := ExpandConstant('{app}');
  StopOldPlayer(AppDir + '\KaraokePlayer.exe', '--stop');
  { Прежняя версия на Python + браузер. }
  StopOldPlayer(AppDir + '\python\pythonw.exe', '-B "' + AppDir + '\launcher.py" --stop');
  Result := '';
end;
