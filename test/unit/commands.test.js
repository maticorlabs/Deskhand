import test from 'node:test';
import assert from 'node:assert/strict';
import { Helper } from '../../src/platform/helper.js';
import { findProgram, judgePowershell, judgeProgram } from '../../src/policy/commands.js';

const helper = new Helper();
test.after(() => helper.close());
const judge = async (script, values) => judgePowershell(await helper.call('parse', { script }), script, values);

test('commands that only read need no question', async () => {
  for (const script of [
    'Get-ChildItem', 'dir C:\\Users | sort Length | select -First 3 Name, Length', 'Get-Date -Format "yyyy-MM-dd"',
    "Get-Process | Where-Object { $_.CPU -gt 10 } | Format-Table Name, CPU", '$a = Get-Date; "Today: $a"', 'ipconfig /all', 'hostname.exe', 'whoami',
    'Get-ChildItem | ForEach-Object { $_.Name }', 'if (Test-Path C:\\x) { "yes" } else { "no" }', 'Get-ChildItem "C:\\Program Files" 2>&1',
    "Get-ChildItem | Select-Object @{ n = 'KB'; e = { $_.Length / 1024 } }", 'Write-Output "Name: x"',
  ]) assert.equal((await judge(script)).level, 'allow', script);
});

test('everything with a possible effect, also when hidden, needs a question', async () => {
  for (const script of [
    'Remove-Item a.txt', 'Get-ChildItem | Remove-Item', 'del a.txt', 'Get-Date > out.txt', 'Get-Date | Out-File a', 'Set-Content a b',
    '& $x', '& "Remove-Item" a', '. .\\script.ps1', '.\\setup.exe', 'cmd /c del a', 'iex "Remove-Item a"', 'Invoke-Expression $a',
    '[IO.File]::Delete("a")', '(Get-Item a).Delete()', 'Get-ChildItem | ForEach-Object Delete', 'Get-ChildItem | % -MemberName Delete',
    '(Get-Item a).LastWriteTime = "2020-01-01"', '$x.Count++; $x.a++', '$env:PATH = "x"', '$env:ANTHROPIC_API_KEY', 'Get-ChildItem env:', 'dir hkcu:\\Software',
    'Get-ChildItem \\\\server\\share', 'Get-ChildItem //server/share', "Get-ChildItem ('\\' + '\\server')", 'Get-Process -ComputerName other', 'Get-Command -Online x',
    '"$(Remove-Item a)"', 'Get-ChildItem | Where-Object { Remove-Item $_ }', 'Get-Date; Stop-Process 1', 'function Get-Date { Remove-Item a }; Get-Date',
    'Get-Content secret.txt', '$p = @{ ComputerName = "x" }; Get-Process @p', 'ipconfig /release', 'whoami /all; shutdown /s', 'Start-Process notepad -Verb RunAs',
    'Get-Item Registry::HKEY_CURRENT_USER', 'Get-Date &', 'trap { rm a }; Get-Date', '$PSDefaultParameterValues = @{}', 'nothing-known',
  ]) {
    let result;
    try { result = await judge(script); } catch (error) { assert.match(error.message, /mistake/, script); continue; }
    assert.equal(result.level, 'ask', script);
  }
});

test('no reading command can reach another computer without a question', async () => {
  for (const script of [
    'Get-Process -Comp evil.example', 'Get-Service -cn evil.example', 'Get-Volume -Cim evil.example', 'Get-HotFix -computern:evil.example', 'Get-Process -c evil.example',
    "Test-Path ('{0}{0}evil.example{0}s' -f (Get-Location).Path[2])", "$p = '{0}{0}evil.example{0}s' -f (Get-Location).Path[2]; Get-Item $p", "'x' | Get-Item", 'Get-ChildItem | Get-Item',
    `'{"a":"\\u005c\\u005cevil.example\\u005cs"}' | ConvertFrom-Json | ForEach-Object { Test-Path $_.a }`, 'Get-Item -Path:(Get-Date)', 'Get-Command "$(Get-Date)"', 'Get-Printer -Name $_',
    'foreach ($dh_folder in (Get-Date)) { Get-Item $dh_folder }', 'Get-Item "$dh_folder$other"',
  ]) assert.equal((await judge(script, { dh_folder: 'C:\\Work' })).level, 'ask', script);
  for (const script of ['Get-ChildItem "$dh_folder\\sub" -Recurse:$true', 'Get-ChildItem ${dh_folder} -File', 'Test-Path C:\\Work -PathType Container', 'Get-Command node', 'Get-Volume']) assert.equal((await judge(script, { dh_folder: 'C:\\Work' })).level, 'allow', script);
});

test('values from parameters are judged too', async () => {
  assert.equal((await judge('Get-ChildItem $dh_folder', { dh_folder: 'C:\\Work' })).level, 'allow');
  assert.equal((await judge('Get-ChildItem $dh_folder', { dh_folder: '\\\\evil\\share' })).level, 'ask');
});

test('the question names the kind of effect; disguised commands get a warning and no permanent permission', async () => {
  assert.equal((await judge('Remove-Item a')).category, 'delete');
  assert.equal((await judge('Invoke-WebRequest https://a.example')).category, 'send');
  assert.equal((await judge('Restart-Computer')).category, 'system');
  assert.equal((await judge('winget install x')).category, 'install');
  assert.equal((await judge('Remove-Item a')).permanent, true);
  for (const script of ['powershell -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBiAA==', 'iex $a', "[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('YQ=='))"]) {
    const result = await judge(script);
    assert.equal(result.permanent, false, script);
    assert.match(result.warnings[0], /disguised/);
  }
  assert.match((await judge('Start-Process a -Verb RunAs')).warnings[0], /administrator/);
  await assert.rejects(judge('Get-Item ('), /mistake/);
});

test('programs: only exact reading calls are free', () => {
  const windows = `${process.env.SystemRoot}\\System32\\`;
  assert.equal(judgeProgram(`${windows}ipconfig.exe`, ['/all']).level, 'allow');
  assert.equal(judgeProgram('C:\\Program Files\\nodejs\\node.exe', ['--version']).level, 'allow');
  assert.equal(judgeProgram(`${windows}ipconfig.exe`, ['/release']).level, 'ask');
  assert.equal(judgeProgram('C:\\Temp\\ipconfig.exe', ['/all']).level, 'ask', 'a program with a borrowed name');
  assert.equal(judgeProgram('C:\\Program Files\\nodejs\\node.exe', ['-e', '1']).level, 'ask');
  assert.equal(judgeProgram(`${windows}shutdown.exe`, ['/s']).category, 'system');
});

test('programs are found in the search path but never in the current folder', () => {
  assert.match(findProgram('hostname'), /\\hostname\.exe$/i);
  assert.throws(() => findProgram('package'), /not found/);
  assert.throws(() => findProgram('npm'), /is a script/);
  assert.throws(() => findProgram('.\\x.exe'), /name of the program/);
  assert.throws(() => findProgram('\\\\server\\x.exe'), /network/);
  assert.throws(() => findProgram('x', { Path: '.;relative' }), /not found/);
});
