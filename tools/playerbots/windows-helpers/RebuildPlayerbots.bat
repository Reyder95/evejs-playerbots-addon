@echo off
rem Rebuild the EveJS image with the current Playerbots code, start the
rem server, the brain and the bots, and write everything to a log Claude can
rem read: <newest EveJS>\_local\playerbots-rebuild.log
rem Always targets the NEWEST EveJS folder in EVE_HOME (default C:\EVE), never an older one.
setlocal
call "%~dp0find-newest.cmd" || (pause & exit /b 1)
cd /d "%EVEJS%"
set "LOG=%EVEJS%\_local\playerbots-rebuild.log"
set "COMPOSE=docker compose -f compose.yaml -f addons/playerbots/compose.override.yaml"
set "PY=python"
where python >nul 2>&1 || set "PY=py -3"
echo Rebuilding Playerbots in %EVEJS%
echo Rebuild started %date% %time% in %cd% > "%LOG%"
echo. >> "%LOG%"
echo == tools >> "%LOG%"
%PY% --version >> "%LOG%" 2>&1
docker version --format "docker {{.Server.Version}}" >> "%LOG%" 2>&1
docker compose ls >> "%LOG%" 2>&1
type "%EVEJS%\config\version.json" >> "%LOG%" 2>&1

echo. >> "%LOG%"
echo == rebuild >> "%LOG%"
echo Rebuilding; this takes 20-30 minutes (FastRebuild.bat is about a minute for brain or dashboard changes). Progress goes to %LOG%
rem A loading bar while it runs (progress.ps1); the output still goes to the log.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0progress.ps1" -Log "%LOG%" -Mode full -Command "%PY% addons\playerbots\playerbots.py rebuild . --wait-timeout 1800"
if errorlevel 9009 %PY% addons\playerbots\playerbots.py rebuild . --wait-timeout 1800 >> "%LOG%" 2>&1
echo rebuild exit code %errorlevel% >> "%LOG%"

echo. >> "%LOG%"
echo == server boot >> "%LOG%"
rem The server's whole startup, with timestamps, to find what makes it slow:
rem <newest EveJS>\_local\playerbots-boot.log. The milestones go here too.
%COMPOSE% logs --no-color --timestamps --tail 60000 server > "%EVEJS%\_local\playerbots-boot.log" 2>&1
echo full startup log: %EVEJS%\_local\playerbots-boot.log >> "%LOG%"
findstr /C:"[Startup]" /C:" DB " /C:"acquired persistence owner" /C:"ready" /C:"listening" "%EVEJS%\_local\playerbots-boot.log" >> "%LOG%" 2>nul

echo. >> "%LOG%"
echo == image >> "%LOG%"
docker image inspect evejs-local --format "evejs-local created {{.Created}}" >> "%LOG%" 2>&1
echo new code in the image (each count should be 1 or more): >> "%LOG%"
%COMPOSE% run --rm --no-deps --entrypoint sh server -c "grep -c gmAssistEnabled /app/server/src/services/playerbots/playerBotConfigurationRuntime.js; grep -c EVEJS_SERVER_MAX_OLD_SPACE_MB /app/docker/entrypoint.sh; grep -o 'evejsVersion.: .[0-9.]*' /app/config/version.json" >> "%LOG%" 2>&1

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
