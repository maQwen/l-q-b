# server/CacheStore.ps1
# Универсальный слой кэширования котировок в SQLite поверх модуля SqliteNative
# Не привязан к конкретному провайдеру или фиксированному списку таймфреймов

function Get-IntervalTtlSeconds {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Interval,
        [int]$OverrideTtl = -1
    )

    if ($OverrideTtl -ge 0) {
        return $OverrideTtl
    }

    $norm = $Interval.Trim().ToUpperInvariant()

    if ($norm -match '^(D|W|MN)\d*$') {
        return 0 # Дневные, недельные и месячные бары хранятся бессрочно
    }
    if ($norm -match '^H\d+$') {
        return 365 * 86400 # Любые часовые интервалы (H1, H4 и т.д.) — 365 дней
    }
    if ($norm -match '^M(\d+)$') {
        $mins = [int]$Matches[1]
        if ($mins -lt 10) {
            return 14 * 86400 # Короткие минутки (M1, M5 и т.д.) — 14 дней
        }
        return 90 * 86400 # Старшие минутки (M10, M15, M30 и т.д.) — 90 дней
    }

    return 86400 # Безопасный фолбэк для нестандартных интервалов — 1 сутки
}

function Test-IsDateOnlyInterval {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Interval
    )

    return ($Interval.Trim().ToUpperInvariant() -match '^(D|W|MN)\d*$')
}

function Get-UnixNow {
    return [int64][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
}

function Initialize-CacheDatabase {
    param(
        [Parameter(Mandatory = $true)]
        [string]$DbPath
    )

    $dir = Split-Path -Parent $DbPath
    if ($dir -and -not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        if (-not (Test-SqliteTable -Connection $db -TableName 'candles')) {
            New-SqliteTable -Connection $db -TableName 'candles' -IfNotExists -Columns ([ordered]@{
                source   = 'TEXT NOT NULL'
                ticker   = 'TEXT NOT NULL'
                interval = 'TEXT NOT NULL'
                ts       = 'INTEGER NOT NULL'
                time_val = 'TEXT NOT NULL'
                open     = 'REAL NOT NULL'
                high     = 'REAL NOT NULL'
                low      = 'REAL NOT NULL'
                close    = 'REAL NOT NULL'
                volume   = 'REAL NOT NULL'
            })
            Invoke-SqliteQuery -Connection $db -Query @"
CREATE UNIQUE INDEX IF NOT EXISTS idx_candles_pk
ON candles (source, ticker, interval, ts);
"@ | Out-Null
        }

        if (-not (Test-SqliteTable -Connection $db -TableName 'cache_spans')) {
            New-SqliteTable -Connection $db -TableName 'cache_spans' -IfNotExists -Columns ([ordered]@{
                source     = 'TEXT NOT NULL'
                ticker     = 'TEXT NOT NULL'
                interval   = 'TEXT NOT NULL'
                from_ts    = 'INTEGER NOT NULL'
                till_ts    = 'INTEGER NOT NULL'
                updated_at = 'INTEGER NOT NULL'
            })
            Invoke-SqliteQuery -Connection $db -Query @"
CREATE INDEX IF NOT EXISTS idx_spans_lookup
ON cache_spans (source, ticker, interval, from_ts, till_ts);
"@ | Out-Null
        }
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}

function Save-CachedCandles {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Ticker,
        [Parameter(Mandatory = $true)][string]$Interval,
        [Parameter(Mandatory = $true)][array]$Candles,
        [int64]$SpanFromTs = 0,
        [int64]$SpanTillTs = 0
    )

    if (-not $Candles -or $Candles.Count -eq 0) {
        return
    }

    $rows = foreach ($c in $Candles) {
        [PSCustomObject]@{
            source   = $Source
            ticker   = $Ticker
            interval = $Interval
            ts       = [int64]$c.ts
            time_val = [string]$c.time
            open     = [double]$c.open
            high     = [double]$c.high
            low      = [double]$c.low
            close    = [double]$c.close
            volume   = [double]$c.volume
        }
    }

    $minTs = ($rows | Measure-Object -Property ts -Minimum).Minimum
    $maxTs = ($rows | Measure-Object -Property ts -Maximum).Maximum
    if ($SpanFromTs -le 0) { $SpanFromTs = [int64]$minTs }
    if ($SpanTillTs -le 0) { $SpanTillTs = [int64]$maxTs }
    $now = Get-UnixNow

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        Invoke-SqliteTransaction -Connection $db -ScriptBlock {
            Add-SqliteData -Connection $db -TableName 'candles' -Data $rows -OrReplace

            $existing = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT rowid, from_ts, till_ts, updated_at
FROM cache_spans
WHERE source = ? AND ticker = ? AND interval = ?
  AND till_ts >= ? AND from_ts <= ?;
"@ -Parameters @($Source, $Ticker, $Interval, ($SpanFromTs - 86400), ($SpanTillTs + 86400)))

            $mergedFrom = $SpanFromTs
            $mergedTill = $SpanTillTs

            if ($existing.Count -gt 0) {
                foreach ($sp in $existing) {
                    if ([int64]$sp.from_ts -lt $mergedFrom) { $mergedFrom = [int64]$sp.from_ts }
                    if ([int64]$sp.till_ts -gt $mergedTill) { $mergedTill = [int64]$sp.till_ts }
                }
                Invoke-SqliteQuery -Connection $db -Query @"
DELETE FROM cache_spans
WHERE source = ? AND ticker = ? AND interval = ?
  AND till_ts >= ? AND from_ts <= ?;
"@ -Parameters @($Source, $Ticker, $Interval, ($SpanFromTs - 86400), ($SpanTillTs + 86400)) | Out-Null
            }

            Invoke-SqliteQuery -Connection $db -Query @"
INSERT INTO cache_spans (source, ticker, interval, from_ts, till_ts, updated_at)
VALUES (?, ?, ?, ?, ?, ?);
"@ -Parameters @($Source, $Ticker, $Interval, $mergedFrom, $mergedTill, $now) | Out-Null
        }
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}

function Get-CachedCandles {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Ticker,
        [Parameter(Mandatory = $true)][string]$Interval,
        [int64]$FromTs = 0,
        [int64]$TillTs = 0,
        [int]$TtlSeconds = -1,
        [switch]$AllowStale
    )

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        $isFresh = $false
        $ttl = Get-IntervalTtlSeconds -Interval $Interval -OverrideTtl $TtlSeconds
        $now = Get-UnixNow

        if ($FromTs -gt 0 -and $TillTs -gt 0) {
            $spans = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT from_ts, till_ts, updated_at
FROM cache_spans
WHERE source = ? AND ticker = ? AND interval = ?
  AND from_ts <= ? AND till_ts >= ?
ORDER BY updated_at DESC
LIMIT 1;
"@ -Parameters @($Source, $Ticker, $Interval, $FromTs, $TillTs))

            if ($spans.Count -gt 0) {
                $age = $now - [int64]$spans[0].updated_at
                if ($ttl -eq 0 -or $age -le $ttl) {
                    $isFresh = $true
                }
            }
        }

        if (-not $isFresh -and -not $AllowStale) {
            return $null
        }

        $query = "SELECT ts, time_val, open, high, low, close, volume FROM candles WHERE source = ? AND ticker = ? AND interval = ?"
        $params = [System.Collections.Generic.List[object]]::new()
        $params.Add($Source)
        $params.Add($Ticker)
        $params.Add($Interval)

        if ($FromTs -gt 0) {
            $query += " AND ts >= ?"
            $params.Add($FromTs)
        }
        if ($TillTs -gt 0) {
            $query += " AND ts <= ?"
            $params.Add($TillTs)
        }
        $query += " ORDER BY ts ASC;"

        $rows = @(Invoke-SqliteQuery -Connection $db -Query $query -Parameters $params.ToArray())
        if ($rows.Count -eq 0) {
            return $null
        }

        $isDateOnly = Test-IsDateOnlyInterval -Interval $Interval

        $result = foreach ($r in $rows) {
            $timeOut = if ($isDateOnly) { [string]$r.time_val } else { [int64]$r.ts }
            [PSCustomObject]@{
                time   = $timeOut
                open   = [double]$r.open
                high   = [double]$r.high
                low    = [double]$r.low
                close  = [double]$r.close
                volume = [double]$r.volume
            }
        }

        return [PSCustomObject]@{
            candles = @($result)
            stale   = (-not $isFresh)
        }
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}

function Get-LastCachedQuote {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string]$Source,
        [Parameter(Mandatory = $true)][string]$Ticker
    )

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        $rows = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT close, high, low, volume
FROM candles
WHERE source = ? AND ticker = ? AND interval = (
    SELECT interval FROM candles
    WHERE source = ? AND ticker = ?
    ORDER BY (interval LIKE 'D%') DESC, ts DESC
    LIMIT 1
)
ORDER BY ts DESC
LIMIT 2;
"@ -Parameters @($Source, $Ticker, $Source, $Ticker))

        if ($rows.Count -eq 0) {
            return $null
        }

        $last = [double]$rows[0].close
        $prev = if ($rows.Count -gt 1) { [double]$rows[1].close } else { $last }
        $pct = if ($prev -ne 0) { [Math]::Round((($last - $prev) / $prev) * 100, 2) } else { 0.0 }

        return [PSCustomObject]@{
            price     = $last
            changePct = $pct
            low       = [double]$rows[0].low
            high      = [double]$rows[0].high
            volToday  = [double]$rows[0].volume
            stale     = $true
        }
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}

function Clear-CacheDatabase {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath
    )

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        Invoke-SqliteQuery -Connection $db -Query "DELETE FROM candles WHERE source <> 'FILE';" | Out-Null
        Invoke-SqliteQuery -Connection $db -Query "DELETE FROM cache_spans WHERE source <> 'FILE';" | Out-Null
        Invoke-SqliteQuery -Connection $db -Query "VACUUM;" | Out-Null
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}
