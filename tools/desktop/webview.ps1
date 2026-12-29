$ErrorActionPreference = 'Stop'
$version = '1.0.2903.40'
$file = ".venv\webview-$version.zip"
$dir = ".venv\webview-$version"
if (!(Test-Path "$dir\lib\net462\Microsoft.Web.WebView2.WinForms.dll")) {
    Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $file
    Expand-Archive -Force $file $dir
}
Copy-Item "$dir\lib\net462\Microsoft.Web.WebView2.Core.dll","$dir\lib\net462\Microsoft.Web.WebView2.WinForms.dll","$dir\runtimes\win-x64\native\WebView2Loader.dll" -Destination . -Force
