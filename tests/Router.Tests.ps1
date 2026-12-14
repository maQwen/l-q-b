# tests/Router.Tests.ps1
# Модульные тесты для server/Router.ps1 (совместимы с Pester 3.4+ и Pester 5)

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$SqliteModulePath = Join-Path $ProjectRoot 'modules\SqliteNative\SqliteNative.psd1'

if (Test-Path $SqliteModulePath) {
    Import-Module $SqliteModulePath -Force
} else {
    Import-Module SqliteNative -Force
}

. (Join-Path $ProjectRoot 'server\CacheStore.ps1')
. (Join-Path $ProjectRoot 'server\providers\MoexProvider.ps1')
. (Join-Path $ProjectRoot 'server\Router.ps1')
. (Join-Path $ProjectRoot 'server\WatchlistStore.ps1')

function New-MockHttpContext {
    param(
        [string]$Method = 'GET',
        [string]$RawUrl = 'http://localhost:8080/',
        [string]$Body = ''
    )

    $uri = [Uri]$RawUrl
    $qs = [System.Web.HttpUtility]::ParseQueryString($uri.Query)
    $outStream = [System.IO.MemoryStream]::new()

    $inStream = if ([string]::IsNullOrEmpty($Body)) {
        [System.IO.MemoryStream]::new()
    } else {
        [System.IO.MemoryStream]::new([System.Text.Encoding]::UTF8.GetBytes($Body))
    }

    $req = [PSCustomObject]@{
        HttpMethod  = $Method
        Url         = $uri
        RawUrl      = $uri.OriginalString
        QueryString = $qs
        InputStream = $inStream
    }

    $resp = [PSCustomObject]@{
        StatusCode      = 200
        ContentType     = ''
        ContentLength64 = 0L
        Headers         = [System.Net.WebHeaderCollection]::new()
        OutputStream    = $outStream
    }

    return [PSCustomObject]@{
        Request  = $req
        Response = $resp
    }
}

function Read-MockResponseText {
    param($Context)
    $bytes = $Context.Response.OutputStream.ToArray()
    return [System.Text.Encoding]::UTF8.GetString($bytes)
}

# Подключаем System.Web для ParseQueryString в тесте
Add-Type -AssemblyName System.Web

Describe 'Router (Маршрутизация REST API и безопасная раздача статики)' {
    $TestRoot   = Join-Path ([System.IO.Path]::GetTempPath()) ("moex_router_test_{0}" -f [guid]::NewGuid().ToString('N'))
    $TestPublic = Join-Path $TestRoot 'public'
    $TestDbPath = Join-Path $TestRoot 'cache.db'

    Initialize-WatchlistDatabase -DbPath $TestDbPath

    New-Item -ItemType Directory -Path $TestPublic -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $TestPublic 'index.html'), '<html><body>Тест MOEX</body></html>', [System.Text.Encoding]::UTF8)
    Initialize-CacheDatabase -DbPath $TestDbPath

    Context '1. REST API эндпоинты (/api/*)' {
        It 'GET /api/providers возвращает список зарегистрированных провайдеров' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/providers'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.providers.Count | Should Be 1
            $json.providers[0].id | Should Be 'MOEX'
        }

        It 'GET /api/candles возвращает 400 при отсутствии обязательных параметров' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/candles?source=TQBR'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 400
            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.error | Should Not BeNullOrEmpty
        }

        It 'GET /api/candles возвращает 404 для неизвестного источника' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/candles?source=UNKNOWN&ticker=AAA&interval=D1'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 404
        }

        It 'GET /api/candles корректно делегирует запрос провайдеру MOEX' {
            Mock Get-MoexCandles {
                return [PSCustomObject]@{
                    candles   = @([PSCustomObject]@{ time = '2026-12-11'; open = 100; high = 105; low = 99; close = 104; volume = 1000 })
                    fromCache = $false
                    stale     = $false
                }
            }

            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/candles?source=TQBR&ticker=SBER&interval=D1'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.candles.Count | Should Be 1
            $json.candles[0].close | Should Be 104
        }

        It 'GET /api/quotes группирует тикеры и возвращает котировки' {
            Mock Get-MoexQuotes {
                return @{
                    'TQBR:SBER'  = [PSCustomObject]@{ price = 275.0; changePct = 1.5; low = 270; high = 276; volToday = 50000; stale = $false }
                    'SNDX:IMOEX' = [PSCustomObject]@{ price = 2860.0; changePct = 0.2; low = 2850; high = 2870; volToday = 0; stale = $false }
                }
            }

            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/quotes?tickers=TQBR:SBER,SNDX:IMOEX'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.quotes.'TQBR:SBER'.price | Should Be 275.0
            $json.quotes.'SNDX:IMOEX'.price | Should Be 2860.0
        }

        It 'POST /api/cache/clear очищает кэш и возвращает ok=true' {
            Mock Clear-CacheDatabase { }

            $ctx = New-MockHttpContext -Method 'POST' -RawUrl 'http://localhost:8080/api/cache/clear'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.ok | Should Be $true
            Assert-MockCalled Clear-CacheDatabase -Times 1
        }

        It 'GET /api/providers отдаёт структурированные sources и скрывает внутренний FILE' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/providers'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.providers.Count | Should Be 1
            $json.providers[0].sources.Count | Should Be 2
            $json.providers[0].sources[0].id | Should Be 'TQBR'
            $json.providers[0].sources[0].key | Should Be 'moex_shares'
        }

        It 'POST /api/candles/import сохраняет свечи из файла в SQLite и отдаёт их по GET /api/candles?source=FILE' {
            $importPayload = @{
                ticker   = 'BRENT'
                interval = 'D1'
                candles  = @(
                    @{ time = '2026-12-10'; open = 72.1; high = 73.0; low = 71.8; close = 72.8; volume = 1000 }
                    @{ time = '2026-12-11'; open = 72.8; high = 74.2; low = 72.5; close = 73.9; volume = 1200 }
                )
            } | ConvertTo-Json -Depth 4 -Compress

            $ctxPost = New-MockHttpContext -Method 'POST' -RawUrl 'http://localhost:8080/api/candles/import' -Body $importPayload
            Invoke-HttpRequest -Context $ctxPost -DbPath $TestDbPath -PublicDir $TestPublic

            $ctxPost.Response.StatusCode | Should Be 200
            $postJson = (Read-MockResponseText $ctxPost) | ConvertFrom-Json
            $postJson.ok | Should Be $true
            $postJson.totalCount | Should Be 2

            # Проверяем чтение импортированных данных через GET /api/candles?source=FILE
            $ctxGet = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/candles?source=FILE&ticker=BRENT&interval=D1'
            Invoke-HttpRequest -Context $ctxGet -DbPath $TestDbPath -PublicDir $TestPublic

            $ctxGet.Response.StatusCode | Should Be 200
            $getJson = (Read-MockResponseText $ctxGet) | ConvertFrom-Json
            $getJson.candles.Count | Should Be 2
            $getJson.candles[1].close | Should Be 73.9
        }

        It 'GET /api/watchlists возвращает стартовые списки из SQLite' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/api/watchlists'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $json = (Read-MockResponseText $ctx) | ConvertFrom-Json
            $json.activeId | Should Be 'list_main'
            $json.lists.Count | Should Be 2
        }

        It 'PUT /api/watchlists сохраняет обновлённые списки в SQLite' {
            $wlPayload = '{"activeId":"list_new","lists":[{"id":"list_new","name":"Тестовый список","items":[{"source":"moex_shares","ticker":"GAZP","name":"Газпром"}]}]}'

            $ctxPut = New-MockHttpContext -Method 'PUT' -RawUrl 'http://localhost:8080/api/watchlists' -Body $wlPayload
            Invoke-HttpRequest -Context $ctxPut -DbPath $TestDbPath -PublicDir $TestPublic

            $ctxPut.Response.StatusCode | Should Be 200
            $rawResp = Read-MockResponseText $ctxPut
            $rawResp | Should Match '"ticker"\s*:\s*"GAZP"'

            $json = (Read-MockResponseText $ctxPut) | ConvertFrom-Json
            $json.activeId | Should Be 'list_new'
            @($json.lists)[0].name | Should Be 'Тестовый список'
            @(@($json.lists)[0].items)[0].ticker | Should Be 'GAZP'
        }
    }

    Context '2. Раздача статики из public/ и безопасность' {
        It 'Отдаёт index.html по корневому пути / с кодировкой UTF-8' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $ctx.Response.ContentType | Should Be 'text/html; charset=utf-8'
            (Read-MockResponseText $ctx) | Should Be '<html><body>Тест MOEX</body></html>'
        }

        It 'Возвращает 404 для несуществующего файла в public/' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/missing.js'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 404
        }

        It 'Блокирует попытку Path Traversal (выход за пределы public/) кодом 403' {
            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/../../server.ps1'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 403
        }

        It 'Склеивает директивы <!-- @include ... --> внутри HTML и блокирует выход за пределы public/' {
            $partialsDir = Join-Path $TestPublic 'partials'
            New-Item -ItemType Directory -Path $partialsDir -Force | Out-Null

            $partFile = Join-Path $partialsDir 'footer.html'
            [System.IO.File]::WriteAllText($partFile, '<footer>Встроенный футер</footer>', [System.Text.Encoding]::UTF8)

            # Секретный файл за пределами public/
            $secretFile = Join-Path $TestRoot 'secret.txt'
            [System.IO.File]::WriteAllText($secretFile, 'TOP_SECRET_DATA', [System.Text.Encoding]::UTF8)

            $tplHtml = @'
<html>
<body>
<!-- @include partials/footer.html -->
<!-- @include ../secret.txt -->
<!-- @include partials/missing.html -->
</body>
</html>
'@
            [System.IO.File]::WriteAllText((Join-Path $TestPublic 'index.html'), $tplHtml, [System.Text.Encoding]::UTF8)

            $ctx = New-MockHttpContext -Method 'GET' -RawUrl 'http://localhost:8080/'
            Invoke-HttpRequest -Context $ctx -DbPath $TestDbPath -PublicDir $TestPublic

            $ctx.Response.StatusCode | Should Be 200
            $html = Read-MockResponseText $ctx

            $html | Should Match '<footer>Встроенный футер</footer>'
            $html | Should Not Match 'TOP_SECRET_DATA'
            $html | Should Match 'include blocked'
            $html | Should Match 'include not found'
        }
    }

    Remove-Item -Path $TestRoot -Recurse -Force -ErrorAction SilentlyContinue
}
