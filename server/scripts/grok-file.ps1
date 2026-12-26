param(
  [string]$Bot,
  [string]$PromptFile,
  [string]$ReportId,
  [switch]$ReadReport
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient

function Fail([string]$Code) {
  [Console]::Error.WriteLine($Code)
  exit 1
}

if (-not $Bot) { Fail 'GROK_NO_BOT' }
if ($ReportId) {
  if ($ReportId -notmatch '^[a-f0-9-]{36}$') { Fail 'GROK_BAD_ID' }
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $prompt = [Console]::In.ReadToEnd().Trim()
} else {
  if ($ReadReport) { Fail 'GROK_BAD_ID' }
  if (-not $PromptFile -or -not (Test-Path -LiteralPath $PromptFile)) { Fail 'GROK_EMPTY' }
  $prompt = [System.IO.File]::ReadAllText($PromptFile).Trim()
}
if (-not $ReadReport -and $prompt -eq '') { Fail 'GROK_EMPTY' }

$root = [System.Windows.Automation.AutomationElement]::RootElement
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$node = $walker.GetFirstChild($root)
$win = $null
while ($node) {
  if ([string]$node.Current.Name -eq 'Grok Bot') { $win = $node; break }
  $node = $walker.GetNextSibling($node)
}
if (-not $win) { Fail 'GROK_NO_WINDOW' }

$btnCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Button)
$buttons = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond)
$target = $null
for ($i = 0; $i -lt $buttons.Count; $i++) {
  $label = [string]$buttons.Item($i).Current.Name
  if ($label -eq $Bot -or $label -like ($Bot + ',*')) { $target = $buttons.Item($i); break }
}
if (-not $target) { Fail 'GROK_NO_BOT' }
$target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
Start-Sleep -Milliseconds 600

$editCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::NameProperty, 'Prompt')
$edit = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond)
if (-not $edit) { Fail 'GROK_NO_PROMPT' }
$value = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($ReportId) {
  if ($ReadReport) {
    # Only a complete answer carrying this unique request's two delimiters.
    $textCond = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Text)
    $nodes = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $textCond)
    $lines = foreach ($n in $nodes) { [string]$n.Current.Name }
    $content = $lines -join "`n"
    $pattern = '(?ms)^\s*BEGIN-' + $ReportId + '\s+(.{1,4000}?)\s+END-' + $ReportId + '\s*$'
    if ($content -match $pattern) { [Console]::Out.WriteLine($Matches[1].Trim()) }
    exit 0
  }
  if ([string]$value.Current.Value -ne '') { Fail 'GROK_DRAFT' }
  # Require the selected bot in the active chat, separate from the sidebar button.
  $nameCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty, $Bot)
  $labels = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $nameCond)
  $verified = $false
  foreach ($item in $labels) {
    if ($item.Current.IsOffscreen -or $item.Current.ControlType -ne [System.Windows.Automation.ControlType]::Text) { continue }
    if ($item.Current.BoundingRectangle.Left -gt $target.Current.BoundingRectangle.Right) { $verified = $true }
  }
  if (-not $verified) { Fail 'GROK_UNCONFIRMED_CHAT' }
}
$value.SetValue($prompt)

$send = $null
for ($i = 0; $i -lt 10 -and -not $send; $i++) {
  Start-Sleep -Milliseconds 200
  $buttons = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond)
  for ($j = 0; $j -lt $buttons.Count; $j++) {
    if ([string]$buttons.Item($j).Current.Name -eq 'Send message') { $send = $buttons.Item($j); break }
  }
}
if (-not $send) {
  try { if ($value.Current.Value -eq $prompt) { $value.SetValue('') } } catch { }
  Fail 'GROK_NO_SEND'
}
if ($ReportId -and $value.Current.Value.Trim().Replace("`r","") -cne $prompt.Replace("`r","")) { Fail 'GROK_CHANGED' }
$send.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()

for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Milliseconds 300
  $left = ''
  try { $left = [string]$value.Current.Value } catch { $left = '' }
  if ($left.Trim() -eq '') { break }
}
[Console]::Out.WriteLine('FILED')
