@echo off
chcp 65001 >nul
setlocal
set "WI=%ProgramData%\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins"
set "DEST=%WI%\com.flow.resolve"
set "NODE=%ProgramData%\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node"

echo Installing Flow to:
echo   %DEST%
echo.
if not exist "%WI%" (
  echo ERROR: Workflow Integrations folder not found. Is DaVinci Resolve installed?
  pause & exit /b 1
)
if not exist "%DEST%" mkdir "%DEST%"
xcopy /E /I /Y "%~dp002_Plugin\com.flow.resolve" "%DEST%" >nul
if errorlevel 1 (
  echo ERROR: Copy failed. Right-click Install Flow.bat and select "Run as administrator".
  pause & exit /b 1
)
if exist "%NODE%" (
  copy /Y "%NODE%" "%DEST%\WorkflowIntegration.node" >nul
) else (
  echo NOTE: WorkflowIntegration.node not found. Copy it manually from the
  echo Resolve folder Developer\Workflow Integrations\Examples\SamplePlugin to %DEST%
)
echo.
echo Done. Restart DaVinci Resolve and open Flow under
echo Workspace ^> Workflow Integrations ^> Flow.
echo (Requires Python 3 and the Resolve setting "External Scripting: Local".)
pause
