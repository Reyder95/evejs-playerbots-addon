Playerbots helpers. Each one finds the newest EveJS folder in EVE_HOME
(EVE_HOME\evejs-<version>, highest version with a compose.yaml) and acts only
on that one, wherever it is started from. EVE_HOME is C:\EVE unless you set
it first (for example: set EVE_HOME=D:\Games\EVE). Keep find-newest.cmd and progress.ps1 in
the same folder as the helpers; they call it from there.

  RebuildPlayerbots.bat   rebuild the image with the current code and start
                          server, brain and bots (20-30 minutes); saves the
                          server's startup log to _local\playerbots-boot.log
  FastRebuild.bat         rebuild the image and restart only the brain and the
                          dashboard (about a minute); the server keeps running.
                          For brain or dashboard changes; server file changes
                          need RebuildPlayerbots.bat (it tells you)
  StartPlayerbots.bat     start server (if needed), brain and bots; waits up
                          to 30 minutes for a large world to start
  PlayerbotsLogs.bat      save recent logs to <EveJS>\_local\playerbots-logs.txt
  progress.ps1            the loading bar both rebuilds show while they run (keep
                          it next to them; without it they run as before)

The copies in the newest EveJS folder are the same scripts. Older EveJS
folders have theirs disabled (renamed to *.disabled-old-version), because they
share the Docker image and project with the live server.
