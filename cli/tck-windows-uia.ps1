# cli/tck-windows-uia.ps1 — probe UIA del harness T6 Windows (ADR-0220).
# Observa el host por la API de accesibilidad real de la plataforma
# (equivalente al uiautomator dump de Android y al AT-SPI de Linux):
# árbol, ControlType, nombres, BoundingRectangle (pantalla) y patrones.
#
# Uso (corre DENTRO del guest Windows — el orquestador lo invoca por el
# job server):
#   tck-windows-uia.ps1 dump <pid>         → JSON [{name,role,x,y,w,h,text}]
#   tck-windows-uia.ps1 focus <pid> <name> → SetFocus/click al centro
#   tck-windows-uia.ps1 type <pid> <name> <s> → foco + SendKeys del texto
#   tck-windows-uia.ps1 click <x> <y>      → mouse_event b1 en (x,y)
#   tck-windows-uia.ps1 wheel <x> <y> <n>  → n notches MOUSEEVENTF_WHEEL
#   tck-windows-uia.ps1 shot <x> <y> <w> <h> <out.png>
#   tck-windows-uia.ps1 resize <pid> <w> <h> → MoveWindow en la ventana
#   tck-windows-uia.ps1 keys <combo>       → SendKeys ("^s", "{ENTER}"…)
#   tck-windows-uia.ps1 longpress <x> <y> <ms>
#   tck-windows-uia.ps1 drag <x1> <y1> <x2> <y2> <pasos>
#
# Todo emite JSON por stdout; errores a stderr + exit 1.

param([Parameter(Mandatory=$true)][string]$Cmd,
      [Parameter(ValueFromRemainingArguments=$true)][string[]]$Rest)

# El agente captura esta stdout decodificando UTF-8; con el codepage OEM
# por defecto (CP850) un '→' sale como byte 0x1A y llega como U+001A.
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$sig = @'
using System;
using System.Runtime.InteropServices;
public class U32T {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,int x,int y,int d,int e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr i,int x,int y,int cx,int cy,uint f);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int hh,bool r);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point p);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h,out int p);
  [StructLayout(LayoutKind.Sequential)] public struct MI { public int dx,dy,d,du; public int dwF,time; public IntPtr ex; }
  [StructLayout(LayoutKind.Sequential)] public struct INP { public int type; public MI mi; }
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INP[] p, int cb);
  public const uint LD=0x02, LU=0x04, WHEEL=0x0800;
}
'@
Add-Type -TypeDefinition $sig -ReferencedAssemblies @(
  'System.Windows.Forms','System.Drawing','UIAutomationClient','UIAutomationTypes')

function Fail($m) { [Console]::Error.WriteLine($m); exit 1 }

$auto = [System.Windows.Automation.AutomationElement]
$pt = [System.Windows.Automation.PropertyCondition]

function AppWindow([int]$pid_) {
  $w = $auto::RootElement.FindFirst(
    [System.Windows.Automation.TreeScope]::Children,
    (New-Object $pt($auto::ProcessIdProperty, $pid_)))
  if (-not $w) { Fail "ventana no encontrada: pid $pid_" }
  return $w
}

function NodeInfo($el, [int]$depth) {
  $c = $el.Current
  $o = [ordered]@{
    name = [string]$c.Name
    role = ($c.ControlType.ProgrammaticName -replace '^ControlType\.','')
    depth = $depth
  }
  try { $o.lct = [string]$c.LocalizedControlType } catch {}
  try {
    $r = $c.BoundingRectangle
    $o.x = [int]$r.X; $o.y = [int]$r.Y; $o.w = [int]$r.Width; $o.h = [int]$r.Height
  } catch {}
  try {
    $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ($vp) { $o.value = [string]$vp.Current.Value }
  } catch {}
  try {
    if ($el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)) {
      $o.text = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(-1)
    } else {
      $o.text = [string]$c.Name
    }
  } catch { $o.text = [string]$c.Name }
  return $o
}

$tw = [System.Windows.Automation.TreeWalker]::ControlViewWalker
function Walk($el, [int]$depth, $acc) {
  if ($depth -gt 24 -or $null -eq $el) { return }
  try {
    [void]$acc.Add((NodeInfo $el $depth))
    # ControlViewWalker: la vista real de a11y — salta wrappers
    # no-control y poda accessible=false (misma semántica que AT-SPI /
    # uiautomator importantForA11y). FindAll(Children, cond) NO sirve:
    # no desciende por hijos que no matchean la condición.
    $k = $tw.GetFirstChild($el)
    while ($k) { Walk $k ($depth + 1) $acc; $k = $tw.GetNextSibling($k) }
  } catch { }
}

function FindNamed($win, [string]$name) {
  return $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants,
    (New-Object $pt($auto::NameProperty, $name)))
}

function FocusTarget($el) {
  # El `label` vive en el wrapper Custom; el control interactivo real
  # (Edit, Button…) es el primer descendiente con un patrón de entrada.
  foreach ($patt in @(
      [System.Windows.Automation.ValuePattern]::Pattern,
      [System.Windows.Automation.InvokePattern]::Pattern,
      [System.Windows.Automation.TogglePattern]::Pattern,
      [System.Windows.Automation.SelectionItemPattern]::Pattern)) {
    try {
      if ($el.GetCurrentPattern($patt)) { return $el }
    } catch {}
  }
  try {
    $d = $el.FindFirst([System.Windows.Automation.TreeScope]::Descendants,
      (New-Object $pt($auto::IsEnabledProperty, $true)))
    if ($d) {
      foreach ($patt in @(
          [System.Windows.Automation.ValuePattern]::Pattern,
          [System.Windows.Automation.InvokePattern]::Pattern,
          [System.Windows.Automation.TogglePattern]::Pattern,
          [System.Windows.Automation.SelectionItemPattern]::Pattern)) {
        try { if ($d.GetCurrentPattern($patt)) { return $d } } catch {}
      }
      return $d
    }
  } catch {}
  return $el
}

function ClickXY([int]$x, [int]$y) {
  [U32T]::SetCursorPos($x, $y) | Out-Null
  [U32T]::mouse_event([U32T]::LD, 0, 0, 0, 0)
  Start-Sleep -Milliseconds 60
  [U32T]::mouse_event([U32T]::LU, 0, 0, 0, 0)
}

function RaiseApp($win) {
  # Los pixels/SendKeys/clicks del harness leen la pantalla real; una
  # consola encima convierte todo en [12,12,12]. El exe es subsystem
  # console: al lanzarlo sin consola heredable Windows 11 abre su
  # terminal por defecto (WindowsTerminal) encima de la app — hay que
  # ocultarlo. SetForegroundWindow se bloquea desde procesos en
  # background: solo HWND_TOPMOST deja la app por encima.
  Get-Process WindowsTerminal -ErrorAction SilentlyContinue |
    ForEach-Object { [U32T]::ShowWindow($_.MainWindowHandle, 0) | Out-Null }
  $h = [IntPtr]$win.Current.NativeWindowHandle
  # El raise fija la posición para que los px del harness sean
  # deterministas — la ventana debe quedar ENTERA dentro de la pantalla
  # (los nodos a x>ScreenWidth no existen en el framebuffer: px=negro).
  $sw = [Windows.Forms.SystemInformation]::PrimaryMonitorSize.Width
  $sh = [Windows.Forms.SystemInformation]::PrimaryMonitorSize.Height
  $wr = $win.Current.BoundingRectangle
  $x = [Math]::Max(0, [Math]::Min(40, $sw - $wr.Width - 10))
  $y = [Math]::Max(0, [Math]::Min(40, $sh - $wr.Height - 60))
  [U32T]::ShowWindow($h, 9) | Out-Null
  [U32T]::SetWindowPos($h, [IntPtr](-1), $x, $y, 0, 0, 1) | Out-Null
  [U32T]::SetForegroundWindow($h) | Out-Null
}

function ClickCenter($el) {
  $r = $el.Current.BoundingRectangle
  ClickXY ([int]($r.X + $r.Width / 2)) ([int]($r.Y + $r.Height / 2))
}

switch ($Cmd) {
  'dump' {
    $win = AppWindow ([int]$Rest[0])
    $acc = New-Object System.Collections.ArrayList
    Walk $win 0 $acc
    # ArrayList → JSON plano
    $arr = @($acc)
    ConvertTo-Json -Compress -Depth 4 @(if ($arr.Count -eq 1) { ,$arr[0] } else { $arr })
  }
  'focus' {
    $win = AppWindow ([int]$Rest[0])
    RaiseApp $win
    $el = FindNamed $win $Rest[1]
    if (-not $el) { Fail "nodo no encontrado: $($Rest[1])" }
    $el = FocusTarget $el
    try { $el.SetFocus(); ConvertTo-Json -Compress @{focused=$Rest[1]}; break } catch {}
    ClickCenter $el
    ConvertTo-Json -Compress @{focused=$Rest[1]}
  }
  'type' {
    $win = AppWindow ([int]$Rest[0])
    RaiseApp $win
    $el = FindNamed $win $Rest[1]
    if (-not $el) { Fail "nodo no encontrado: $($Rest[1])" }
    $el = FocusTarget $el
    # SendKeys va al foco OS, no al foco UIA — un click real lleva las
    # dos cosas al control (además de caret), igual que un usuario.
    ClickCenter $el
    Start-Sleep -Milliseconds 300
    try { $el.SetFocus() } catch {}
    $txt = $Rest[2] -replace '([+^%~(){}\[\]])', '{$1}'
    [System.Windows.Forms.SendKeys]::SendWait($txt)
    ConvertTo-Json -Compress @{typed=$Rest[2]}
  }
  'click' { ClickXY ([int]$Rest[0]) ([int]$Rest[1])
            ConvertTo-Json -Compress @{clicked=@([int]$Rest[0],[int]$Rest[1])} }
  'raise' {
    $win = AppWindow ([int]$Rest[0])
    RaiseApp $win
    ConvertTo-Json -Compress @{raised=$Rest[0]; hwnd=[int64]$win.Current.NativeWindowHandle}
  }
  'at' {
    # qué ventana está realmente en (x,y) — diagnóstico de z-order.
    $h = [U32T]::WindowFromPoint((New-Object System.Drawing.Point([int]$Rest[0],[int]$Rest[1])))
    $wp = 0
    [U32T]::GetWindowThreadProcessId($h, [ref]$wp) | Out-Null
    $pn = (Get-Process -Id $wp -ErrorAction SilentlyContinue).ProcessName
    ConvertTo-Json -Compress @{x=[int]$Rest[0]; y=[int]$Rest[1]; hwnd=[int64]$h; pid=$wp; proc=$pn}
  }
  'props' {
    $win = AppWindow ([int]$Rest[0])
    $el = FindNamed $win $Rest[1]
    if (-not $el) { Fail "nodo no encontrado: $($Rest[1])" }
    $c = $el.Current
    $r = $c.BoundingRectangle
    ConvertTo-Json -Compress ([ordered]@{
      name=$c.Name; ct=$c.ControlType.ProgrammaticName; cls=$c.ClassName;
      off=$c.IsOffscreen; en=$c.IsEnabled; rect="$($r.X),$($r.Y),$($r.Width)x$($r.Height)" })
  }
  'wheel' {
    [U32T]::SetCursorPos([int]$Rest[0], [int]$Rest[1]) | Out-Null
    $n = [int]$Rest[2]
    for ($i = 0; $i -lt [Math]::Abs($n); $i++) {
      [U32T]::mouse_event([U32T]::WHEEL, 0, 0, $(if ($n -gt 0) { 120 } else { -120 }), 0)
      Start-Sleep -Milliseconds 120
    }
    ConvertTo-Json -Compress @{wheeled=@([int]$Rest[0],[int]$Rest[1],$n)}
  }
  'px' {
    # Pixel de pantalla en (x,y) — evidencia sin mover PNGs al host.
    $bmp = New-Object System.Drawing.Bitmap 1, 1
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen([int]$Rest[0], [int]$Rest[1], 0, 0,
                     (New-Object System.Drawing.Size 1, 1))
    $c = $bmp.GetPixel(0, 0)
    $g.Dispose(); $bmp.Dispose()
    ConvertTo-Json -Compress @{rgb=@($c.R,$c.G,$c.B)}
  }
  'shot' {
    $x=[int]$Rest[0]; $y=[int]$Rest[1]; $w=[int]$Rest[2]; $h=[int]$Rest[3]
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $w, $h))
    $bmp.Save($Rest[4], [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    ConvertTo-Json -Compress @{shot=$Rest[4]; size=@($w,$h)}
  }
  'resize' {
    $p = Get-Process -Id ([int]$Rest[0]) -ErrorAction SilentlyContinue
    if (-not $p) { Fail "proceso no encontrado: $($Rest[0])" }
    [U32T]::MoveWindow($p.MainWindowHandle, 40, 40, [int]$Rest[1], [int]$Rest[2], $true) | Out-Null
    ConvertTo-Json -Compress @{resized=@([int]$Rest[1],[int]$Rest[2])}
  }
  'keys' {
    [System.Windows.Forms.SendKeys]::SendWait($Rest[0])
    ConvertTo-Json -Compress @{keys=$Rest[0]}
  }
  'longpress' {
    $x=[int]$Rest[0]; $y=[int]$Rest[1]
    [U32T]::SetCursorPos($x, $y) | Out-Null
    [U32T]::mouse_event([U32T]::LD, 0, 0, 0, 0)
    Start-Sleep -Milliseconds ([int]$Rest[2])
    [U32T]::mouse_event([U32T]::LU, 0, 0, 0, 0)
    ConvertTo-Json -Compress @{longpress=@($x,$y,[int]$Rest[2])}
  }
  'drag' {
    $x1=[int]$Rest[0]; $y1=[int]$Rest[1]; $x2=[int]$Rest[2]; $y2=[int]$Rest[3]
    $steps = [Math]::Max(1, [int]$Rest[4])
    # SendInput (MOVE|ABSOLUTE): SetCursorPos no genera PointerMoved en
    # el stack de punteros de WinUI 3 (los clicks sí pasan por
    # WM_LBUTTON* — el move sintético solo WM_MOUSEMOVE, que la isla
    # no traduce a pointer).
    $sw=[Windows.Forms.SystemInformation]::PrimaryMonitorSize.Width
    $sh=[Windows.Forms.SystemInformation]::PrimaryMonitorSize.Height
    $mi = { param($x,$y,$f)
      $i = New-Object U32T+INP
      $i.type = 0
      $i.mi.dx = [int]($x * 65535 / ($sw - 1))
      $i.mi.dy = [int]($y * 65535 / ($sh - 1))
      $i.mi.dwF = $f -bor 0x8000
      return ,@($i)
    }
    [U32T]::SendInput(1, (& $mi $x1 $y1 0x0001), 40) | Out-Null
    Start-Sleep -Milliseconds 50
    [U32T]::mouse_event([U32T]::LD, 0, 0, 0, 0)
    Start-Sleep -Milliseconds 50
    for ($i = 1; $i -le $steps; $i++) {
      $px = $x1 + ($x2-$x1)*$i/$steps
      $py = $y1 + ($y2-$y1)*$i/$steps
      [U32T]::SendInput(1, (& $mi $px $py 0x0001), 40) | Out-Null
      Start-Sleep -Milliseconds 20
    }
    [U32T]::mouse_event([U32T]::LU, 0, 0, 0, 0)
    ConvertTo-Json -Compress @{drag=@($x1,$y1,$x2,$y2,$steps)}
  }
  default { Fail "cmd desconocido: $Cmd" }
}
