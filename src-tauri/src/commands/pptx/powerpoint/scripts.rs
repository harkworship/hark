//! The PowerShell scripts that drive PowerPoint over COM.

/// PowerShell functions both scripts use. `Get-PowerPoint` lists each
/// running PowerPoint as `<id> <start ticks>`, so a reused process id is told
/// apart. `Get-ComTarget` names the PowerPoint a COM object talks to, from
/// its window, or '' when that cannot be told. `Test-ComLaunched` says
/// whether COM started a PowerPoint for an automation client: COM adds
/// `-Embedding` to its command line, and a PowerPoint the operator opened has
/// none. `Get-Launched` names the one PowerPoint COM started since `$before`,
/// or ''. None of this ran on Windows in Hark's tests.
#[cfg(any(target_os = "windows", test))]
macro_rules! powerpoint_processes {
    () => {
        r#"
function Get-PowerPoint {
  foreach ($p in @(Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)) {
    try { '{0} {1}' -f $p.Id, $p.StartTime.Ticks } catch {}
  }
}
function Get-ComTarget($app) {
  try {
    if (-not ('Hark.Win' -as [type])) {
      Add-Type -Namespace Hark -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);'
    }
    $procId = [uint32]0
    [void][Hark.Win]::GetWindowThreadProcessId([System.IntPtr][long]$app.HWND, [ref]$procId)
    $p = Get-Process -Id $procId -ErrorAction Stop
    if ($p.ProcessName -ne 'POWERPNT') { return '' }
    '{0} {1}' -f $p.Id, $p.StartTime.Ticks
  } catch { '' }
}
function Test-ComLaunched($proc) {
  try {
    $id = [int](([string]$proc -split ' ')[0])
    $line = (Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction Stop).CommandLine
    [bool]($line -match '(?i)[-/]embedding\b')
  } catch { $false }
}
function Get-Launched($before) {
  $new = @(Get-PowerPoint | Where-Object { $before -notcontains $_ })
  if ($new.Count -eq 1 -and (Test-ComLaunched $new[0])) { $new[0] } else { '' }
}
"#
    };
}

/// PowerShell script that drives PowerPoint to export every slide to a PNG.
/// Paths go in through environment variables so quoting and escaping can't
/// break them. It writes what it found to `export-state.txt` before it
/// attaches and again before it changes PowerPoint, so `CLEANUP_SCRIPT` can
/// put PowerPoint back when Hark stops this script part way. The lines are
/// the alert and macro settings, whether Hark owns the PowerPoint, that
/// process, and the processes running before the attach.
/// `HARK_PPTX_OWNED` names the PowerPoint an earlier export started and did
/// not quit. The script prints `OWNER <id> <ticks>` when Hark still owns a
/// PowerPoint after it, also when the attach failed.
#[cfg(any(target_os = "windows", test))]
pub(super) const RENDER_SCRIPT: &str = concat!(
    powerpoint_processes!(),
    r#"
$ErrorActionPreference = 'Stop'
$out = $env:HARK_PPTX_OUT
$state = Join-Path $out 'export-state.txt'
$before = @(Get-PowerPoint)
$listed = $before -join ','
# On record before the attach, so a stop while it hangs can still find a
# PowerPoint it started.
Set-Content -LiteralPath $state -Value @('', '', '', '', $listed)
try {
  $pp = New-Object -ComObject PowerPoint.Application
} catch {
  # The attach may have started PowerPoint and then failed. Hark owns that
  # one, or the earlier one while it still runs.
  $owner = Get-Launched $before
  if (-not $owner -and @(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) { $owner = $env:HARK_PPTX_OWNED }
  if ($owner) { Write-Output "OWNER $owner" }
  Remove-Item -LiteralPath $state -ErrorAction SilentlyContinue
  Write-Output 'POWERPOINT_UNAVAILABLE'
  exit 2
}
# PowerPoint runs as one process. The one this export got is the process
# behind its COM object. When that cannot be told, it is the process that is
# new since the attach, or else the only one running. Hark owns it when COM
# started it for this attach, or when an earlier export started it and it
# still runs. When neither is clear, Hark owns nothing.
$now = @(Get-PowerPoint)
$new = @($now | Where-Object { $before -notcontains $_ })
$used = Get-ComTarget $pp
if (-not $used) { if ($new.Count -eq 1) { $used = $new[0] } elseif ($new.Count -eq 0 -and $now.Count -eq 1) { $used = $now[0] } }
$launched = $new.Count -eq 1 -and $new[0] -eq $used -and (Test-ComLaunched $used)
$started = $used -ne '' -and ($launched -or $used -eq $env:HARK_PPTX_OWNED)
$pres = $null
$copy = $null
$alerts = $null
$security = $null
$quit = $false
try {
  # Record it before anything that can hang, so a stop still knows.
  Set-Content -LiteralPath $state -Value @('', '', "$started", $used, $listed)
  # PowerPoint may stay open for the operator, so put these back after. A
  # setting changes only once its value is on record. Without them a dialog
  # can stop the export or the deck's macros can run, so a read or a change
  # that fails ends the export.
  $alerts = $pp.DisplayAlerts
  $security = $pp.AutomationSecurity
  Set-Content -LiteralPath $state -Value @("$([int]$alerts)", "$([int]$security)", "$started", $used, $listed)
  $pp.DisplayAlerts = 1
  $pp.AutomationSecurity = 3
  $in = $env:HARK_PPTX_IN
  $w = [int]$env:HARK_PPTX_WIDTH
  # The operator may have source.pptx open from Edit in PowerPoint. Export
  # from a private copy, so closing it below can never close their window.
  $copy = Join-Path $out 'export.pptx'
  Copy-Item -LiteralPath $in -Destination $copy
  # Open: ReadOnly, Untitled=false, WithWindow=false
  $pres = $pp.Presentations.Open($copy, $true, $false, $false)
  $sw = [double]$pres.PageSetup.SlideWidth
  $sh = [double]$pres.PageSetup.SlideHeight
  $h = [int][math]::Round($w * $sh / $sw)
  $i = 0
  foreach ($slide in $pres.Slides) {
    $i++
    $name = 'slide{0:D3}.png' -f $i
    $slide.Export((Join-Path $out $name), 'PNG', $w, $h)
  }
  Write-Output ("OK {0} {1} {2}" -f $i, $w, $h)
} finally {
  if ($pres) { try { $pres.Close() } catch {} }
  if ($copy) { Remove-Item -LiteralPath $copy -ErrorAction SilentlyContinue }
  if ($null -ne $alerts) { try { $pp.DisplayAlerts = $alerts } catch {} }
  if ($null -ne $security) { try { $pp.AutomationSecurity = $security } catch {} }
  # Quit only a PowerPoint Hark owns, while no deck is open in it and it has
  # no window. The operator's own PowerPoint stays, even on its start screen.
  try { if ($started -and $pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true } } catch {}
  # Tell Hark which PowerPoint it owns now: this one if it did not quit it,
  # or the earlier one while it still runs.
  $owner = ''
  if ($started) {
    if (-not $quit) { $owner = $used }
  } elseif (@(Get-PowerPoint) -contains $env:HARK_PPTX_OWNED) {
    $owner = $env:HARK_PPTX_OWNED
  }
  if ($owner) { Write-Output "OWNER $owner" }
  Remove-Item -LiteralPath $state -ErrorAction SilentlyContinue
}
"#
);

/// PowerShell script that puts PowerPoint back after Hark stopped
/// `RENDER_SCRIPT` before its `finally` ran. It acts only on the PowerPoint
/// process the export recorded, while that process still runs with the same
/// start time and no other PowerPoint does, and only when its COM object
/// reaches that process. It closes the export copy, restores the two settings
/// from `export-state.txt`, and quits PowerPoint when Hark owns it and it has
/// no decks open and no window now. Each step runs on its own, so one that
/// fails does not skip the others. It prints QUIT, RESTORED, `PARTIAL
/// <steps>`, GONE, STUCK, UNKNOWN or UNCHANGED for `cleanup_note`, and after
/// that `OWNER <id> <ticks>` when it learnt which PowerPoint Hark owns.
#[cfg(any(target_os = "windows", test))]
pub(super) const CLEANUP_SCRIPT: &str = concat!(
    powerpoint_processes!(),
    r#"
$ErrorActionPreference = 'Stop'
$out = $env:HARK_PPTX_OUT
$statePath = Join-Path $out 'export-state.txt'
# The export writes this file before it attaches.
if (-not (Test-Path -LiteralPath $statePath)) { Write-Output 'UNCHANGED'; exit 0 }
$state = @(Get-Content -LiteralPath $statePath)
$used = [string]$state[3]
if (-not $used) {
  # The export stopped inside its attach. If that attach started PowerPoint,
  # Hark owns it. It does not answer, so leave it as it is.
  $launched = ''
  if (-not $state[2]) { $launched = Get-Launched @(([string]$state[4]) -split ',' | Where-Object { $_ }) }
  if ($launched) { Write-Output 'STUCK'; Write-Output "OWNER $launched"; exit 0 }
  Write-Output 'UNKNOWN'
  exit 0
}
# Attach only while the PowerPoint the export used runs and is the only one,
# so the attach reaches it. Start none when it has gone.
$before = @(Get-PowerPoint)
if ($before -notcontains $used) { Write-Output 'GONE'; exit 0 }
if ($before.Count -ne 1) { Write-Output 'UNKNOWN'; exit 0 }
$pp = New-Object -ComObject PowerPoint.Application
$target = Get-ComTarget $pp
$fresh = @(Get-PowerPoint | Where-Object { $before -notcontains $_ })
if ($target -ne $used -and ($target -or $fresh.Count -gt 0)) {
  # The attach reached another PowerPoint, or may have. Quit it only when
  # this attach started it: its COM object reaches a new process that COM
  # started. Leave every other PowerPoint as it is.
  $mine = $target -and $fresh -contains $target -and (Test-ComLaunched $target)
  $quit = $false
  if ($mine) { try { if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); $quit = $true } } catch {} }
  if (@(Get-PowerPoint) -contains $used) { Write-Output 'UNKNOWN' } else { Write-Output 'GONE' }
  if ($mine -and -not $quit) { Write-Output "OWNER $target" }
  exit 0
}
$failed = @()
$copy = Join-Path $out 'export.pptx'
try {
  foreach ($p in @($pp.Presentations)) {
    if ($p.FullName -eq $copy) { $p.Close() }
  }
} catch { $failed += 'close' }
if ($state[0]) { try { $pp.DisplayAlerts = [int]$state[0] } catch { $failed += 'alerts' } }
if ($state[1]) { try { $pp.AutomationSecurity = [int]$state[1] } catch { $failed += 'security' } }
# The third line says whether Hark owns this PowerPoint. Hark never quits
# a PowerPoint the operator started, or one with a window.
if ($state[2] -eq 'True') {
  try {
    if ($pp.Presentations.Count -eq 0 -and $pp.Visible -eq 0) { $pp.Quit(); Write-Output 'QUIT'; exit 0 }
  } catch { $failed += 'quit' }
}
if ($failed.Count -gt 0) { Write-Output ('PARTIAL ' + ($failed -join ' ')) } else { Write-Output 'RESTORED' }
"#
);
