param(
  [string]$PromptFile
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient

function Fail([string]$Code) {
  [Console]::Error.WriteLine($Code)
  exit 1
}

function Find-SparkWindow {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $node = $walker.GetFirstChild($root)
  while ($node) {
    if ([string]$node.Current.Name -like '*Gemini Spark*') { return $node }
    $node = $walker.GetNextSibling($node)
  }
  return $null
}

function Find-VisibleNamed {
  param($Root, [string]$Name)
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty,
    $Name
  )
  $all = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $fallback = $null
  for ($i = 0; $i -lt $all.Count; $i++) {
    $item = $all.Item($i)
    if (-not $fallback) { $fallback = $item }
    if (-not $item.Current.IsOffscreen) { return $item }
  }
  return $fallback
}

function Spark-Document($Win) {
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Document
  )
  $docs = $Win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  for ($i = 0; $i -lt $docs.Count; $i++) {
    if ([string]$docs.Item($i).Current.Name -eq 'Gemini Spark') { return $docs.Item($i) }
  }
  if ($docs.Count -gt 0) { return $docs.Item(0) }
  return $null
}

function Document-Text($Doc) {
  if (-not $Doc) { return '' }
  try {
    $pattern = $Doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
    return [string]$pattern.DocumentRange.GetText(16000)
  } catch {
    return ''
  }
}

function Clean-Reply([string]$Text) {
  $text = $Text -replace 'Gemini said', ' '
  $text = $text -replace '[\uFFFC\uFFFD]', ''
  $text = $text -replace '\?{2,}', ' '
  $text = $text -replace '\s+', ' '
  return $text.Trim()
}

function Extract-Reply([string]$After, [string]$Prompt) {
  $at = $After.LastIndexOf($Prompt)
  if ($at -lt 0) { return '' }
  $delta = $After.Substring($at + $Prompt.Length)
  $end = $delta.IndexOf('What can we do next')
  if ($end -ge 0) { $delta = $delta.Substring(0, $end) }
  return (Clean-Reply $delta)
}

if (-not $PromptFile -or -not (Test-Path -LiteralPath $PromptFile)) { Fail 'SPARK_EMPTY' }
$prompt = [System.IO.File]::ReadAllText($PromptFile).Trim()
if ($prompt -eq '') { Fail 'SPARK_EMPTY' }

$win = Find-SparkWindow
if (-not $win) { Fail 'SPARK_NO_WINDOW' }
$doc = Spark-Document $win
$edit = Find-VisibleNamed $win 'Enter a prompt for Gemini'
if (-not $doc) { Fail 'SPARK_NO_DOC' }
if (-not $edit) { Fail 'SPARK_NO_EDIT' }

$before = Document-Text $doc
try {
  $value = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $value.SetValue($prompt)
} catch {
  [Console]::Error.WriteLine('SPARK_ERROR ' + $_.Exception.GetType().Name)
  exit 1
}
$send = $null
for ($i = 0; $i -lt 8 -and -not $send; $i++) {
  Start-Sleep -Milliseconds 250
  $send = Find-VisibleNamed $win 'Send message'
}
if (-not $send) { Fail 'SPARK_NO_SEND' }
$invoke = $send.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
$invoke.Invoke()

$reply = ''
$last = ''
$stable = 0
for ($i = 0; $i -lt 45; $i++) {
  Start-Sleep -Milliseconds 700
  $after = Document-Text $doc
  $got = Extract-Reply $after $prompt
  if ($got.Length -lt 1) { continue }
  if ($got -match '^(Thinking|Planning|Working|Looking)') {
    $stable = 0
    $last = ''
    continue
  }
  if ($got -eq $last) {
    $stable++
    if ($stable -ge 3) { $reply = $got; break }
  } else {
    $stable = 0
    $last = $got
  }
}

if ($reply.Length -lt 1) { Fail 'SPARK_EMPTY' }
[Console]::Out.WriteLine($reply)
