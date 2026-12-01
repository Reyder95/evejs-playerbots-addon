@echo off
rem Starts the server (if needed), waits until it is healthy (up to 30 minutes;
rem a large world takes a while), then the brain and the bots. Always the
rem NEWEST EveJS folder in EVE_HOME (default C:\EVE). Log: <newest EveJS>\_local\playerbots-start.log
setlocal
call "%~dp0find-newest.cmd" || (pause & exit /b 1)
cd /d "%EVEJS%"
set "PY=python"
where python >nul 2>&1 || set "PY=py -3"
set "LOG=%EVEJS%\_local\playerbots-start.log"
echo Starting Playerbots in %EVEJS%
echo Start %date% %time% in %EVEJS% > "%LOG%"
%PY% addons\playerbots\playerbots.py start . --wait-timeout 1800 >> "%LOG%" 2>&1
echo start exit code %errorlevel% >> "%LOG%"
docker ps -a --format "{{.Names}} | {{.Status}}" >> "%LOG%" 2>&1
type "%LOG%"
pause
