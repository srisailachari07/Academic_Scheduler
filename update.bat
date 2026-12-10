@echo off
setlocal EnableExtensions
title UniSched updater

rem ---------------------------------------------------------------------------
rem  UniSched updater (Windows)
rem  1. Finds the newest UniSched*.zip in your Downloads folder or next to this folder
rem  2. Replaces ALL program files with the new version (old files are removed)
rem  3. Keeps your data folder, your .env settings and installed packages
rem  4. Backs up your data first, installs any new packages, deletes the zip
rem ---------------------------------------------------------------------------

rem Run from a temporary copy, so this file can itself be replaced during the update.
if /i not "%~1"=="--from-temp" (
  copy /y "%~f0" "%TEMP%\unisched_update_run.bat" >nul
  call "%TEMP%\unisched_update_run.bat" --from-temp "%~dp0"
  exit /b
)

set "PROJ=%~2"
if "%PROJ:~-1%"=="\" set "PROJ=%PROJ:~0,-1%"
if not exist "%PROJ%\server.js" goto :notproject
if not exist "%PROJ%\package.json" goto :notproject

echo.
echo  UniSched updater
echo  Project folder: %PROJ%
echo.

rem Is the server still running on port 3000?
netstat -ano | findstr /r /c:":3000 .*LISTENING" >nul
if not errorlevel 1 (
  echo  [!] The UniSched server seems to be running. Stop it first: press Ctrl+C in its window.
  echo.
  pause
  exit /b 1
)

rem Find the newest UniSched zip (Downloads, or the folder that contains the project)
set "ZIP="
for /f "usebackq delims=" %%Z in (`powershell -NoProfile -Command "Get-ChildItem -LiteralPath '%USERPROFILE%\Downloads','%PROJ%\..' -Filter 'UniSched*.zip' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName"`) do set "ZIP=%%Z"
if not defined ZIP (
  echo  [!] No UniSched*.zip found in "%USERPROFILE%\Downloads" or in the folder above the project.
  echo      Download the new version first, then run this again.
  echo.
  pause
  exit /b 1
)
echo  New version: %ZIP%
echo.

rem Extract to a temporary folder and check it
set "TMPD=%TEMP%\unisched_update_files"
if exist "%TMPD%\" rmdir /s /q "%TMPD%"
mkdir "%TMPD%"
tar -xf "%ZIP%" -C "%TMPD%"
if errorlevel 1 goto :badzip
if not exist "%TMPD%\unisched\server.js" goto :badzip

rem Back up the data file
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmm"`) do set "STAMP=%%D"
if exist "%PROJ%\data\unisched.db" (
  copy /y "%PROJ%\data\unisched.db" "%PROJ%\data\backup-%STAMP%.db" >nul
  echo  Backed up your database to data\backup-%STAMP%.db
)
if exist "%PROJ%\data\db.json" (
  copy /y "%PROJ%\data\db.json" "%PROJ%\data\backup-%STAMP%.json" >nul
  echo  Backed up your data to data\backup-%STAMP%.json
)

rem Replace program files. /MIR also removes files that are no longer in the new version.
rem data, node_modules, .git and .env are left untouched.
echo  Replacing program files...
robocopy "%TMPD%\unisched" "%PROJ%" /MIR /XD node_modules data .git /XF .env /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
if errorlevel 8 (
  echo  [!] Copying failed. Close any program using files in the project folder and try again.
  echo      Your data backup is in data\backup-%STAMP%.json
  pause
  exit /b 1
)

echo  Installing packages (if anything changed)...
pushd "%PROJ%"
call npm install --no-audit --no-fund
popd

rmdir /s /q "%TMPD%"

rem Remove the downloaded zip(s) so only the installed version is left
echo  Removing downloaded UniSched zip files...
powershell -NoProfile -Command "Get-ChildItem -LiteralPath '%USERPROFILE%\Downloads','%PROJ%\..' -Filter 'UniSched*.zip' -File -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ('   deleted ' + $_.FullName); Remove-Item -LiteralPath $_.FullName -Force }"

echo.
echo  Update complete. Your data and .env settings were kept.
echo  Start the app with:  npm start
echo  (First start after this update moves your data into the new SQLite database automatically.)
echo.
pause
exit /b 0

:notproject
echo  [!] Run update.bat from inside the UniSched project folder.
pause
exit /b 1

:badzip
echo  [!] "%ZIP%" is not a UniSched package or could not be extracted.
pause
exit /b 1
