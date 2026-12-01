@echo off
rem Sets EVEJS to the newest EveJS folder in EVE_HOME (default C:\EVE;
rem set EVE_HOME first to use another folder): evejs-<version>, the
rem highest version that has a compose.yaml). Every Playerbots helper uses it,
rem so they only ever act on the newest EveJS, wherever they are started from.
if not defined EVE_HOME set "EVE_HOME=C:\EVE"
set "EVEJS="
for /f "delims=" %%D in ('dir /b /ad /o-n "%EVE_HOME%\evejs-2*" 2^>nul') do (
  if not defined EVEJS if exist "%EVE_HOME%\%%D\compose.yaml" if exist "%EVE_HOME%\%%D\config\version.json" set "EVEJS=%EVE_HOME%\%%D"
)
if not defined EVEJS (
  echo No EveJS folder found in %EVE_HOME% ^(expected %EVE_HOME%\evejs-^<version^>^).
  exit /b 1
)
exit /b 0
