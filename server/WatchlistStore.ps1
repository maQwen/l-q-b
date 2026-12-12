# server/WatchlistStore.ps1
# Хранилище списков избранного (Watchlist) в SQLite поверх модуля SqliteNative

function Initialize-WatchlistDatabase {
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
        if (-not (Test-SqliteTable -Connection $db -TableName 'watchlists')) {
            New-SqliteTable -Connection $db -TableName 'watchlists' -IfNotExists -Columns ([ordered]@{
                id         = 'TEXT PRIMARY KEY'
                name       = 'TEXT NOT NULL'
                sort_order = 'INTEGER NOT NULL'
            })
        }

        if (-not (Test-SqliteTable -Connection $db -TableName 'watchlist_items')) {
            New-SqliteTable -Connection $db -TableName 'watchlist_items' -IfNotExists -Columns ([ordered]@{
                list_id    = 'TEXT NOT NULL'
                source     = 'TEXT NOT NULL'
                ticker     = 'TEXT NOT NULL'
                name       = 'TEXT NOT NULL'
                sort_order = 'INTEGER NOT NULL'
            })
            Invoke-SqliteQuery -Connection $db -Query @"
CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_items_pk
ON watchlist_items (list_id, source, ticker);
"@ | Out-Null
        }

        if (-not (Test-SqliteTable -Connection $db -TableName 'app_settings')) {
            New-SqliteTable -Connection $db -TableName 'app_settings' -IfNotExists -Columns ([ordered]@{
                key   = 'TEXT PRIMARY KEY'
                value = 'TEXT'
            })
        }

        # Если таблица watchlists пуста — заполняем дефолтными списками
        $existing = @(Invoke-SqliteQuery -Connection $db -Query "SELECT id FROM watchlists LIMIT 1;")
        if ($existing.Count -eq 0) {
            $defaultLists = @(
                [PSCustomObject]@{
                    id    = 'list_main'
                    name  = 'Основной'
                    items = @(
                        [PSCustomObject]@{ source = 'moex_shares'; ticker = 'SBER';  name = '' }
                        [PSCustomObject]@{ source = 'moex_shares'; ticker = 'GAZP';  name = '' }
                        [PSCustomObject]@{ source = 'moex_shares'; ticker = 'LKOH';  name = '' }
                        [PSCustomObject]@{ source = 'moex_shares'; ticker = 'YDEX';  name = '' }
                        [PSCustomObject]@{ source = 'moex_index';  ticker = 'IMOEX'; name = 'Индекс МосБиржи' }
                    )
                },
                [PSCustomObject]@{
                    id    = 'list_formulas'
                    name  = 'Формулы и спреды'
                    items = @(
                        [PSCustomObject]@{ source = 'formula'; ticker = 'TATNP/TATN'; name = 'Татнефть Преф/Обычка' }
                        [PSCustomObject]@{ source = 'formula'; ticker = 'SBERP/SBER'; name = 'Сбер Преф/Обычка' }
                    )
                }
            )
            Save-WatchlistStateInternal -Connection $db -ActiveId 'list_main' -Lists $defaultLists
        }
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}

function Save-WatchlistStateInternal {
    param(
        [Parameter(Mandatory = $true)]$Connection,
        [Parameter(Mandatory = $true)][string]$ActiveId,
        [Parameter(Mandatory = $true)]$Lists
    )

    Invoke-SqliteTransaction -Connection $Connection -ScriptBlock {
        Invoke-SqliteQuery -Connection $Connection -Query "DELETE FROM watchlist_items;" | Out-Null
        Invoke-SqliteQuery -Connection $Connection -Query "DELETE FROM watchlists;" | Out-Null

        $i = 0
        foreach ($l in $Lists) {
            $lId = [string]$l.id
            $lName = [string]$l.name
            if ([string]::IsNullOrWhiteSpace($lId) -or [string]::IsNullOrWhiteSpace($lName)) {
                continue
            }

            Invoke-SqliteQuery -Connection $Connection -Query @"
INSERT INTO watchlists (id, name, sort_order) VALUES (?, ?, ?);
"@ -Parameters @($lId, $lName, $i) | Out-Null
            $i++

            $j = 0
            if ($null -ne $l.items) {
                foreach ($it in $l.items) {
                    $src = ([string]$it.source).Trim()
                    $tkr = ([string]$it.ticker).Trim().ToUpperInvariant()
                    if ([string]::IsNullOrWhiteSpace($src) -or [string]::IsNullOrWhiteSpace($tkr)) {
                        continue
                    }
                    $itemName = if ($null -ne $it.name) { [string]$it.name } else { '' }

                    Invoke-SqliteQuery -Connection $Connection -Query @"
INSERT OR REPLACE INTO watchlist_items (list_id, source, ticker, name, sort_order)
VALUES (?, ?, ?, ?, ?);
"@ -Parameters @($lId, $src, $tkr, $itemName, $j) | Out-Null
                    $j++
                }
            }
        }

        Invoke-SqliteQuery -Connection $Connection -Query @"
INSERT OR REPLACE INTO app_settings (key, value) VALUES ('watchlist_active_id', ?);
"@ -Parameters @($ActiveId) | Out-Null
    }
}

function Get-WatchlistState {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath
    )

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        $listRows = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT id, name FROM watchlists ORDER BY sort_order ASC;
"@)
        $itemRows = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT list_id, source, ticker, name FROM watchlist_items ORDER BY sort_order ASC;
"@)
        $settingRows = @(Invoke-SqliteQuery -Connection $db -Query @"
SELECT value FROM app_settings WHERE key = 'watchlist_active_id' LIMIT 1;
"@)

        $itemsByList = @{}
        foreach ($ir in $itemRows) {
            $lid = [string]$ir.list_id
            if (-not $itemsByList.ContainsKey($lid)) {
                $itemsByList[$lid] = [System.Collections.Generic.List[object]]::new()
            }
            $itemsByList[$lid].Add(@{
                source = [string]$ir.source
                ticker = [string]$ir.ticker
                name   = [string]$ir.name
            })
        }

        $listsOut = [System.Collections.Generic.List[object]]::new()
        foreach ($lr in $listRows) {
            $lid = [string]$lr.id
            $itemsArr = if ($itemsByList.ContainsKey($lid)) { @($itemsByList[$lid].ToArray()) } else { @() }
            $listsOut.Add(@{
                id    = $lid
                name  = [string]$lr.name
                items = $itemsArr
            })
        }

        $activeId = if ($settingRows.Count -gt 0 -and -not [string]::IsNullOrWhiteSpace($settingRows[0].value)) {
            [string]$settingRows[0].value
        } elseif ($listsOut.Count -gt 0) {
            [string]$listsOut[0].id
        } else {
            'list_main'
        }

        return @{
            activeId = $activeId
            lists    = @($listsOut.ToArray())
        }
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }
}

function Save-WatchlistState {
    param(
        [Parameter(Mandatory = $true)][string]$DbPath,
        [Parameter(Mandatory = $true)][string]$ActiveId,
        [Parameter(Mandatory = $true)][array]$Lists
    )

    if (-not $Lists -or $Lists.Count -eq 0) {
        throw 'Список Watchlist не может быть пустым'
    }

    $db = Open-SqliteDatabase -Path $DbPath -BusyTimeoutMs 5000 -EnableWal
    try {
        Save-WatchlistStateInternal -Connection $db -ActiveId $ActiveId -Lists $Lists
    }
    finally {
        Close-SqliteDatabase -Connection $db
    }

    return Get-WatchlistState -DbPath $DbPath
}
