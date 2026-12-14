# server/Router.ps1
# Универсальный HTTP-роутер (REST API провайдеров + раздача статики из public/)

$script:MimeTypes = @{
    '.html'  = 'text/html; charset=utf-8'
    '.css'   = 'text/css; charset=utf-8'
    '.js'    = 'application/javascript; charset=utf-8'
    '.json'  = 'application/json; charset=utf-8'
    '.svg'   = 'image/svg+xml'
    '.png'   = 'image/png'
    '.jpg'   = 'image/jpeg'
    '.jpeg'  = 'image/jpeg'
    '.ico'   = 'image/x-icon'
    '.woff2' = 'font/woff2'
}

# Реестр серверных провайдеров (легко расширяется при добавлении новых источников)
$script:Providers = @(
    @{
        Id         = 'MOEX'
        Public     = $true
        GetInfo    = { Get-MoexProviderInfo }
        GetCandles = {
            param($DbPath, $Source, $Ticker, $Interval, $FromTs, $TillTs, $Mode)
            Get-MoexCandles -DbPath $DbPath -Source $Source -Ticker $Ticker -Interval $Interval `
                -FromTs $FromTs -TillTs $TillTs -Mode $Mode
        }
        GetQuotes  = {
            param($DbPath, $Tickers)
            Get-MoexQuotes -DbPath $DbPath -Tickers $Tickers
        }
    },
    @{
        Id         = 'FILE'
        Public     = $false
        GetInfo    = {
            [PSCustomObject]@{
                id              = 'FILE'
                name            = 'Локальные файлы (SQLite)'
                sources         = @(
                    [PSCustomObject]@{ id = 'FILE'; key = 'file'; title = 'Локальный файл'; badge = 'FILE' }
                )
                nativeIntervals = @()
            }
        }
        GetCandles = {
            param($DbPath, $Source, $Ticker, $Interval, $FromTs, $TillTs, $Mode)
            $tkrNorm = $Ticker.ToUpperInvariant()
            $ivNorm  = $Interval.ToUpperInvariant()

            # Для локального файла отдаём весь ряд целиком (без обрезки по FromTs)
            $res = Get-CachedCandles -DbPath $DbPath -Source 'FILE' -Ticker $tkrNorm -Interval $ivNorm -AllowStale
            if (-not $res -or $res.candles.Count -eq 0) {
                # Если в файле данные другого таймфрейма (например, D1 при выбранном M1), находим его автоматически
                $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
                try {
                    $avail = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT interval FROM candles WHERE source = 'FILE' AND ticker = ? LIMIT 1;
"@ -Parameters @($tkrNorm))
                }
                finally {
                    Close-SqliteDatabase -Connection $db
                }

                if ($avail.Count -gt 0) {
                    $res = Get-CachedCandles -DbPath $DbPath -Source 'FILE' -Ticker $tkrNorm `
                        -Interval ([string]$avail[0].interval) -AllowStale
                }
            }

            if ($res) {
                return [PSCustomObject]@{ candles = $res.candles; fromCache = $true; stale = $false }
            }
            return [PSCustomObject]@{ candles = @(); fromCache = $true; stale = $false }
        }
        GetQuotes  = {
            param($DbPath, $Tickers)
            $out = @{}
            foreach ($raw in $Tickers) {
                $parts = $raw.Split(':')
                $tkr = if ($parts.Count -gt 1) { $parts[1] } else { $parts[0] }
                $q = Get-LastCachedQuote -DbPath $DbPath -Source 'FILE' -Ticker $tkr
                if ($q) {
                    $q.stale = $false
                    $out["FILE:$tkr"] = $q
                }
            }
            return $out
        }
    }
)

function Find-ProviderBySource {
    param([string]$Source)

    $srcNorm = $Source.Trim().ToUpperInvariant()
    foreach ($prov in $script:Providers) {
        $info = & $prov.GetInfo
        foreach ($s in $info.sources) {
            $sId = if ($s -is [string]) { $s } else { [string]$s.id }
            if ($sId.ToUpperInvariant() -eq $srcNorm) {
                return $prov
            }
        }
    }
    return $null
}

function ConvertTo-PlainData {
    param($InputObject)

    if ($null -eq $InputObject) { return $null }

    if ($InputObject -is [System.Collections.IDictionary]) {
        $dict = @{}
        foreach ($key in $InputObject.Keys) {
            $dict[[string]$key] = ConvertTo-PlainData -InputObject $InputObject[$key]
        }
        return $dict
    }

    if ($InputObject -is [PSCustomObject]) {
        $dict = @{}
        foreach ($prop in $InputObject.PSObject.Properties) {
            $dict[$prop.Name] = ConvertTo-PlainData -InputObject $prop.Value
        }
        return $dict
    }

    if (($InputObject -is [System.Collections.IEnumerable]) -and -not ($InputObject -is [string])) {
        $arrList = [System.Collections.ArrayList]::new()
        foreach ($item in $InputObject) {
            [void]$arrList.Add((ConvertTo-PlainData -InputObject $item))
        }
        return , $arrList
    }

    return $InputObject
}

function Send-HttpJson {
    param(
        [Parameter(Mandatory = $true)]$Response,
        [Parameter(Mandatory = $true)]$Data,
        [int]$StatusCode = 200
    )

    $plain = ConvertTo-PlainData -InputObject $Data
    $json = ConvertTo-Json -InputObject $plain -Depth 10 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)

    $Response.StatusCode = $StatusCode
    $Response.ContentType = 'application/json; charset=utf-8'
    $Response.Headers.Add('Cache-Control', 'no-store')
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $Response.OutputStream.Close()
}

function Send-HttpError {
    param(
        [Parameter(Mandatory = $true)]$Response,
        [Parameter(Mandatory = $true)][string]$Message,
        [int]$StatusCode = 400
    )

    Send-HttpJson -Response $Response -Data @{ error = $Message } -StatusCode $StatusCode
}

function Invoke-ApiRequest {
    param(
        [Parameter(Mandatory = $true)]$Request,
        [Parameter(Mandatory = $true)]$Response,
        [Parameter(Mandatory = $true)][string]$DbPath
    )

    $path   = $Request.Url.AbsolutePath.TrimEnd('/')
    $method = $Request.HttpMethod.ToUpperInvariant()
    $query  = $Request.QueryString

    try {
        # 1. Список публичных провайдеров и их нативных таймфреймов
        if ($path -eq '/api/providers' -and $method -eq 'GET') {
            $infos = foreach ($prov in $script:Providers) {
                if ($prov.Public) {
                    & $prov.GetInfo
                }
            }
            Send-HttpJson -Response $Response -Data @{ providers = @($infos) }
            return
        }

        # 2. Получение исторических свечей или хвоста
        if ($path -eq '/api/candles' -and $method -eq 'GET') {
            $source   = [string]$query['source']
            $ticker   = [string]$query['ticker']
            $interval = [string]$query['interval']
            $mode     = if ($query['mode']) { [string]$query['mode'] } else { 'history' }

            if ([string]::IsNullOrWhiteSpace($source) -or [string]::IsNullOrWhiteSpace($ticker) -or [string]::IsNullOrWhiteSpace($interval)) {
                Send-HttpError -Response $Response -Message 'Параметры source, ticker и interval обязательны' -StatusCode 400
                return
            }

            $fromTs = 0L
            $tillTs = 0L
            if ($query['from']) { [void][int64]::TryParse([string]$query['from'], [ref]$fromTs) }
            if ($query['till']) { [void][int64]::TryParse([string]$query['till'], [ref]$tillTs) }

            $prov = Find-ProviderBySource -Source $source
            if ($null -eq $prov) {
                Send-HttpError -Response $Response -Message "Провайдер для источника '$source' не найден" -StatusCode 404
                return
            }

            $result = & $prov.GetCandles $DbPath $source $ticker $interval $fromTs $tillTs $mode
            Send-HttpJson -Response $Response -Data $result
            return
        }

        # 2.1. Импорт свечей из локального файла (CSV/JSON) в SQLite
        if ($path -eq '/api/candles/import' -and $method -eq 'POST') {
            $reader = [System.IO.StreamReader]::new($Request.InputStream, [System.Text.Encoding]::UTF8)
            $bodyText = $reader.ReadToEnd()
            $reader.Close()

            $payload = $bodyText | ConvertFrom-Json
            $tkr = ([string]$payload.ticker).Trim().ToUpperInvariant()
            $iv  = ([string]$payload.interval).Trim().ToUpperInvariant()
            $rawCandles = @($payload.candles)

            if ([string]::IsNullOrWhiteSpace($tkr) -or [string]::IsNullOrWhiteSpace($iv) -or $rawCandles.Count -eq 0) {
                Send-HttpError -Response $Response -Message 'Некорректные данные для импорта свечей' -StatusCode 400
                return
            }

            $isDateOnly = Test-IsDateOnlyInterval -Interval $iv
            $normalized = foreach ($c in $rawCandles) {
                $tsVal = if ($isDateOnly) {
                    $dto = [DateTimeOffset]::ParseExact(([string]$c.time).Substring(0, 10), 'yyyy-MM-dd',
                        [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::AssumeUniversal)
                    [int64]$dto.ToUnixTimeSeconds()
                } else {
                    [int64]$c.time
                }

                [PSCustomObject]@{
                    ts     = $tsVal
                    time   = [string]$c.time
                    open   = [double]$c.open
                    high   = [double]$c.high
                    low    = [double]$c.low
                    close  = [double]$c.close
                    volume = if ($null -ne $c.volume) { [double]$c.volume } else { 0.0 }
                }
            }

            Save-CachedCandles -DbPath $DbPath -Source 'FILE' -Ticker $tkr -Interval $iv -Candles @($normalized)
            $all = Get-CachedCandles -DbPath $DbPath -Source 'FILE' -Ticker $tkr -Interval $iv -AllowStale

            Send-HttpJson -Response $Response -Data @{
                ok         = $true
                totalCount = $all.candles.Count
                firstTime  = $all.candles[0].time
                lastTime   = $all.candles[-1].time
            }
            return
        }

        # 3. Пакетные котировки для Watchlist
        if ($path -eq '/api/quotes' -and $method -eq 'GET') {
            $rawTickers = [string]$query['tickers']
            if ([string]::IsNullOrWhiteSpace($rawTickers)) {
                Send-HttpJson -Response $Response -Data @{ quotes = @{} }
                return
            }

            $items = @($rawTickers.Split(',') | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            $groupedByProv = @{}

            foreach ($item in $items) {
                $parts = $item.Trim().ToUpperInvariant().Split(':')
                $src = if ($parts.Count -gt 1) { $parts[0] } else { 'TQBR' }
                $tkr = if ($parts.Count -gt 1) { $parts[1] } else { $parts[0] }
                $normKey = "${src}:${tkr}"

                $prov = Find-ProviderBySource -Source $src
                if ($null -eq $prov) { continue }

                if (-not $groupedByProv.ContainsKey($prov.Id)) {
                    $groupedByProv[$prov.Id] = @{
                        Provider = $prov
                        Tickers  = [System.Collections.Generic.List[string]]::new()
                    }
                }
                if (-not $groupedByProv[$prov.Id].Tickers.Contains($normKey)) {
                    $groupedByProv[$prov.Id].Tickers.Add($normKey)
                }
            }

            $mergedQuotes = @{}
            foreach ($entry in $groupedByProv.Values) {
                $qMap = & $entry.Provider.GetQuotes $DbPath $entry.Tickers.ToArray()
                if ($qMap) {
                    foreach ($k in $qMap.Keys) {
                        $mergedQuotes[$k] = $qMap[$k]
                    }
                }
            }

            Send-HttpJson -Response $Response -Data @{ quotes = $mergedQuotes }
            return
        }

        # 4. Очистка кэша SQLite
        if ($path -eq '/api/cache/clear' -and $method -eq 'POST') {
            Clear-CacheDatabase -DbPath $DbPath
            Send-HttpJson -Response $Response -Data @{ ok = $true }
            return
        }

        # 5. Получение списков избранного (Watchlist) из SQLite
        if ($path -eq '/api/watchlists' -and $method -eq 'GET') {
            $state = Get-WatchlistState -DbPath $DbPath
            Send-HttpJson -Response $Response -Data $state
            return
        }

        # 6. Сохранение состояния списков избранного (Watchlist) в SQLite
        if ($path -eq '/api/watchlists' -and ($method -eq 'PUT' -or $method -eq 'POST')) {
            $reader = [System.IO.StreamReader]::new($Request.InputStream, [System.Text.Encoding]::UTF8)
            $bodyText = $reader.ReadToEnd()
            $reader.Close()

            $payload = $bodyText | ConvertFrom-Json
            if (-not $payload -or -not $payload.lists) {
                Send-HttpError -Response $Response -Message 'Список Watchlist не может быть пустым' -StatusCode 400
                return
            }

            $cleanLists = [System.Collections.ArrayList]::new()
            foreach ($rawList in $payload.lists) {
                $cleanItems = [System.Collections.ArrayList]::new()
                if ($null -ne $rawList.items) {
                    foreach ($it in $rawList.items) {
                        [void]$cleanItems.Add(@{
                            source = [string]$it.source
                            ticker = [string]$it.ticker
                            name   = if ($null -ne $it.name) { [string]$it.name } else { '' }
                        })
                    }
                }
                [void]$cleanLists.Add(@{
                    id    = [string]$rawList.id
                    name  = [string]$rawList.name
                    items = $cleanItems
                })
            }

            $activeId = if ($payload.activeId) { [string]$payload.activeId } else { [string]$cleanLists[0].id }
            $saved = Save-WatchlistState -DbPath $DbPath -ActiveId $activeId -Lists $cleanLists.ToArray()
            Send-HttpJson -Response $Response -Data $saved
            return
        }

        Send-HttpError -Response $Response -Message "API маршрут не найден: $method $path" -StatusCode 404
    }
    catch {
        Send-HttpError -Response $Response -Message $_.Exception.Message -StatusCode 502
    }
}

function Expand-HtmlIncludes {
    param(
        [Parameter(Mandatory = $true)][string]$HtmlContent,
        [Parameter(Mandatory = $true)][string]$PublicDir
    )

    $fullPublicRoot = [System.IO.Path]::GetFullPath($PublicDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $pattern = '<!--\s*@include\s+([^\s>]+)\s*-->'

    return [System.Text.RegularExpressions.Regex]::Replace($HtmlContent, $pattern, {
        param($match)
        $relPath = $match.Groups[1].Value.Replace('/', '\').TrimStart('\')
        $targetPath = [System.IO.Path]::GetFullPath((Join-Path $PublicDir $relPath))

        if (-not $targetPath.StartsWith($fullPublicRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
            return "<!-- include blocked: $relPath -->"
        }
        if (-not (Test-Path -LiteralPath $targetPath -PathType Leaf)) {
            return "<!-- include not found: $relPath -->"
        }

        return [System.IO.File]::ReadAllText($targetPath, [System.Text.Encoding]::UTF8)
    })
}

function Send-StaticFile {
    param(
        [Parameter(Mandatory = $true)]$Request,
        [Parameter(Mandatory = $true)]$Response,
        [Parameter(Mandatory = $true)][string]$PublicDir
    )

    $rawCheck = if ($Request.RawUrl) { [Uri]::UnescapeDataString([string]$Request.RawUrl) } else { [string]$Request.Url.AbsolutePath }
    if ($rawCheck -match '(^|[\\/])\.\.([\\/]|$)') {
        Send-HttpError -Response $Response -Message 'Доступ запрещён' -StatusCode 403
        return
    }

    $relPath = $Request.Url.AbsolutePath
    if ([string]::IsNullOrWhiteSpace($relPath) -or $relPath -eq '/') {
        $relPath = '/index.html'
    }

    if ($relPath -eq '/favicon.ico') {
        $Response.StatusCode = 204
        $Response.OutputStream.Close()
        return
    }

    # Защита от Path Traversal (выхода за пределы public/)
    $safeRel = $relPath.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
    $rootFull = [System.IO.Path]::GetFullPath($PublicDir)
    $fileFull = [System.IO.Path]::GetFullPath((Join-Path $rootFull $safeRel))

    if (-not $fileFull.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        Send-HttpError -Response $Response -Message 'Доступ запрещён' -StatusCode 403
        return
    }

    if (-not (Test-Path -Path $fileFull -PathType Leaf)) {
        $Response.StatusCode = 404
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('404 Not Found')
        $Response.ContentType = 'text/plain; charset=utf-8'
        $Response.ContentLength64 = $bytes.Length
        $Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $Response.OutputStream.Close()
        return
    }

    $ext = [System.IO.Path]::GetExtension($fileFull).ToLowerInvariant()
    $mime = if ($script:MimeTypes.ContainsKey($ext)) { $script:MimeTypes[$ext] } else { 'application/octet-stream' }

    if ($ext -eq '.html') {
        $rawHtml = [System.IO.File]::ReadAllText($fileFull, [System.Text.Encoding]::UTF8)
        $compiledHtml = Expand-HtmlIncludes -HtmlContent $rawHtml -PublicDir $PublicDir
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($compiledHtml)

        $Response.StatusCode = 200
        $Response.ContentType = 'text/html; charset=utf-8'
        $Response.Headers.Add('Cache-Control', 'no-store')
        $Response.ContentLength64 = $bytes.Length
        $Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $Response.OutputStream.Close()
        return
    }

    $fileBytes = [System.IO.File]::ReadAllBytes($fileFull)
    $Response.StatusCode = 200
    $Response.ContentType = $mime
    $Response.Headers.Add('Cache-Control', 'no-cache')
    $Response.ContentLength64 = $fileBytes.Length
    $Response.OutputStream.Write($fileBytes, 0, $fileBytes.Length)
    $Response.OutputStream.Close()
}

function Invoke-HttpRequest {
    param(
        [Parameter(Mandatory = $true)]$Context,
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string]$PublicDir
    )

    $req  = $Context.Request
    $resp = $Context.Response

    try {
        $path = $req.Url.AbsolutePath
        if ($path.StartsWith('/api/', [System.StringComparison]::OrdinalIgnoreCase)) {
            Invoke-ApiRequest -Request $req -Response $resp -DbPath $DbPath
        }
        else {
            Send-StaticFile -Request $req -Response $resp -PublicDir $PublicDir
        }
    }
    catch {
        try {
            if ($resp.OutputStream.CanWrite) {
                Send-HttpError -Response $resp -Message "Внутренняя ошибка сервера: $($_.Exception.Message)" -StatusCode 500
            }
        }
        catch { }
    }
}
