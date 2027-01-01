@echo off
setlocal
cd /d "%~dp0"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo .NET Framework C# compiler not found. Install .NET Framework 4.8.
  goto :failed
)
where node.exe >nul 2>nul || (
  echo Node.js is required. Install a supported Node.js LTS release.
  goto :failed
)
tasklist /FI "IMAGENAME eq Roblox-AI-Workbench.exe" 2>nul | find /I "Roblox-AI-Workbench.exe" >nul && (
  echo Close the running Workbench before building.
  goto :failed
)
if not exist "Workbench.cs" goto :failed
if not exist "engine\desktop-setup.js" goto :failed
echo Running engine tests...
pushd engine
call npm test
if errorlevel 1 (
  popd
  goto :failed
)
popd
echo Compiling Windows Forms desktop application...
"%CSC%" /nologo /target:winexe /platform:anycpu /optimize+ /utf8output /codepage:65001 /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll /out:Roblox-AI-Workbench.exe Workbench.cs
if errorlevel 1 goto :failed
if not exist "native-engine" mkdir "native-engine" || goto :failed
for %%F in (server.js local-agent.js team-agent.js studio-session.js optional-tools.js free-models.js team-providers.js reference-media.js team-setup.js desktop-setup.js package.json) do (
  copy /Y "engine\%%F" "native-engine\%%F" >nul || goto :failed
)
echo Build complete. Open Roblox-AI-Workbench.exe when ready.
pause
exit /b 0
:failed
echo Build failed. Review the messages above.
pause
exit /b 1
