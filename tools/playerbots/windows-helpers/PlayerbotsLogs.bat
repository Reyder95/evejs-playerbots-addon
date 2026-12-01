@echo off
rem Saves recent server, brain and add-on logs of the NEWEST EveJS folder in
rem EVE_HOME (default C:\EVE) to <newest EveJS>\_local\playerbots-logs.txt.
setlocal
call "%~dp0find-newest.cmd" || (pause & exit /b 1)
cd /d "%EVEJS%"
set "COMPOSE=docker compose -f compose.yaml -f addons/playerbots/compose.override.yaml"
set "OUT=_local\playerbots-logs.txt"
echo == %DATE% %TIME% %EVEJS% > "%OUT%"
echo == containers >> "%OUT%"
%COMPOSE% ps --all >> "%OUT%" 2>&1
echo == server crashes and errors, 2 hours >> "%OUT%"
%COMPOSE% logs --since 2h --no-color server 2>&1 | findstr /i "uncaught ERROR FATAL heap Killed exited lease Provisioning Director exception at.*\.js" >> "%OUT%"
echo == server, last 400 lines >> "%OUT%"
%COMPOSE% logs --no-color --tail 400 server >> "%OUT%" 2>&1
echo == brain >> "%OUT%"
%COMPOSE% logs --since 30m --no-color --tail 100 playerbots-brain >> "%OUT%" 2>&1
echo == add-on >> "%OUT%"
%COMPOSE% logs --since 30m --no-color --tail 100 playerbots-addon >> "%OUT%" 2>&1
echo Saved %EVEJS%\%OUT%
timeout /t 3 >nul
