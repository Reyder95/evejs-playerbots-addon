# A loading bar for the Playerbots rebuild helpers.
#
# Runs one command with its output appended to the log (as before), and while
# it runs draws a bar in the window from what the log says:
#   - the image build: Docker's own step counter ([ 5/14 ]),
#   - waiting for the server to report healthy (a full rebuild): by time, as
#     the server takes about 7 to 11 minutes to boot,
#   - done when the command finishes.
# The bar never goes backwards and stops at 99% until the command ends.
# Exit code: the command's.
param(
  [Parameter(Mandatory = $true)][string]$Log,
  [Parameter(Mandatory = $true)][string]$Command,
  [ValidateSet("full", "fast")][string]$Mode = "full"
)

$ErrorActionPreference = "SilentlyContinue"
$width = 40
$started = Get-Date
$shown = 0
$label = "Starting"

# Share of the bar for each phase.
if ($Mode -eq "full") { $buildEnd = 55; $waitEnd = 97; $bootSeconds = 600 } else { $buildEnd = 85; $waitEnd = 97; $bootSeconds = 60 }

function Draw([int]$percent, [string]$text) {
  $filled = [math]::Floor($width * $percent / 100)
  $bar = ("#" * $filled).PadRight($width, "-")
  $elapsed = (Get-Date) - $started
  $time = "{0:mm\:ss}" -f $elapsed
  if ($elapsed.TotalHours -ge 1) { $time = "{0:h\:mm\:ss}" -f $elapsed }
  $line = "`r[$bar] {0,3}%  $time  $text" -f $percent
  Write-Host ($line.PadRight(110).Substring(0, 110)) -NoNewline
}

# cmd /s /c "..." keeps the quotes inside the command line as they are.
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = "cmd.exe"
$info.Arguments = '/s /c "' + $Command + ' >> "' + $Log + '" 2>&1"'
$info.UseShellExecute = $false
$process = [System.Diagnostics.Process]::Start($info)
$waitStarted = $null
$position = 0
$buildPercent = 0

while (-not $process.HasExited) {
  Start-Sleep -Milliseconds 1000
  # Read only what the log gained since the last look.
  $new = ""
  try {
    $stream = [System.IO.File]::Open($Log, "Open", "Read", "ReadWrite")
    if ($stream.Length -gt $position) {
      $stream.Seek($position, "Begin") | Out-Null
      $reader = New-Object System.IO.StreamReader($stream)
      $new = $reader.ReadToEnd()
      $position = $stream.Length
    }
    $stream.Close()
  } catch { }
  foreach ($line in ($new -split "`n")) {
    $step = [regex]::Match($line, "\[\s*[\w.-]*\s*(\d+)/(\d+)\s*\]")
    if ($step.Success -and [int]$step.Groups[2].Value -gt 0) {
      $buildPercent = [math]::Max($buildPercent, [math]::Floor($buildEnd * [int]$step.Groups[1].Value / [int]$step.Groups[2].Value))
      $label = "Building the image (step $($step.Groups[1].Value) of $($step.Groups[2].Value))"
    }
    if ($line -match "Waiting for .* to report healthy") { $waitStarted = Get-Date; $label = "Starting the server (about 7-11 minutes)" }
    if ($line -match "is healthy") { $label = "Starting the brain and the bots" ; $waitStarted = $null; $buildPercent = $waitEnd }
    if ($line -match "Recreate|Recreated|Started|Starting" -and $Mode -eq "fast") { $label = "Restarting the brain and the dashboard" }
  }
  $percent = $buildPercent
  if ($waitStarted) {
    $waited = ((Get-Date) - $waitStarted).TotalSeconds
    $percent = [math]::Max($percent, $buildEnd + [math]::Floor(($waitEnd - $buildEnd) * [math]::Min(1, $waited / $bootSeconds)))
  }
  $percent = [math]::Min(99, [math]::Max($shown, $percent))
  $shown = $percent
  Draw $shown $label
}

$process.WaitForExit()
$code = $process.ExitCode
if ($code -eq 0) { Draw 100 "Done" } else { Draw $shown "Stopped with exit code $code (see the log)" }
Write-Host ""
exit $code
