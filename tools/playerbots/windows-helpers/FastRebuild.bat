@echo off
rem Fast rebuild: rebuild the EveJS image with the current Playerbots code and
rem restart only the brain and the dashboard/bots containers (about a minute).
rem The server keeps running, so this is for changes to the brain or the
rem dashboard (addons\playerbots). Changes to server files need the full
rem RebuildPlayerbots.bat; this one says so when it finds any.
rem Log Claude can read: <newest EveJS>\_local\playerbots-fast-rebuild.log
rem Always targets the NEWEST EveJS folder in EVE_HOME (default C:\EVE), never an older one.
setlocal
call "%~dp0find-newest.cmd" || (pause & exit /b 1)
cd /d "%EVEJS%"
set "LOG=%EVEJS%\_local\playerbots-fast-rebuild.log"
set "COMPOSE=docker compose -f compose.yaml -f addons/playerbots/compose.override.yaml"
set "PY=python"
where python >nul 2>&1 || set "PY=py -3"
echo Fast rebuild of the brain and dashboard in %EVEJS%
echo Fast rebuild started %date% %time% in %cd% > "%LOG%"
echo. >> "%LOG%"
echo == fast rebuild >> "%LOG%"
echo Rebuilding the image and restarting the brain and dashboard; about a minute. Progress goes to %LOG%
rem A loading bar while it runs (progress.ps1); the output still goes to the log.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0progress.ps1" -Log "%LOG%" -Mode fast -Command "%PY% addons\playerbots\playerbots.py rebuild . --bots-only"
if errorlevel 9009 %PY% addons\playerbots\playerbots.py rebuild . --bots-only >> "%LOG%" 2>&1
echo fast rebuild exit code %errorlevel% >> "%LOG%"

echo. >> "%LOG%"
echo == containers >> "%LOG%"
%COMPOSE% ps --all >> "%LOG%" 2>&1

echo. >> "%LOG%"
echo == brain log >> "%LOG%"
%COMPOSE% logs --tail 40 playerbots-brain >> "%LOG%" 2>&1

echo. >> "%LOG%"
echo == bots log >> "%LOG%"
%COMPOSE% logs --tail 20 playerbots-addon >> "%LOG%" 2>&1

echo Finished %date% %time% >> "%LOG%"
type "%LOG%"
pause
