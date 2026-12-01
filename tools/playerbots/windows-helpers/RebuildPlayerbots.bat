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
echo Rebuilding; this takes 10-20 minutes. Progress goes to %LOG%
%PY% addons\playerbots\playerbots.py rebuild . --wait-timeout 1800 >> "%LOG%" 2>&1
echo rebuild exit code %errorlevel% >> "%LOG%"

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
