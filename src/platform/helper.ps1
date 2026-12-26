# Long-lived helper of Deskhand. Reads one Base64 line per request, answers with one Base64 line.
# Runs with the rights of the current user and never asks for more.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Security

$script:operations = @{}
$script:entropy = [Text.Encoding]::UTF8.GetBytes('Deskhand credential store')

function Stop-Step([string]$code, [string]$message, [string]$hint = '') {
    $problem = New-Object System.InvalidOperationException $message
    $problem.Data['code'] = $code
    $problem.Data['hint'] = $hint
    throw $problem
}

$operations['ping'] = { param($a) if ($a.wait) { Start-Sleep -Milliseconds ([int]$a.wait) }; @{ version = [string]$PSVersionTable.PSVersion } }

$operations['protect'] = { param($a)
    $bytes = [Text.Encoding]::UTF8.GetBytes([string]$a.text)
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    @{ data = [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, $scope)) }
}

$operations['unprotect'] = { param($a)
    try {
        $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
        $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String([string]$a.data), $entropy, $scope)
    } catch { Stop-Step 'unprotect' 'Windows cannot decrypt this entry.' }
    @{ text = [Text.Encoding]::UTF8.GetString($bytes) }
}

# Describes a PowerShell text by its syntax tree. Nothing is executed here.
$operations['parse'] = { param($a)
    $tokens = $null; $errors = $null
    $tree = [Management.Automation.Language.Parser]::ParseInput([string]$a.script, [ref]$tokens, [ref]$errors)
    $kinds = New-Object 'Collections.Generic.HashSet[string]'
    $variables = New-Object 'Collections.Generic.HashSet[string]'
    $assigned = New-Object 'Collections.Generic.HashSet[string]'
    $splat = $false
    $strings = New-Object 'Collections.Generic.List[string]'
    $commands = New-Object 'Collections.Generic.List[object]'
    foreach ($node in $tree.FindAll({ $true }, $true)) {
        $null = $kinds.Add($node.GetType().Name)
        if ($node -is [Management.Automation.Language.AssignmentStatementAst]) { $null = $assigned.Add($node.Left.GetType().Name) }
        elseif ($node -is [Management.Automation.Language.UnaryExpressionAst] -and [string]$node.TokenKind -match 'PlusPlus|MinusMinus') { $null = $assigned.Add($node.Child.GetType().Name) }
        if ($node -is [Management.Automation.Language.VariableExpressionAst]) {
            $null = $variables.Add($node.VariablePath.UserPath)
            if ($node.Splatted) { $splat = $true }
        }
        elseif ($node -is [Management.Automation.Language.StringConstantExpressionAst] -or
                $node -is [Management.Automation.Language.ExpandableStringExpressionAst]) { $strings.Add([string]$node.Value) }
        elseif ($node -is [Management.Automation.Language.CommandAst]) {
            $parts = New-Object 'Collections.Generic.List[object]'
            $first = $true
            foreach ($element in $node.CommandElements) {
                if ($first) { $first = $false; continue }
                if ($element -is [Management.Automation.Language.CommandParameterAst]) {
                    $parts.Add(@{ kind = 'parameter'; text = $element.ParameterName })
                    if ($element.Argument) { $parts.Add(@{ kind = $element.Argument.GetType().Name; text = $element.Argument.Extent.Text }) }
                } else {
                    $text = if ($element -is [Management.Automation.Language.StringConstantExpressionAst]) { [string]$element.Value } else { $element.Extent.Text }
                    $parts.Add(@{ kind = $element.GetType().Name; text = $text })
                }
            }
            $commands.Add(@{
                name = [string]$node.GetCommandName()
                operator = [string]$node.InvocationOperator
                parts = $parts.ToArray()
                first = ($node.Parent -is [Management.Automation.Language.PipelineAst] -and [object]::ReferenceEquals($node.Parent.PipelineElements[0], $node))
            })
        }
    }
    @{
        errors = @($errors | ForEach-Object { "Line $($_.Extent.StartLineNumber): $($_.Message)" })
        assigned = @($assigned); splat = $splat
        kinds = @($kinds); variables = @($variables); strings = $strings.ToArray(); commands = $commands.ToArray()
    }
}

$operations['recycle'] = { param($a)
    Add-Type -AssemblyName Microsoft.VisualBasic
    $path = [string]$a.path
    $ui = [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs
    $bin = [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
    if ([IO.Directory]::Exists($path)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($path, $ui, $bin) }
    elseif ([IO.File]::Exists($path)) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, $ui, $bin) }
    else { Stop-Step 'missing' 'The file does not exist any more.' }
    @{}
}

$reader = New-Object IO.StreamReader ([Console]::OpenStandardInput()), ([Text.Encoding]::ASCII)
$output = [Console]::OpenStandardOutput()
while ($null -ne ($line = $reader.ReadLine())) {
    if (-not $line.Trim()) { continue }
    $id = 0
    try {
        $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
        $id = $request.id
        if ([string]$request.op -like 'window.*' -and -not $operations['window.list']) { . (Join-Path $PSScriptRoot 'helper-windows.ps1') }
        $operation = $operations[[string]$request.op]
        if (-not $operation) { Stop-Step 'unknown' "Unknown operation $($request.op)." }
        $result = @(& $operation $request.args) | Select-Object -Last 1
        $answer = @{ id = $id; ok = $true; result = $result }
    } catch {
        $problem = $_.Exception
        while ($problem.InnerException -and -not $problem.Data['code']) { $problem = $problem.InnerException }
        $answer = @{ id = $id; ok = $false; error = $problem.Message; code = [string]$problem.Data['code']; hint = [string]$problem.Data['hint'] }
    }
    $bytes = [Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $answer -Depth 8 -Compress))) + "`n")
    $output.Write($bytes, 0, $bytes.Length)
    $output.Flush()
}
