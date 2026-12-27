; PerioChart standalone Windows installer (Inno Setup 6).
;
; Layout:
;   Program : {autopf}\PerioChart          (replaced on upgrade)
;   Data    : {commonappdata}\PerioChart   (never touched: .env, db,
;             logs, backups, downloads survive upgrade AND uninstall)
;
; Upgrade flow: stop service -> backup-db (online SQLite backup into
; data\backups) -> replace program files -> refresh firewall rule
; (port read from existing .env) -> start service.
; Firewall: inbound TCP, Private+Domain profiles only, never Public.
;
; Build: stage files first (see build.ps1 / CI), then
;   ISCC.exe /DAppVersion=0.1.0 installer.iss

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
#ifndef StageDir
  #define StageDir "..\..\dist\windows-stage"
#endif

#define AppName "PerioChart Server"
#define ServiceName "PerioChartService"
#define FirewallRule "PerioChart Server"

[Setup]
AppId={{FE9C89F3-2955-4170-9071-F302085C6CE0}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=PerioChart
DefaultDirName={autopf}\PerioChart
DefaultGroupName=PerioChart
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\..\dist\installer
OutputBaseFilename=PerioChart-Server-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UsePreviousAppDir=yes
CloseApplications=no
; The service holds the exe open; PrepareToInstall stops it first.
RestartApplications=no

[Languages]
#if FileExists("compiler:Languages\ChineseSimplified.isl")
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
#endif
Name: "english"; MessagesFile: "compiler:Default.isl"

[Dirs]
Name: "{commonappdata}\PerioChart"; Flags: uninsneveruninstall
Name: "{commonappdata}\PerioChart\logs"; Flags: uninsneveruninstall
Name: "{commonappdata}\PerioChart\backups"; Flags: uninsneveruninstall
Name: "{commonappdata}\PerioChart\downloads"; Flags: uninsneveruninstall

[InstallDelete]
; Drop stale bundle files from the previous version before copying;
; data directory is outside {app} and unaffected.
Type: filesandordirs; Name: "{app}\_internal"

[Files]
Source: "{#StageDir}\PerioChartServer\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\PerioChartService.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\PerioChartService.xml"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\example.env"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\PerioChartManager\*"; DestDir: "{app}\Manager"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{group}\PerioChart 管理"; Filename: "{app}\Manager\PerioChartManager.exe"
Name: "{group}\PerioChart 工作台"; Filename: "http://127.0.0.1:8080/app/"
Name: "{userstartup}\PerioChart 管理"; Filename: "{app}\Manager\PerioChartManager.exe"; Parameters: "--minimized"
Name: "{group}\PerioChart 数据目录"; Filename: "{commonappdata}\PerioChart"

[Code]
const
  DataDir = '{commonappdata}\PerioChart';

function ServiceExists(): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec('sc.exe', 'query {#ServiceName}', '', SW_HIDE,
    ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

function StopServiceAndWait(): Boolean;
var
  ResultCode, Tries: Integer;
  Output: AnsiString;
begin
  Result := True;
  if not ServiceExists() then
    Exit;
  Exec('sc.exe', 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  { Poll until STOPPED (or the service disappears). }
  for Tries := 1 to 60 do
  begin
    if Exec('cmd.exe', '/c sc.exe query {#ServiceName} | findstr /C:"STOPPED"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0) then
      Exit;
    Sleep(500);
  end;
  Result := False;
end;

function ReadEnvPort(): Integer;
var
  Lines: TArrayOfString;
  I, P: Integer;
  Line: String;
begin
  Result := 8080;
  if LoadStringsFromFile(ExpandConstant(DataDir + '\.env'), Lines) then
    for I := 0 to GetArrayLength(Lines) - 1 do
    begin
      Line := Trim(Lines[I]);
      if Pos('PERIO_PORT=', Line) = 1 then
      begin
        P := StrToIntDef(Trim(Copy(Line, 12, MaxInt)), 0);
        if (P >= 1) and (P <= 65535) then
          Result := P;
      end;
    end;
end;

procedure KillManager();
var
  ResultCode: Integer;
begin
  Exec('taskkill.exe', '/IM PerioChartManager.exe /F', '', SW_HIDE,
    ewWaitUntilTerminated, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
  ExePath, DbPath: String;
begin
  Result := '';
  KillManager();
  if not StopServiceAndWait() then
  begin
    Result := '无法停止 PerioChart 服务，请在 services.msc 中手动停止后重试。';
    Exit;
  end;
  { Upgrade safety: consistent online backup before replacing files.
    First install has no exe/db yet and skips this. }
  ExePath := ExpandConstant('{app}\PerioChartServer.exe');
  DbPath := ExpandConstant(DataDir + '\perio.db');
  if FileExists(ExePath) and FileExists(DbPath) then
  begin
    if not Exec(ExePath, 'backup-db --source upgrade --data-dir "' +
      ExpandConstant(DataDir) + '"', '', SW_HIDE, ewWaitUntilTerminated,
      ResultCode) or (ResultCode <> 0) then
      Result := '升级前数据库备份失败，已中止安装。' +
        '请检查数据目录 backups 是否可写，或手动备份 perio.db 后重试。';
  end;
end;

procedure RefreshFirewallRule();
var
  ResultCode, Port: Integer;
  Args: String;
begin
  Port := ReadEnvPort();
  Exec('netsh.exe', 'advfirewall firewall delete rule name="{#FirewallRule}"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Args := 'advfirewall firewall add rule name="{#FirewallRule}" ' +
    'dir=in action=allow protocol=TCP localport=' + IntToStr(Port) + ' ' +
    'profile=private,domain program="' +
    ExpandConstant('{app}\PerioChartServer.exe') + '"';
  if not Exec('netsh.exe', Args, '', SW_HIDE, ewWaitUntilTerminated, ResultCode)
    or (ResultCode <> 0) then
    MsgBox('防火墙规则创建失败，院内其他电脑可能无法访问。' + #13#10 +
      '请以管理员身份手动放行 TCP ' + IntToStr(Port) +
      '（仅专用/域网络，不要放行公用网络）。', mbError, MB_OK);
end;

procedure InstallAndStartService();
var
  ResultCode: Integer;
  SvcExe: String;
begin
  SvcExe := ExpandConstant('{app}\PerioChartService.exe');
  if not ServiceExists() then
    Exec(SvcExe, 'install', ExpandConstant('{app}'), SW_HIDE,
      ewWaitUntilTerminated, ResultCode);
  Exec('sc.exe', 'start {#ServiceName}', '', SW_HIDE,
    ewWaitUntilTerminated, ResultCode);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RefreshFirewallRule();
    InstallAndStartService();
  end;
end;

function OpenAfterInstall(): Boolean;
var
  TokenPath, Token, Url: String;
  Lines: TArrayOfString;
  ResultCode, Port, Tries: Integer;
begin
  Result := False;
  Port := ReadEnvPort();
  { Give the service a moment to create setup.token on first run. }
  TokenPath := ExpandConstant(DataDir + '\setup.token');
  for Tries := 1 to 20 do
  begin
    if FileExists(TokenPath) then
      Break;
    Sleep(500);
  end;
  if FileExists(TokenPath) and LoadStringsFromFile(TokenPath, Lines)
    and (GetArrayLength(Lines) > 0) then
  begin
    Token := Trim(Lines[0]);
    Url := 'http://127.0.0.1:' + IntToStr(Port) + '/setup?token=' + Token;
  end
  else
    Url := 'http://127.0.0.1:' + IntToStr(Port) + '/app/';
  { Launch the tray manager GUI (loads /setup first run, then the
    web admin login); it reads the setup token itself. }
  Result := ShellExec('open', ExpandConstant('{app}\Manager\PerioChartManager.exe'),
    '', '', SW_SHOW, ewNoWait, ResultCode);
  if not Result then
    Result := ShellExec('open', Url, '', '', SW_SHOW, ewNoWait, ResultCode);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and not WizardSilent() then
    OpenAfterInstall();
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  ResultCode: Integer;
  SvcExe: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    KillManager();
    StopServiceAndWait();
    SvcExe := ExpandConstant('{app}\PerioChartService.exe');
    if FileExists(SvcExe) then
      Exec(SvcExe, 'uninstall', ExpandConstant('{app}'), SW_HIDE,
        ewWaitUntilTerminated, ResultCode);
    Exec('netsh.exe', 'advfirewall firewall delete rule name="{#FirewallRule}"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent() then
    MsgBox('程序已卸载，数据保留在：' + #13#10 +
      ExpandConstant(DataDir) + #13#10 +
      '（含数据库 perio.db、配置 .env 与备份。重装后会继续使用原数据；' +
      '如需彻底删除，请手动删除该目录。）', mbInformation, MB_OK);
end;
