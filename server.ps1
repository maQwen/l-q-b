$Port = 8080
# server.ps1 — Точка входа многопоточного локального HTTP-сервера MOEX Chart

$ErrorActionPreference = 'Stop'

$ProjectRoot      = $PSScriptRoot
$SqliteModulePath = Join-Path $ProjectRoot 'modules\SqliteNative\SqliteNative.psd1'
$ServerDir        = Join-Path $ProjectRoot 'server'
$PublicDir        = Join-Path $ProjectRoot 'public'
$DataDir          = Join-Path $ProjectRoot 'data'
$DbPath           = Join-Path $DataDir 'cache.db'

foreach ($dir in @($PublicDir, $DataDir)) {
    if (-not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
}

$ResolvedModule = if (Test-Path $SqliteModulePath) { $SqliteModulePath } else { 'SqliteNative' }
Import-Module $ResolvedModule -Force

. (Join-Path $ServerDir 'CacheStore.ps1')
. (Join-Path $ServerDir 'WatchlistStore.ps1')
Initialize-CacheDatabase -DbPath $DbPath
Initialize-WatchlistDatabase -DbPath $DbPath

$SharedQuoteCache = [hashtable]::Synchronized(@{})

$iss = [System.Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
$iss.ImportPSModule(@($ResolvedModule))

$Pool = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspacePool(1, 8, $iss, $Host)
$Pool.Open()

$Prefix = "http://localhost:$Port/"
$Listener = [System.Net.HttpListener]::new()
$Listener.Prefixes.Add($Prefix)

$WorkerScript = {
    param($Context, $DbPath, $PublicDir, $ServerDir, $SharedCache)

    try {
        if (-not (Get-Command -Name 'Invoke-HttpRequest' -ErrorAction SilentlyContinue)) {
            $script:MoexQuoteMemCache = $SharedCache
            . (Join-Path $ServerDir 'CacheStore.ps1')
            . (Join-Path $ServerDir 'WatchlistStore.ps1')
            . (Join-Path $ServerDir 'providers\MoexProvider.ps1')
            . (Join-Path $ServerDir 'Router.ps1')
        }

        Invoke-HttpRequest -Context $Context -DbPath $DbPath -PublicDir $PublicDir
    }
    catch {
        $errMsg = $_.Exception.Message
        [Console]::Error.WriteLine("[Worker Error] $errMsg")
        try {
            $resp = $Context.Response
            $resp.StatusCode = 500
            $resp.ContentType = 'application/json; charset=utf-8'
            $errJson = (@{ error = $errMsg } | ConvertTo-Json -Compress)
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($errJson)
            $resp.ContentLength64 = $bytes.Length
            $resp.OutputStream.Write($bytes, 0, $bytes.Length)
            $resp.OutputStream.Close()
        }
        catch { }
    }
}

$ActiveJobs = [System.Collections.Generic.List[object]]::new()

try {
    $Listener.Start()
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host " MOEX Chart Server запущен: $Prefix" -ForegroundColor Green
    Write-Host " База кэша SQLite:          $DbPath" -ForegroundColor Gray
    Write-Host " Каталог статики:           $PublicDir" -ForegroundColor Gray
    Write-Host " Нажмите Ctrl+C для остановки сервера" -ForegroundColor Yellow
    Write-Host "==========================================================" -ForegroundColor Cyan

    $asyncResult = $Listener.BeginGetContext($null, $null)

    while ($Listener.IsListening) {
        if ($asyncResult.AsyncWaitHandle.WaitOne(200)) {
            $context = $null
            try {
                $context = $Listener.EndGetContext($asyncResult)
            }
            catch {
                if (-not $Listener.IsListening) { break }
            }

            if ($Listener.IsListening) {
                $asyncResult = $Listener.BeginGetContext($null, $null)
            }

            if ($null -ne $context) {
                $ps = [PowerShell]::Create()
                $ps.RunspacePool = $Pool
                [void]$ps.AddScript($WorkerScript).AddArgument($context).AddArgument($DbPath).AddArgument($PublicDir).AddArgument($ServerDir).AddArgument($SharedQuoteCache)
                $handle = $ps.BeginInvoke()

                $ActiveJobs.Add([PSCustomObject]@{
                    PowerShell = $ps
                    Handle     = $handle
                })
            }
        }

        for ($i = $ActiveJobs.Count - 1; $i -ge 0; $i--) {
            if ($ActiveJobs[$i].Handle.IsCompleted) {
                try {
                    $ActiveJobs[$i].PowerShell.EndInvoke($ActiveJobs[$i].Handle)
                }
                catch {
                    Write-Host "[Job Error] $($_.Exception.Message)" -ForegroundColor Red
                }
                finally {
                    $ActiveJobs[$i].PowerShell.Dispose()
                    $ActiveJobs.RemoveAt($i)
                }
            }
        }
    }
}
finally {
    Write-Host "`nОстановка сервера..." -ForegroundColor Yellow
    if ($Listener.IsListening) {
        $Listener.Stop()
    }
    $Listener.Close()

    foreach ($job in $ActiveJobs) {
        try {
            $job.PowerShell.Stop()
            $job.PowerShell.Dispose()
        }
        catch { }
    }

    $Pool.Close()
    $Pool.Dispose()
    Write-Host "Сервер остановлен." -ForegroundColor Green
}
