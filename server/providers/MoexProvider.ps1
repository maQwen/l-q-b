# server/providers/MoexProvider.ps1
# Провайдер данных Московской биржи (MOEX ISS) с интеграцией в CacheStore и офлайн-фолбэком

$script:MoexBaseUrl = 'https://iss.moex.com/iss/'

$script:MoexNativeIntervals = @{
    'M1'  = 1
    'M10' = 10
    'H1'  = 60
    'D1'  = 24
}

$script:MoexBoards = @{
    'TQBR' = @{ engine = 'stock'; market = 'shares'; board = 'TQBR' }
    'SNDX' = @{ engine = 'stock'; market = 'index';  board = 'SNDX' }
}

# Потокобезопасный кэш котировок в памяти (TTL 3 сек) для защиты от спама при автообновлении
if (-not $script:MoexQuoteMemCache) {
    $script:MoexQuoteMemCache = [hashtable]::Synchronized(@{})
}

function Get-MoexProviderInfo {
    return [PSCustomObject]@{
        id              = 'MOEX'
        name            = 'Московская биржа (MOEX ISS)'
        sources         = @(
            [PSCustomObject]@{ id = 'TQBR'; key = 'moex_shares'; title = 'MOEX Акции (TQBR)';  badge = '' }
            [PSCustomObject]@{ id = 'SNDX'; key = 'moex_index';  title = 'MOEX Индексы (SNDX)'; badge = 'IDX' }
        )
        nativeIntervals = @('M1', 'M10', 'H1', 'D1')
    }
}

function ConvertTo-MoexRowList {
    param($RawData)

    if ($null -eq $RawData) {
        return , @()
    }

    $list = [System.Collections.Generic.List[object]]::new()

    # Если внешний контейнер сам является одной строкой (например, @('SBER', 272.5, ...))
    if ($RawData -is [System.Collections.IList] -and $RawData.Count -gt 0 -and -not ($RawData[0] -is [System.Collections.IList])) {
        $list.Add($RawData)
        return , $list
    }

    foreach ($item in $RawData) {
        if ($null -ne $item) {
            $list.Add($item)
        }
    }
    return , $list
}

function ConvertFrom-MoexCandleRows {
    param(
        [Parameter(Mandatory = $true)][array]$Columns,
        [Parameter(Mandatory = $true)]$Rows,
        [Parameter(Mandatory = $true)][string]$Interval
    )

    $idxOpen  = [Array]::IndexOf($Columns, 'open')
    $idxClose = [Array]::IndexOf($Columns, 'close')
    $idxHigh  = [Array]::IndexOf($Columns, 'high')
    $idxLow   = [Array]::IndexOf($Columns, 'low')
    $idxVol   = [Array]::IndexOf($Columns, 'volume')
    $idxBegin = [Array]::IndexOf($Columns, 'begin')

    $isDaily = ($Interval -eq 'D1')
    $parsed = [System.Collections.Generic.List[object]]::new()
    $rowList = ConvertTo-MoexRowList -RawData $Rows

    foreach ($row in $rowList) {
        if ($null -eq $row[$idxOpen] -or $null -eq $row[$idxClose]) {
            continue
        }

        $beginStr = [string]$row[$idxBegin]
        if ([string]::IsNullOrWhiteSpace($beginStr)) {
            continue
        }

        if ($isDaily) {
            $datePart = $beginStr.Substring(0, 10)
            $dto = [DateTimeOffset]::ParseExact(
                $datePart,
                'yyyy-MM-dd',
                [System.Globalization.CultureInfo]::InvariantCulture,
                [System.Globalization.DateTimeStyles]::AssumeUniversal
            )
            $ts = [int64]$dto.ToUnixTimeSeconds()
            $timeOut = $datePart
        }
        else {
            $isoMsk = $beginStr.Replace(' ', 'T') + '+03:00'
            $dto = [DateTimeOffset]::Parse($isoMsk, [System.Globalization.CultureInfo]::InvariantCulture)
            $ts = [int64]$dto.ToUnixTimeSeconds()
            $timeOut = $ts
        }

        $vol = if ($idxVol -ge 0 -and $null -ne $row[$idxVol]) { [double]$row[$idxVol] } else { 0.0 }

        $parsed.Add([PSCustomObject]@{
            ts     = $ts
            time   = $timeOut
            open   = [double]$row[$idxOpen]
            high   = [double]$row[$idxHigh]
            low    = [double]$row[$idxLow]
            close  = [double]$row[$idxClose]
            volume = $vol
        })
    }

    return @($parsed | Sort-Object -Property ts)
}

function Invoke-MoexRestJson {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$TimeoutSec = 7
    )

    return Invoke-RestMethod -Uri $Url -Method Get -TimeoutSec $TimeoutSec -Headers @{
        'Accept'     = 'application/json'
        'User-Agent' = 'MoexChartLocalServer/1.0'
    }
}

function Format-MoexMskDateTime {
    param([int64]$UnixTs)
    $dto = [DateTimeOffset]::FromUnixTimeSeconds($UnixTs).ToOffset([TimeSpan]::FromHours(3))
    return $dto.ToString('yyyy-MM-dd HH:mm:ss')
}

function Get-MoexCandles {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Ticker,
        [Parameter(Mandatory = $true)][string]$Interval,
        [int64]$FromTs = 0,
        [int64]$TillTs = 0,
        [ValidateSet('history', 'tail', 'older')]
        [string]$Mode = 'history'
    )

    $srcNorm = $Source.Trim().ToUpperInvariant()
    $tkrNorm = $Ticker.Trim().ToUpperInvariant()
    $intNorm = $Interval.Trim().ToUpperInvariant()

    if (-not $script:MoexBoards.ContainsKey($srcNorm)) {
        throw "Неподдерживаемый источник MOEX: $srcNorm"
    }
    if (-not $script:MoexNativeIntervals.ContainsKey($intNorm)) {
        throw "Интервал $intNorm не является нативным для MOEX (ожидаются M1, M10, H1, D1)"
    }

    # 1. Для обычного запроса истории сначала проверяем свежий кэш в SQLite
    if ($Mode -eq 'history' -and $FromTs -gt 0 -and $TillTs -gt 0) {
        $cached = Get-CachedCandles -DbPath $DbPath -Source $srcNorm -Ticker $tkrNorm -Interval $intNorm `
            -FromTs $FromTs -TillTs $TillTs
        if ($cached -and $cached.candles.Count -gt 0) {
            return [PSCustomObject]@{
                candles   = $cached.candles
                fromCache = $true
                stale     = $false
            }
        }
    }

    $boardCfg = $script:MoexBoards[$srcNorm]
    $moexInt  = $script:MoexNativeIntervals[$intNorm]
    $basePath = "$($script:MoexBaseUrl)/engines/$($boardCfg.engine)/markets/$($boardCfg.market)/boards/$($boardCfg.board)/securities/$tkrNorm/candles.json"

    try {
        $allCandles = [System.Collections.Generic.List[object]]::new()

        if ($Mode -eq 'tail') {
            $url = "${basePath}?interval=${moexInt}&iss.meta=off&iss.reverse=true&start=0"
            $resp = Invoke-MoexRestJson -Url $url
            if ($resp.candles -and $resp.candles.data) {
                $bars = @(ConvertFrom-MoexCandleRows -Columns $resp.candles.columns -Rows $resp.candles.data -Interval $intNorm | Select-Object -First 50)
                foreach ($b in $bars) { $allCandles.Add($b) }
            }
        }
        else {
            # Загрузка истории или ранних данных (до 2 страниц по 500 баров за 1 HTTP-запрос)
            $fromParam = if ($FromTs -gt 0) { "&from=$([Uri]::EscapeDataString((Format-MoexMskDateTime $FromTs)))" } else { '' }
            $tillParam = if ($TillTs -gt 0) { "&till=$([Uri]::EscapeDataString((Format-MoexMskDateTime $TillTs)))" } else { '' }

            $start = 0
            $maxPages = 30
            for ($page = 0; $page -lt $maxPages; $page++) {
                $url = "${basePath}?interval=${moexInt}&iss.meta=off${fromParam}${tillParam}&start=${start}"
                $resp = Invoke-MoexRestJson -Url $url
                if (-not $resp.candles -or -not $resp.candles.data -or $resp.candles.data.Count -eq 0) {
                    break
                }

                $bars = ConvertFrom-MoexCandleRows -Columns $resp.candles.columns -Rows $resp.candles.data -Interval $intNorm
                foreach ($b in $bars) { $allCandles.Add($b) }

                if ($resp.candles.data.Count -lt 500) {
                    break
                }
                $start += 500
            }
        }

        $sorted = @($allCandles | Sort-Object -Property ts -Unique)
        if ($sorted.Count -gt 0) {
            Save-CachedCandles -DbPath $DbPath -Source $srcNorm -Ticker $tkrNorm -Interval $intNorm `
                -Candles $sorted -SpanFromTs $FromTs -SpanTillTs $TillTs
        }

        # Убираем служебное поле ts перед отдачей клиенту
        $clean = foreach ($c in $sorted) {
            [PSCustomObject]@{
                time   = $c.time
                open   = $c.open
                high   = $c.high
                low    = $c.low
                close  = $c.close
                volume = $c.volume
            }
        }

        return [PSCustomObject]@{
            candles   = @($clean)
            fromCache = $false
            stale     = $false
        }
    }
    catch {
        # Офлайн-фолбэк: при недоступности MOEX отдаём данные из SQLite даже если TTL истёк
        $fallback = Get-CachedCandles -DbPath $DbPath -Source $srcNorm -Ticker $tkrNorm -Interval $intNorm `
            -FromTs $FromTs -TillTs $TillTs -AllowStale

        if ($fallback -and $fallback.candles.Count -gt 0) {
            return [PSCustomObject]@{
                candles   = $fallback.candles
                fromCache = $true
                stale     = $true
            }
        }

        throw "MOEX недоступен и кэш пуст для ${srcNorm}:${tkrNorm} ($intNorm): $($_.Exception.Message)"
    }
}

function Get-MoexQuotes {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string[]]$Tickers # Формат: @('TQBR:SBER', 'SNDX:IMOEX')
    )

    $result = @{}
    if (-not $Tickers -or $Tickers.Count -eq 0) {
        return $result
    }

    $nowTs = Get-UnixNow
    $toFetchBySource = @{}

    foreach ($raw in $Tickers) {
        if ([string]::IsNullOrWhiteSpace($raw)) { continue }
        $parts = $raw.Trim().ToUpperInvariant().Split(':')
        $src = if ($parts.Count -gt 1) { $parts[0] } else { 'TQBR' }
        $tkr = if ($parts.Count -gt 1) { $parts[1] } else { $parts[0] }
        $key = "${src}:${tkr}"

        # Проверяем краткосрочный кэш в памяти (3 сек)
        if ($script:MoexQuoteMemCache.ContainsKey($key)) {
            $entry = $script:MoexQuoteMemCache[$key]
            if (($nowTs - $entry.ts) -le 3) {
                $result[$key] = $entry.quote
                continue
            }
        }

        if (-not $toFetchBySource.ContainsKey($src)) {
            $toFetchBySource[$src] = [System.Collections.Generic.List[string]]::new()
        }
        if (-not $toFetchBySource[$src].Contains($tkr)) {
            $toFetchBySource[$src].Add($tkr)
        }
    }

    foreach ($src in $toFetchBySource.Keys) {
        $tkrList = $toFetchBySource[$src]
        if (-not $script:MoexBoards.ContainsKey($src)) { continue }

        $boardCfg = $script:MoexBoards[$src]
        $secParam = [Uri]::EscapeDataString(($tkrList -join ','))
        $url = "$($script:MoexBaseUrl)/engines/$($boardCfg.engine)/markets/$($boardCfg.market)/boards/$($boardCfg.board)/securities.json?iss.meta=off&iss.only=marketdata&securities=${secParam}"

        try {
            $resp = Invoke-MoexRestJson -Url $url -TimeoutSec 5
            $cols = $resp.marketdata.columns
            $cols = $resp.marketdata.columns
            $rows = ConvertTo-MoexRowList -RawData $resp.marketdata.data

            $idxSec  = [Array]::IndexOf($cols, 'SECID')
            $idxLast = [Array]::IndexOf($cols, 'LAST')
            $idxCurr = [Array]::IndexOf($cols, 'CURRENTVALUE')
            $idxPct  = [Array]::IndexOf($cols, 'LASTTOPREVPRICE')
            $idxLow  = [Array]::IndexOf($cols, 'LOW')
            $idxHigh = [Array]::IndexOf($cols, 'HIGH')
            $idxVol  = [Array]::IndexOf($cols, 'VOLTODAY')

            foreach ($r in $rows) {
                $secId = [string]$r[$idxSec]
                if ([string]::IsNullOrWhiteSpace($secId)) { continue }

                $rawPrice = if ($idxLast -ge 0 -and $null -ne $r[$idxLast]) {
                    $r[$idxLast]
                } elseif ($idxCurr -ge 0 -and $null -ne $r[$idxCurr]) {
                    $r[$idxCurr]
                } else {
                    $null
                }

                if ($null -eq $rawPrice) { continue }

                $quoteObj = [PSCustomObject]@{
                    price     = [double]$rawPrice
                    changePct = if ($idxPct -ge 0 -and $null -ne $r[$idxPct]) { [double]$r[$idxPct] } else { 0.0 }
                    low       = if ($idxLow -ge 0 -and $null -ne $r[$idxLow]) { [double]$r[$idxLow] } else { [double]$rawPrice }
                    high      = if ($idxHigh -ge 0 -and $null -ne $r[$idxHigh]) { [double]$r[$idxHigh] } else { [double]$rawPrice }
                    volToday  = if ($idxVol -ge 0 -and $null -ne $r[$idxVol]) { [double]$r[$idxVol] } else { 0.0 }
                    stale     = $false
                }

                $key = "${src}:${secId}"
                $result[$key] = $quoteObj
                $script:MoexQuoteMemCache[$key] = @{ ts = $nowTs; quote = $quoteObj }
            }
        }
        catch {
            # Офлайн-фолбэк для котировок: берём последние цены из SQLite кэша
            foreach ($tkr in $tkrList) {
                $key = "${src}:${tkr}"
                $cachedQuote = Get-LastCachedQuote -DbPath $DbPath -Source $src -Ticker $tkr
                if ($cachedQuote) {
                    $result[$key] = $cachedQuote
                }
            }
        }
    }

    return $result
}
