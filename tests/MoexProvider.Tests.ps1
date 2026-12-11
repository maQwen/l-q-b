# tests/MoexProvider.Tests.ps1
# Модульные тесты для server/providers/MoexProvider.ps1 (совместимы с Pester 3.4+ и Pester 5)

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$SqliteModulePath = Join-Path $ProjectRoot 'modules\SqliteNative\SqliteNative.psd1'

if (Test-Path $SqliteModulePath) {
    Import-Module $SqliteModulePath -Force
} else {
    Import-Module SqliteNative -Force
}

. (Join-Path $ProjectRoot 'server\CacheStore.ps1')
. (Join-Path $ProjectRoot 'server\providers\MoexProvider.ps1')

Describe 'MoexProvider (Парсинг MOEX ISS, кэш и офлайн-фолбэк)' {
    $TestDbPath = Join-Path ([System.IO.Path]::GetTempPath()) ("moex_prov_test_{0}.db" -f [guid]::NewGuid().ToString('N'))
    Initialize-CacheDatabase -DbPath $TestDbPath

    Context '1. Метаданные и валидация параметров' {
        It 'Возвращает корректную информацию о провайдере' {
            $info = Get-MoexProviderInfo
            $info.id | Should Be 'MOEX'
            $info.sources.id -contains 'TQBR' | Should Be $true
            $info.sources.id -contains 'SNDX' | Should Be $true
            $info.nativeIntervals -contains 'M1' | Should Be $true
            $info.nativeIntervals -contains 'D1' | Should Be $true
        }

        It 'Выбрасывает исключение для ненативного интервала (например, M5)' {
            { Get-MoexCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M5' } | Should Throw
        }
    }

    Context '2. Загрузка и парсинг свечей (M1, D1, tail) и кэширование' {
        It 'Парсит внутридневные свечи M1 с переводом +03:00 в Unix timestamp и игнорирует null-строки' {
            Mock Invoke-MoexRestJson {
                return [PSCustomObject]@{
                    candles = [PSCustomObject]@{
                        columns = @('open', 'close', 'high', 'low', 'value', 'volume', 'begin', 'end')
                        data    = @(
                            @(270.0, 271.5, 272.0, 269.8, 100000, 500, '2026-12-11 10:00:00', '2026-12-11 10:00:59'),
                            @($null, $null, $null, $null, 0, 0, '2026-12-11 10:01:00', '2026-12-11 10:01:59'),
                            @(271.5, 272.0, 272.5, 271.0, 120000, 600, '2026-12-11 10:02:00', '2026-12-11 10:02:59')
                        )
                    }
                }
            }

            # 2026-12-11 10:00:00 +03:00 = 2026-12-11 07:00:00 UTC = 1796972400
            $fromTs = 1796972400
            $tillTs = 1796972520

            $res = Get-MoexCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs $fromTs -TillTs $tillTs -Mode 'history'

            $res.fromCache | Should Be $false
            $res.stale | Should Be $false
            $res.candles.Count | Should Be 2
            $res.candles[0].time | Should Be 1796972400
            $res.candles[0].open | Should Be 270.0
            $res.candles[1].time | Should Be 1796972520
            $res.candles[1].close | Should Be 272.0
        }

        It 'Повторный запрос того же диапазона берётся из SQLite кэша без обращения к сети' {
            Mock Invoke-MoexRestJson {
                throw 'Сетевой вызов не должен происходить при попадании в свежий кэш!'
            }

            $res = Get-MoexCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' `
                -FromTs 1796972400 -TillTs 1796972520 -Mode 'history'

            $res.fromCache | Should Be $true
            $res.stale | Should Be $false
            $res.candles.Count | Should Be 2
        }

        It 'Парсит дневные свечи D1 со строковым полем time YYYY-MM-DD' {
            Mock Invoke-MoexRestJson {
                return [PSCustomObject]@{
                    candles = [PSCustomObject]@{
                        columns = @('open', 'close', 'high', 'low', 'volume', 'begin')
                        data    = @(
                            @(265.0, 268.0, 269.0, 264.0, 500000, '2026-12-10 00:00:00'),
                            @(268.0, 272.0, 273.0, 267.5, 610000, '2026-12-11 00:00:00')
                        )
                    }
                }
            }

            $res = Get-MoexCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'D1' `
                -FromTs 1796860800 -TillTs 1796947200 -Mode 'history'

            $res.candles.Count | Should Be 2
            $res.candles[0].time | Should Be '2026-12-10'
            $res.candles[1].time | Should Be '2026-12-11'
        }

        It 'В режиме tail отправляет запрос с iss.reverse=true' {
            $script:CapturedUrl = ''
            Mock Invoke-MoexRestJson {
                param($Url)
                $script:CapturedUrl = $Url
                return [PSCustomObject]@{
                    candles = [PSCustomObject]@{
                        columns = @('open', 'close', 'high', 'low', 'volume', 'begin')
                        data    = @(
                            , @(272.0, 272.5, 273.0, 271.8, 300, '2026-12-11 10:03:00')
                        )
                    }
                }
            }

            $res = Get-MoexCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'M1' -Mode 'tail'
            ($script:CapturedUrl -match 'iss\.reverse=true') | Should Be $true
            $res.candles.Count | Should Be 1
        }
    }

    Context '3. Пакетные котировки marketdata (акции + индексы) и кэш в памяти' {
        It 'Загружает котировки для TQBR (LAST) и SNDX (CURRENTVALUE)' {
            $script:MoexQuoteMemCache.Clear()

            Mock Invoke-MoexRestJson {
                param($Url)
                if ($Url -match '/boards/TQBR/') {
                    return [PSCustomObject]@{
                        marketdata = [PSCustomObject]@{
                            columns = @('SECID', 'LAST', 'LASTTOPREVPRICE', 'LOW', 'HIGH', 'VOLTODAY')
                            data    = @(
                                @('SBER', 272.5, 1.68, 268.0, 273.0, 45000000)
                            )
                        }
                    }
                }
                if ($Url -match '/boards/SNDX/') {
                    return [PSCustomObject]@{
                        marketdata = [PSCustomObject]@{
                            columns = @('SECID', 'CURRENTVALUE', 'LASTTOPREVPRICE', 'LOW', 'HIGH', 'VOLTODAY')
                            data    = @(
                                @('IMOEX', 2850.4, -0.45, 2840.0, 2875.0, $null)
                            )
                        }
                    }
                }
            }

            $quotes = Get-MoexQuotes -DbPath $TestDbPath -Tickers @('TQBR:SBER', 'SNDX:IMOEX')

            $quotes['TQBR:SBER'].price | Should Be 272.5
            $quotes['TQBR:SBER'].changePct | Should Be 1.68
            $quotes['TQBR:SBER'].stale | Should Be $false

            $quotes['SNDX:IMOEX'].price | Should Be 2850.4
            $quotes['SNDX:IMOEX'].changePct | Should Be -0.45
            $quotes['SNDX:IMOEX'].volToday | Should Be 0.0
        }

        It 'Возвращает котировки из кэша в памяти при повторном запросе в течение 3 секунд' {
            Mock Invoke-MoexRestJson {
                throw 'Повторный HTTP-запрос котировок не должен выполняться в пределах 3 сек!'
            }

            $quotes = Get-MoexQuotes -DbPath $TestDbPath -Tickers @('TQBR:SBER')
            $quotes['TQBR:SBER'].price | Should Be 272.5
        }
    }

    Context '4. Офлайн-фолбэк при недоступности Мосбиржи' {
        It 'Возвращает свечи из SQLite с флагом stale=$true при сетевой ошибке' {
            Mock Invoke-MoexRestJson {
                throw 'The operation has timed out'
            }

            # Режим tail всегда пытается идти в сеть, но при ошибке должен вернуть кэш
            $res = Get-MoexCandles -DbPath $TestDbPath -Source 'TQBR' -Ticker 'SBER' -Interval 'D1' -Mode 'tail'
            $res.fromCache | Should Be $true
            $res.stale | Should Be $true
            $res.candles.Count | Should Be 2
        }

        It 'Возвращает последние цены из SQLite для котировок с флагом stale=$true при сбое сети' {
            $script:MoexQuoteMemCache.Clear()

            Mock Invoke-MoexRestJson {
                throw 'Unable to connect to the remote server'
            }

            $quotes = Get-MoexQuotes -DbPath $TestDbPath -Tickers @('TQBR:SBER')
            $quotes['TQBR:SBER'] | Should Not BeNullOrEmpty
            $quotes['TQBR:SBER'].price | Should Be 272.0
            $quotes['TQBR:SBER'].stale | Should Be $true
        }
    }

    Get-Item "$TestDbPath*" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}
