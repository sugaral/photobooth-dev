@echo off
setlocal
set "PATH=%SystemRoot%\System32;%SystemRoot%;%SystemRoot%\System32\WindowsPowerShell\v1.0;%PATH%"
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart.ps1" %*
set SCRIPT_EXIT=%ERRORLEVEL%
if %SCRIPT_EXIT% neq 0 (
    echo.
    echo [Error] Photobooth restart exited with code %SCRIPT_EXIT%.
    pause
)
