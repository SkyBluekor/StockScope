[Setup]
AppId=SkyBluekor.StockScope
AppName=StockScope
AppVersion=0.8.2
DefaultDirName={localappdata}\Programs\StockScope
DefaultGroupName=StockScope
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
UninstallDisplayIcon={app}\StockScope.exe
OutputDir=..\..
OutputBaseFilename=StockScopeSetup
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
SetupIconFile=..\..\.venv\stockscope.ico

[Files]
Source: "..\..\backend\runtime\baseline\scanner-production-baseline_*.json"; DestDir: "{app}\baseline"; Flags: ignoreversion
Source: "..\..\.venv\package\*"; DestDir: "{app}"; Excludes: "StockScope.exe"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\.venv\package\StockScope.exe"; DestDir: "{app}"; Flags: ignoreversion; AfterInstall: CheckInstall

[Icons]
Name: "{autodesktop}\StockScope"; Filename: "{app}\StockScope.exe"; WorkingDir: "{app}"; AppUserModelID: "SkyBluekor.StockScope"
Name: "{group}\StockScope"; Filename: "{app}\StockScope.exe"; WorkingDir: "{app}"; AppUserModelID: "SkyBluekor.StockScope"

[Run]
Filename: "{app}\StockScope.exe"; Description: "StockScope"; Flags: postinstall nowait skipifsilent

[Code]
procedure CheckInstall;
var
  Code: Integer;
begin
  if not Exec(ExpandConstant('{app}\runtime\python.exe'), '-X utf8 -m tools.desktop.preflight', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
    RaiseException('StockScope verification failed. Installation cancelled.');
end;
