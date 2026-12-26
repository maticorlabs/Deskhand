# Window operations of the helper: loaded when the first one is needed.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Automation;

public static class DeskhandWindows {
  delegate bool EnumProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  public static bool IsOwnWindow(IntPtr window) { return window != IntPtr.Zero && GetAncestor(window, 2) == window; }
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int name, out int value, int size);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
  // The style of the field itself, in case its description says nothing about a password.
  public static bool IsPasswordField(IntPtr window) {
    if (window == IntPtr.Zero) return false;
    var name = new StringBuilder(256);
    GetClassName(window, name, 256);
    return name.ToString().ToUpperInvariant().Contains("EDIT") && (GetWindowLong(window, -16) & 0x20) != 0;
  }
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr first, IntPtr second, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr first, string second, uint flags, uint timeout, out IntPtr result);
  static bool ClassContains(IntPtr window, string part) {
    if (window == IntPtr.Zero) return false;
    var name = new StringBuilder(256);
    GetClassName(window, name, 256);
    return name.ToString().ToUpperInvariant().Contains(part);
  }
  public static bool IsButton(IntPtr window) { return ClassContains(window, "BUTTON"); }
  public static bool IsWritable(IntPtr window) { return ClassContains(window, "EDIT") && (GetWindowLong(window, -16) & 0x800) == 0; }
  // Classic buttons take the click as a message. That needs neither focus nor a screen. False: the program has not answered yet.
  public static bool Press(IntPtr button) { IntPtr result; return SendMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero, 2, 3000, out result) != IntPtr.Zero; }
  // Replaces the whole text like typing would, so that the program notices the change and can undo it.
  public static bool Replace(IntPtr field, string text) {
    IntPtr result;
    if (SendMessage(field, 0x00B1, IntPtr.Zero, new IntPtr(-1), 2, 3000, out result) == IntPtr.Zero) return false;
    return SendMessage(field, 0x00C2, new IntPtr(1), text, 2, 10000, out result) != IntPtr.Zero;
  }
  struct Rect { public int Left, Top, Right, Bottom; }
  public class Entry { public long Handle; public string Title; public string Class; public int Pid; }

  public static bool HasDesktop() {
    IntPtr desktop = OpenInputDesktop(0, false, 0x0001);
    if (desktop == IntPtr.Zero) return false;
    CloseDesktop(desktop);
    return true;
  }
  public static Entry Describe(IntPtr window) {
    var title = new StringBuilder(512); var name = new StringBuilder(256); uint pid;
    GetWindowText(window, title, 512); GetClassName(window, name, 256);
    if (GetWindowThreadProcessId(window, out pid) == 0) return null;
    return new Entry { Handle = window.ToInt64(), Title = title.ToString(), Class = name.ToString(), Pid = (int)pid };
  }
  public static List<Entry> List() {
    var result = new List<Entry>();
    EnumWindows((window, data) => {
      int hidden = 0;
      if (!IsWindowVisible(window)) return true;
      DwmGetWindowAttribute(window, 14, out hidden, 4);
      if (hidden != 0) return true;
      var entry = Describe(window);
      if (entry != null && entry.Title.Length > 0) result.Add(entry);
      return true;
    }, IntPtr.Zero);
    return result;
  }
  public static bool Front(IntPtr window) {
    if (IsIconic(window)) ShowWindow(window, 9);
    if (GetForegroundWindow() == window) return true;
    uint pid; uint other = GetWindowThreadProcessId(GetForegroundWindow(), out pid); uint own = GetCurrentThreadId();
    AttachThreadInput(own, other, true);
    SetForegroundWindow(window);
    AttachThreadInput(own, other, false);
    for (int i = 0; i < 20 && GetForegroundWindow() != window; i++) System.Threading.Thread.Sleep(25);
    return GetForegroundWindow() == window;
  }
  // A click that opens a dialog may answer only when the dialog is closed, so nobody waits longer than three seconds.
  public static bool Click(AutomationElement element, string how) {
    var work = Task.Run(() => {
      if (how == "invoke") ((InvokePattern)element.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
      else if (how == "select") ((SelectionItemPattern)element.GetCurrentPattern(SelectionItemPattern.Pattern)).Select();
      else if (how == "toggle") ((TogglePattern)element.GetCurrentPattern(TogglePattern.Pattern)).Toggle();
      else {
        var pattern = (ExpandCollapsePattern)element.GetCurrentPattern(ExpandCollapsePattern.Pattern);
        if (pattern.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) pattern.Expand(); else pattern.Collapse();
      }
    });
    try { return work.Wait(3000); } catch (AggregateException error) { throw error.InnerException; }
  }
  public static byte[] Picture(IntPtr window) {
    Rect rect; GetWindowRect(window, out rect);
    int width = Math.Min(rect.Right - rect.Left, 4000), height = Math.Min(rect.Bottom - rect.Top, 4000);
    if (width < 1 || height < 1) return null;
    using (var image = new Bitmap(width, height)) {
      using (var graphics = Graphics.FromImage(image)) {
        IntPtr dc = graphics.GetHdc();
        bool ok = PrintWindow(window, dc, 2);
        graphics.ReleaseHdc(dc);
        if (!ok) return null;
      }
      using (var stream = new System.IO.MemoryStream()) { image.Save(stream, System.Drawing.Imaging.ImageFormat.Png); return stream.ToArray(); }
    }
  }
}
'@

# Reading and pressing controls goes through UI Automation and also works while the PC is locked or Remote Desktop is closed.
function Assert-Desktop {
    if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
        Stop-Step 'no_desktop' 'No desktop is available, so windows cannot be operated.' 'Deskhand must run in the session of a signed-in user.'
    }
}

# Keys need the desktop that is connected to a screen.
function Assert-Input {
    if (-not [DeskhandWindows]::HasDesktop()) {
        Stop-Step 'no_input' 'Keys cannot be pressed while the PC is locked or Remote Desktop is closed.' 'Use "Press a control" and "Enter text", which work without a screen.'
    }
}

# Without these descriptions Windows reports classic controls only as nameless areas.
$providers = [Reflection.Assembly]::LoadWithPartialName('UIAutomationClientsideProviders')
# The first call always fails inside PowerShell while Windows looks for its own default list; after that the table is accepted.
try { [Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($providers.GetName()) } catch { }
$table = $providers.GetType('UIAutomationClientsideProviders.UIAutomationClientSideProviders').GetField('ClientSideProviderDescriptionTable').GetValue($null)
[Windows.Automation.ClientSettings]::RegisterClientSideProviders($table)

function Get-Entry($entry, $front) {
    $process = $null; $path = ''
    try { $process = [Diagnostics.Process]::GetProcessById($entry.Pid) } catch { }
    if ($process) { try { $path = [string]$process.MainModule.FileName } catch { } }
    @{ handle = $entry.Handle; title = $entry.Title; class = $entry.Class; pid = $entry.Pid
       process = $(if ($process) { $process.ProcessName } else { '' }); path = $path; front = ($entry.Handle -eq $front) }
}

function Get-Window([long]$handle) {
    $entry = [DeskhandWindows]::Describe([IntPtr]$handle)
    if (-not $entry) { Stop-Step 'window_gone' 'The window does not exist any more.' }
    $entry
}

$elementCache = New-Object Windows.Automation.CacheRequest
foreach ($property in 'NameProperty', 'ControlTypeProperty', 'AutomationIdProperty', 'IsEnabledProperty', 'IsPasswordProperty', 'IsOffscreenProperty', 'RuntimeIdProperty', 'NativeWindowHandleProperty') {
    $elementCache.Add([Windows.Automation.AutomationElement]::$property)
}

function Get-Elements([long]$handle) {
    $null = Get-Window $handle
    $active = $elementCache.Activate()
    try {
        $root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$handle)
        , $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Automation]::ControlViewCondition)
    } catch [Windows.Automation.ElementNotAvailableException] { Stop-Step 'window_gone' 'The window does not exist any more.' }
    finally { $active.Dispose() }
}

# Windows lists the dialogs of a program among the controls of its main window. Returns the ids of everything in them.
function Get-DialogIds([long]$handle) {
    $ids = New-Object 'Collections.Generic.HashSet[string]'
    try {
        $root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$handle)
        $isWindow = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::Window)
        foreach ($child in $root.FindAll([Windows.Automation.TreeScope]::Children, $isWindow)) {
            if (-not [DeskhandWindows]::IsOwnWindow([IntPtr]$child.Current.NativeWindowHandle)) { continue }
            foreach ($element in $child.FindAll([Windows.Automation.TreeScope]::Subtree, [Windows.Automation.Automation]::ControlViewCondition)) { $null = $ids.Add($element.GetRuntimeId() -join '.') }
        }
    } catch [Windows.Automation.ElementNotAvailableException] { Stop-Step 'changed' 'The window changed while it was read.' 'Run the step again.' }
    , $ids
}

function Get-Pattern($element, $pattern) {
    $found = $null
    if ($element.TryGetCurrentPattern($pattern, [ref]$found)) { $found } else { $null }
}

# How a control is pressed. "select" and "expand" only show or choose something; everything else can have any effect.
function Get-How($element) {
    if ([DeskhandWindows]::IsButton([IntPtr]$element.Current.NativeWindowHandle)) { return 'message' }
    $expand = Get-Pattern $element ([Windows.Automation.ExpandCollapsePattern]::Pattern)
    # Classic menus call themselves "LeafNode" while their window is in the background, so that alone proves nothing.
    $isLeaf = $expand -and $expand.Current.ExpandCollapseState -eq [Windows.Automation.ExpandCollapseState]::LeafNode
    if ($expand -and -not $isLeaf -and $element.Current.ControlType -eq [Windows.Automation.ControlType]::MenuItem) { return 'expand' }
    if (Get-Pattern $element ([Windows.Automation.InvokePattern]::Pattern)) { return 'invoke' }
    if (Get-Pattern $element ([Windows.Automation.SelectionItemPattern]::Pattern)) { return 'select' }
    if (Get-Pattern $element ([Windows.Automation.TogglePattern]::Pattern)) { return 'toggle' }
    if ($expand) { return 'expand' }
    ''
}

function Get-Element([long]$handle, [string]$id) {
    foreach ($element in (Get-Elements $handle)) { if (($element.GetRuntimeId() -join '.') -eq $id) { return $element } }
    Stop-Step 'changed' 'The window changed, and the control is not there any more.'
}

$operations['window.list'] = { param($a)
    Assert-Desktop
    $front = [DeskhandWindows]::GetForegroundWindow().ToInt64()
    @{ windows = @([DeskhandWindows]::List() | ForEach-Object { Get-Entry $_ $front }) }
}

$operations['window.read'] = { param($a)
    Assert-Desktop
    $list = New-Object 'Collections.Generic.List[object]'
    $total = 0
    $elements = Get-Elements $a.handle
    $dialogs = Get-DialogIds $a.handle
    foreach ($element in $elements) {
        $total++
        if ($list.Count -ge 500) { continue }
        $info = $element.Cached
        $type = $info.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        $entry = @{ id = ($element.GetRuntimeId() -join '.'); type = $type; name = [string]$info.Name; key = [string]$info.AutomationId; enabled = $info.IsEnabled; hidden = $info.IsOffscreen }
        if ($dialogs.Contains($entry.id)) { $entry.dialog = $true }
        if ($info.IsPassword -or [DeskhandWindows]::IsPasswordField([IntPtr]$info.NativeWindowHandle)) {
            $entry.password = $true
            if ($type -ne 'Edit') { $entry.name = '' }
        }
        else {
            try {
                # Without this answer the control counts as one that can have any effect.
                if ($type -in 'MenuItem', 'ListItem', 'TreeItem', 'DataItem', 'TabItem', 'ComboBox', 'Header', 'HeaderItem') { $entry.how = Get-How $element }
                if ($type -in 'Edit', 'Document', 'ComboBox', 'Spinner', 'Slider') {
                    $value = Get-Pattern $element ([Windows.Automation.ValuePattern]::Pattern)
                    if ($value) { $entry.value = [string]$value.Current.Value }
                    else {
                        $text = Get-Pattern $element ([Windows.Automation.TextPattern]::Pattern)
                        if ($text) { $entry.value = $text.DocumentRange.GetText(100000) }
                    }
                }
                if ($type -in 'CheckBox', 'Button') {
                    $toggle = Get-Pattern $element ([Windows.Automation.TogglePattern]::Pattern)
                    if ($toggle) { $entry.state = [string]$toggle.Current.ToggleState }
                }
                if ($type -in 'RadioButton', 'TabItem', 'ListItem') {
                    $selection = Get-Pattern $element ([Windows.Automation.SelectionItemPattern]::Pattern)
                    if ($selection) { $entry.state = $(if ($selection.Current.IsSelected) { 'selected' } else { 'not selected' }) }
                }
            } catch { }
        }
        $list.Add($entry)
    }
    @{ controls = $list.ToArray(); total = $total }
}

$operations['window.click'] = { param($a)
    Assert-Desktop
    $element = Get-Element $a.handle $a.id
    if (-not $element.Current.IsEnabled) { Stop-Step 'disabled' 'The control is switched off at the moment.' }
    $how = Get-How $element
    if (-not $how) { Stop-Step 'no_click' 'This control cannot be pressed by its name.' 'Try the keyboard, for example Tab and Enter.' }
    if ($a.quiet -and $how -notin 'expand', 'select') { Stop-Step 'changed' 'The window changed, so nothing was pressed.' 'Run the step again.' }
    # Windows may operate a classic menu with the mouse. In the background such a click would hit another window.
    $classic = $element.Current.ControlType -eq [Windows.Automation.ControlType]::MenuItem -and $element.Current.FrameworkId -in 'Win32', 'WinForm'
    if ($classic -and [DeskhandWindows]::GetForegroundWindow() -ne [IntPtr][long]$a.handle) {
        Stop-Step 'background' 'This menu can be used only while its window is in front.' 'Use the step "Press keys", for example Alt and the underlined letter of the menu.'
    }
    $answered = $(if ($how -eq 'message') { [DeskhandWindows]::Press([IntPtr]$element.Current.NativeWindowHandle) } else { [DeskhandWindows]::Click($element, $how) })
    @{ how = $how; answered = $answered }
}

$operations['window.type'] = { param($a)
    Assert-Desktop
    $element = Get-Element $a.handle $a.id
    if ($element.Current.IsPassword -or [DeskhandWindows]::IsPasswordField([IntPtr]$element.Current.NativeWindowHandle)) { Stop-Step 'password' 'Deskhand does not type into password fields of programs.' 'Let the person enter it.' }
    if (-not $element.Current.IsEnabled) { Stop-Step 'disabled' 'The control is switched off at the moment.' }
    $value = Get-Pattern $element ([Windows.Automation.ValuePattern]::Pattern)
    $text = Get-Pattern $element ([Windows.Automation.TextPattern]::Pattern)
    $native = [IntPtr]$element.Current.NativeWindowHandle
    # Classic text fields first: the message needs no focus and is much faster.
    if (-not ([DeskhandWindows]::IsWritable($native) -and [DeskhandWindows]::Replace($native, [string]$a.text))) {
        if (-not $value -or $value.Current.IsReadOnly) { Stop-Step 'read_only' 'Text cannot be entered into this control.' }
        $value.SetValue([string]$a.text)
    }
    @{ value = $(if ($value) { [string]$value.Current.Value } elseif ($text) { $text.DocumentRange.GetText(200000) } else { [string]$a.text }) }
}

$operations['window.keys'] = { param($a)
    Assert-Desktop
    Assert-Input
    $null = Get-Window $a.handle
    foreach ($keys in $a.keys) {
        if (-not [DeskhandWindows]::Front([IntPtr][long]$a.handle)) { Stop-Step 'not_front' 'The window could not be brought to the front, so no key was pressed.' 'Click into the window once and try again.' }
        [Windows.Forms.SendKeys]::SendWait([string]$keys)
        Start-Sleep -Milliseconds 60
    }
    @{}
}

$operations['window.close'] = { param($a)
    Assert-Desktop
    $null = Get-Window $a.handle
    $root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$a.handle)
    $window = Get-Pattern $root ([Windows.Automation.WindowPattern]::Pattern)
    if (-not $window) { Stop-Step 'no_close' 'This window cannot be closed this way.' }
    $window.Close()
    @{}
}

$operations['window.picture'] = { param($a)
    Assert-Desktop
    $null = Get-Window $a.handle
    if ([DeskhandWindows]::IsIconic([IntPtr][long]$a.handle)) { Stop-Step 'minimised' 'The window is minimised, so there is no picture.' }
    $bytes = [DeskhandWindows]::Picture([IntPtr][long]$a.handle)
    if (-not $bytes) { Stop-Step 'no_picture' 'Windows did not give a picture of this window.' }
    @{ png = [Convert]::ToBase64String($bytes) }
}

$operations['window.apps'] = { param($a)
    @{ apps = @(Get-StartApps | ForEach-Object { @{ name = $_.Name; id = $_.AppID } }) }
}
