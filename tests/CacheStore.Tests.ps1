# tests/CacheStore.Tests.ps1
# Модульные тесты для server/CacheStore.ps1 (совместимы с Pester 3.4+ и Pester 5)

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$SqliteModulePath = Join-Path $ProjectRoot 'modules\SqliteNative\SqliteNative.psd1'

# Если модуль лежит в системном PSModulePath, импортируем по имени, иначе по локальному пути
if (Test-Path $SqliteModulePath) {
    Import-Module $SqliteModulePath -Force
} else {
    Import-Module SqliteNative -Force
}

. (Join-Path $ProjectRoot 'server\CacheStore.ps1')

Describe 'CacheStore (SQLite кэш свечей и котировок)' {
    $TestDbPath = Join-Path ([System.IO.Path]::GetTempPath()) ("moex_cache_test_{0}.db" -f [guid]::NewGuid().ToString('N'))

    Context '1. Инициализация схемы базы данных' {
        It 'Создаёт таблицы candles и cache_spans без ошибок' {
            Initialize-CacheDatabase -DbPath $TestDbPath
            Test-Path $TestDbPath | Should Be $true

            $db = Open-SqliteDatabase -Path $TestDbPath
            try {
                Test-SqliteTable -Connection $db -TableName 'candles' | Should Be $true
                Test-SqliteTable -Connection $db -TableName 'cache_spans' | Should Be $true
            }
            finally {
                Close-SqliteDatabase -Connection $db
            }
        }

        It 'Повторный вызов Initialize-CacheDatabase не вызывает ошибок' {
            { Initialize-CacheDatabase -DbPath $TestDbPath } | Should Not Throw
        }
    }

    Context '2. Запись, обновление (OrReplace) и чтение свечей' {
        It 'Сохраняет и читает внутридневные свечи (M1) с числовым time' {
            $candlesM1 = @(
                [PSCustomObject]@{ ts = 1733900400; time = '1733900400'; open = 270.0; high = 271.0; low = 269.5; close = 270.5; volume = 1000 }
                [PSCustomObject]@{ ts = 1733900460; time = '1733900460'; open = 270.5; high = 272.0; low = 270.5; close = 271.8; volume = 1500 }
            )

            Save-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -Candles $candlesM1 -SpanFromTs 1733900400 -SpanTillTs 1733900460

            $res = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs 1733900400 -TillTs 1733900460

            $res | Should Not BeNullOrEmpty
            $res.stale | Should Be $false
            $res.candles.Count | Should Be 2
            $res.candles[0].time | Should Be 1733900400
            $res.candles[1].close | Should Be 271.8
        }

        It 'Перезаписывает существующую свечу при обновлении хвоста (OrReplace)' {
            $updatedBar = @(
                [PSCustomObject]@{ ts = 1733900460; time = '1733900460'; open = 270.5; high = 273.0; low = 270.5; close = 272.9; volume = 2200 }
            )

            Save-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' -Candles $updatedBar

            $res = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs 1733900400 -TillTs 1733900460

            $res.candles.Count | Should Be 2
            $res.candles[1].close | Should Be 272.9
            $res.candles[1].volume | Should Be 2200
        }

        It 'Сохраняет и читает дневные свечи (D1) со строковым time YYYY-MM-DD' {
            $candlesD1 = @(
                [PSCustomObject]@{ ts = 1733788800; time = '2024-12-10'; open = 265.0; high = 270.0; low = 264.0; close = 269.0; volume = 500000 }
                [PSCustomObject]@{ ts = 1733875200; time = '2024-12-11'; open = 269.0; high = 275.0; low = 268.0; close = 274.38; volume = 620000 }
            )

            Save-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'D1' `
                -Candles $candlesD1 -SpanFromTs 1733788800 -SpanTillTs 1733875200

            $res = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'D1' `
                -FromTs 1733788800 -TillTs 1733875200

            $res | Should Not BeNullOrEmpty
            $res.candles[0].time | Should Be '2024-12-10'
            $res.candles[1].time | Should Be '2024-12-11'
        }
    
        It 'Поддерживает произвольные интервалы (например, M5 с числовым time и W1 со строковым)' {
            $candlesW1 = @(
                [PSCustomObject]@{ ts = 1733702400; time = '2024-12-09'; open = 260.0; high = 275.0; low = 259.0; close = 274.0; volume = 2500000 }
            )
            Save-CachedCandles -DbPath $TestDbPath -Source 'CRYPTO' -Ticker 'BTCUSDT' -Interval 'W1' `
                -Candles $candlesW1 -SpanFromTs 1733702400 -SpanTillTs 1733702400

            $res = Get-CachedCandles -DbPath $TestDbPath -Source 'CRYPTO' -Ticker 'BTCUSDT' -Interval 'W1' `
                -FromTs 1733702400 -TillTs 1733702400

            $res | Should Not BeNullOrEmpty
            $res.candles[0].time | Should Be '2024-12-09'
        }
    }

    Context '3. Склейка спанов, контроль TTL и офлайн-фолбэк (-AllowStale)' {
        It 'Склеивает смежные загруженные отрезки в один непрерывный спан' {
            $part2 = @(
                [PSCustomObject]@{ ts = 1733900520; time = '1733900520'; open = 272.9; high = 273.5; low = 272.0; close = 273.1; volume = 900 }
            )
            Save-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -Candles $part2 -SpanFromTs 1733900520 -SpanTillTs 1733900520

            # Запрашиваем весь диапазон целиком (от 400 до 520)
            $res = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs 1733900400 -TillTs 1733900520

            $res | Should Not BeNullOrEmpty
            $res.candles.Count | Should Be 3
            $res.stale | Should Be $false
        }

        It 'Не возвращает просроченные данные без -AllowStale, но возвращает их с -AllowStale' {
            # Искусственно состариваем запись в cache_spans (ставим updated_at = 1)
            $db = Open-SqliteDatabase -Path $TestDbPath
            try {
                Invoke-SqliteQuery -Connection $db -Query "UPDATE cache_spans SET updated_at = 1 WHERE ticker = 'SBER' AND interval = 'M1';" | Out-Null
            }
            finally {
                Close-SqliteDatabase -Connection $db
            }

            $freshOnly = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs 1733900400 -TillTs 1733900520
            $freshOnly | Should BeNullOrEmpty

            $staleAllowed = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs 1733900400 -TillTs 1733900520 -AllowStale
            $staleAllowed | Should Not BeNullOrEmpty
            $staleAllowed.stale | Should Be $true
            $staleAllowed.candles.Count | Should Be 3
        }
    }

    Context '4. Офлайн-котировки и очистка кэша' {
        It 'Формирует офлайн-котировку и % изменения по последним свечам' {
            $quote = Get-LastCachedQuote -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER'
            $quote | Should Not BeNullOrEmpty
            $quote.price | Should Be 274.38
            $quote.changePct | Should Be 2.0
            $quote.stale | Should Be $true
        }

        It 'Очищает биржевой кэш через Clear-CacheDatabase, сохраняя импортированные файлы (FILE)' {
            $fileBars = @(
                [PSCustomObject]@{ ts = 1733875200; time = '2024-12-11'; open = 70.0; high = 72.0; low = 69.5; close = 71.5; volume = 1000 }
            )
            Save-CachedCandles -DbPath $TestDbPath -Source 'FILE' -Ticker 'BRENT' -Interval 'D1' -Candles $fileBars

            Clear-CacheDatabase -DbPath $TestDbPath

            $moexRes = Get-CachedCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'D1' -AllowStale
            $moexRes | Should BeNullOrEmpty

            $fileRes = Get-CachedCandles -DbPath $TestDbPath -Source 'FILE' -Ticker 'BRENT' -Interval 'D1' -AllowStale
            $fileRes | Should Not BeNullOrEmpty
            $fileRes.candles.Count | Should Be 1
        }
    }

    # Удаляем временные файлы тестовой БД (включая WAL и SHM)
    Get-Item "$TestDbPath*" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}
