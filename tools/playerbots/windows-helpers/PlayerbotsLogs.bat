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
echo == features and summaries, 24 hours >> "%OUT%"
%COMPOSE% logs --since 24h --no-color server 2>&1 | findstr /l /c:"[FeatureSummary]" /c:"[Feature:" | findstr /l /v /c:"INDUSTRY_BLUEPRINT_SETTLEMENT" >> "%OUT%"
echo == server health, 12 hours >> "%OUT%"
%COMPOSE% logs --since 12h --no-color server 2>&1 | findstr /l /c:"Space tick held" /c:"Heap (hourly)" /c:"[PlayerBots] Memory:" /c:"left in space out of sight" /c:"Slow save of" >> "%OUT%"
echo == server, last 400 lines >> "%OUT%"
%COMPOSE% logs --no-color --tail 400 server >> "%OUT%" 2>&1
echo == brain >> "%OUT%"
%COMPOSE% logs --since 30m --no-color --tail 100 playerbots-brain >> "%OUT%" 2>&1
echo == add-on >> "%OUT%"
%COMPOSE% logs --since 30m --no-color --tail 100 playerbots-addon >> "%OUT%" 2>&1
echo Saved %EVEJS%\%OUT%
timeout /t 3 >nul
