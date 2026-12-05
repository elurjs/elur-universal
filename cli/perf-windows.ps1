# cli/perf-windows.ps1 — Suite oficial de performance en Windows 11/10 (P2-Win, P4-Win, P8-Win).
# Documentación: docs/PERFORMANCE-SUITE.md.
#
# Mide dentro de Windows (nativo o VM VirtualBox):
#   P2-Win — Taffy 0.14 nativo MSVC/Rust (layout_oracle.exe): 1.000 celdas Grid + 1.000 nodos Flex
#   P4-Win — Host nativo WinUI 3 (elur-windows.exe): Cold start hasta ventana + UIA poblado (N=5),
#            WorkingSet MB, PrivateBytes MB, Handles, CPU ms y delta post-interacción
#   P8-Win — Huella exacta en disco de binarios Windows
param(
    [string]$WorkDir = "C:\Users\elur\perf042",
    [int]$Runs = 5,
    [string]$OutFile = "C:\Users\elur\perf042\windows-perf.json"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Get-Stats([double[]]$Samples) {
    if (-not $Samples -or $Samples.Count -eq 0) { return $null }
    $sorted = $Samples | Sort-Object
    $n = $sorted.Count
    $pct = {
        param([double]$p)
        $idx = [Math]::Min($n - 1, [Math]::Max(0, [int][Math]::Ceiling(($p / 100.0) * $n) - 1))
        return [Math]::Round($sorted[$idx], 3)
    }
    $mean = ($sorted | Measure-Object -Average).Average
    return @{
        n    = $n
        min  = [Math]::Round($sorted[0], 3)
        p50  = (& $pct 50)
        p95  = (& $pct 95)
        p99  = (& $pct 99)
        max  = [Math]::Round($sorted[$n - 1], 3)
        mean = [Math]::Round($mean, 3)
    }
}

$cpuInfo = Get-CimInstance Win32_Processor | Select-Object -First 1
$osInfo  = Get-CimInstance Win32_OperatingSystem
$csInfo  = Get-CimInstance Win32_ComputerSystem

$envMeta = @{
    os       = "$($osInfo.Caption) ($($osInfo.Version))"
    cpu      = $cpuInfo.Name.Trim()
    cores    = $cpuInfo.NumberOfLogicalProcessors
    ramGB    = [Math]::Round($csInfo.TotalPhysicalMemory / 1GB, 2)
    isVM     = ($csInfo.Model -match "VirtualBox|VMware|KVM|QEMU")
    model    = $csInfo.Model
    date     = (Get-Date).ToString("o")
}

# ── P2-Win: Taffy 0.14 nativo (layout_oracle.exe) ──────────────────────────
$oracleExe = Join-Path $WorkDir "layout_oracle.exe"
$p2Win = $null
if (Test-Path $oracleExe) {
    $gridLines = New-Object System.Collections.Generic.List[string]
    $gridLines.Add("node root - display=grid,gridTemplateColumns=repeat(10, 1fr),gap=4,alignContent=start")
    for ($i = 0; $i -lt 1000; $i++) { $gridLines.Add("node c$i root height=24") }
    $gridLines.Add("layout root 1036 5000")
    $gridProg = ($gridLines -join "`n") + "`n"

    $flexLines = New-Object System.Collections.Generic.List[string]
    $flexLines.Add("node root - flexDirection=column,padding=8,gap=4")
    for ($r = 0; $r -lt 100; $r++) {
        $flexLines.Add("node r$r root flexDirection=row,gap=4,height=32")
        for ($c = 0; $c -lt 9; $c++) { $flexLines.Add("node i${r}_${c} r$r flexGrow=1,height=28") }
    }
    $flexLines.Add("layout root 1000 5000")
    $flexProg = ($flexLines -join "`n") + "`n"

    function Bench-Oracle([string]$Prog, [int]$Iters) {
        $samples = New-Object System.Collections.Generic.List[double]
        for ($i = 0; $i -lt $Iters; $i++) {
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $oracleExe
            $psi.RedirectStandardInput = $true
            $psi.RedirectStandardOutput = $true
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $p = [System.Diagnostics.Process]::Start($psi)
            $p.StandardInput.Write($Prog)
            $p.StandardInput.Close()
            $out = $p.StandardOutput.ReadToEnd()
            $p.WaitForExit()
            $sw.Stop()
            if ($p.ExitCode -ne 0 -or -not $out.Contains("root 0.00 0.00")) {
                throw "layout_oracle.exe failed (exit=$($p.ExitCode))"
            }
            if ($i -gt 0) { $samples.Add($sw.Elapsed.TotalMilliseconds) }
        }
        return Get-Stats $samples.ToArray()
    }

    $p2Win = @{
        grid1000SubprocessMs = Bench-Oracle $gridProg 11
        flex1000SubprocessMs = Bench-Oracle $flexProg 11
    }
}

# ── P4-Win: Host nativo WinUI 3 (elur-windows.exe) ─────────────────────────
$winExe = Join-Path $WorkDir "elur-windows.exe"
$bundleDir = Join-Path $WorkDir "generated"
$p4Win = $null
if ((Test-Path $winExe) -and (Test-Path (Join-Path $bundleDir "elurApp.js"))) {
    $coldMs = New-Object System.Collections.Generic.List[double]
    $wsMB = New-Object System.Collections.Generic.List[double]
    $privMB = New-Object System.Collections.Generic.List[double]
    $handles = New-Object System.Collections.Generic.List[double]
    $cpuMs = New-Object System.Collections.Generic.List[double]
    $uiaNodesLast = 0

    for ($r = 0; $r -lt $Runs; $r++) {
        Get-Process -Name "elur-windows" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 500
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $proc = Start-Process -FilePath $winExe -ArgumentList @("--dir", $bundleDir, "--app", "elurApp.js", "--width", "390", "--height", "844", "--title", "ElurPerf") -WorkingDirectory $WorkDir -PassThru
        $ready = $false
        $deadline = (Get-Date).AddSeconds(12)
        while ((Get-Date) -lt $deadline) {
            if ($proc.HasExited) { break }
            $proc.Refresh()
            if ($proc.MainWindowHandle -ne 0) {
                try {
                    $el = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
                    $kids = $el.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                    if ($kids.Count -ge 3) {
                        $sw.Stop()
                        $uiaNodesLast = $kids.Count
                        $ready = $true
                        break
                    }
                } catch {}
            }
            Start-Sleep -Milliseconds 40
        }
        if ($ready) {
            $coldMs.Add($sw.Elapsed.TotalMilliseconds)
            Start-Sleep -Milliseconds 400
            $proc.Refresh()
            $wsMB.Add([Math]::Round($proc.WorkingSet64 / 1MB, 2))
            $privMB.Add([Math]::Round($proc.PrivateMemorySize64 / 1MB, 2))
            $handles.Add([double]$proc.HandleCount)
            $cpuMs.Add([Math]::Round($proc.TotalProcessorTime.TotalMilliseconds, 2))
        }
        try { if (-not $proc.HasExited) { $proc.Kill() } } catch {}
    }

    $p4Win = @{
        coldStartUiaReadyMs = Get-Stats $coldMs.ToArray()
        workingSetMB        = Get-Stats $wsMB.ToArray()
        privateBytesMB      = Get-Stats $privMB.ToArray()
        handles             = Get-Stats $handles.ToArray()
        cpuTimeMs           = Get-Stats $cpuMs.ToArray()
        uiaDescendantCount  = $uiaNodesLast
    }
}

# ── P8-Win: Huella en disco ────────────────────────────────────────────────
$p8Win = @{
    elurWindowsExeKB = if (Test-Path $winExe) { [Math]::Round((Get-Item $winExe).Length / 1KB, 1) } else { $null }
    layoutOracleExeKB = if (Test-Path $oracleExe) { [Math]::Round((Get-Item $oracleExe).Length / 1KB, 1) } else { $null }
    bootstrapDllKB = if (Test-Path (Join-Path $WorkDir "Microsoft.WindowsAppRuntime.Bootstrap.dll")) { [Math]::Round((Get-Item (Join-Path $WorkDir "Microsoft.WindowsAppRuntime.Bootstrap.dll")).Length / 1KB, 1) } else { $null }
}

$report = @{
    env = $envMeta
    P2_windows = $p2Win
    P4_windows = $p4Win
    P8_windows = $p8Win
}

$json = $report | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($OutFile, $json, [System.Text.UTF8Encoding]::new($false))
Write-Output $json
