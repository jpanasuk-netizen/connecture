param(
  [string]$Bot,
  [string]$PromptFile
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient

function Fail([string]$Code) {
  [Console]::Error.WriteLine($Code)
  exit 1
}

if (-not $Bot) { Fail 'GROK_NO_BOT' }
if (-not $PromptFile -or -not (Test-Path -LiteralPath $PromptFile)) { Fail 'GROK_EMPTY' }
$prompt = [System.IO.File]::ReadAllText($PromptFile).Trim()
if ($prompt -eq '') { Fail 'GROK_EMPTY' }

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
  try { $value.SetValue('') } catch { }
  Fail 'GROK_NO_SEND'
}
$send.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()

for ($i = 0; $i -lt 15; $i++) {
  Start-Sleep -Milliseconds 300
  $left = ''
  try { $left = [string]$value.Current.Value } catch { $left = '' }
  if ($left.Trim() -eq '') { break }
}
[Console]::Out.WriteLine('FILED')
