@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist ".venv\Scripts\python.exe" (
  echo Run setup.ps1 in this StockScope folder first.
  goto failed
)
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo Windows .NET Framework 4 compiler not found.
  goto failed
)
".venv\Scripts\python.exe" -c "import tkinter,struct,pathlib; p=pathlib.Path('frontend/public/stockscope-icon-light.png').read_bytes(); pathlib.Path('.venv/stockscope.ico').write_bytes(struct.pack('<HHHBBBBHHII',0,1,1,64,64,0,0,1,32,len(p),22)+p)" || goto failed
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\desktop\webview.ps1 || goto failed
"%CSC%" /nologo /platform:x64 /reference:Microsoft.Web.WebView2.Core.dll,Microsoft.Web.WebView2.WinForms.dll /codepage:65001 /target:winexe /optimize+ /reference:System.Windows.Forms.dll,System.Drawing.dll,Microsoft.CSharp.dll /win32icon:.venv\stockscope.ico /out:StockScope.exe tools\desktop\Launcher.cs tools\desktop\Window.cs || goto failed
start "" /wait "%CD%\StockScope.exe" --shortcut
if errorlevel 1 echo Unable to create the desktop shortcut. You can still use StockScope.exe.
if /i not "%~1"=="--build" start "" "%CD%\StockScope.exe"
popd
exit /b 0
:failed
echo Could not build StockScope.exe. Close the launcher and check your installation.
if /i not "%~1"=="--build" pause
popd
exit /b 1
