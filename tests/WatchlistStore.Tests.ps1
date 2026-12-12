# tests/WatchlistStore.Tests.ps1
# Модульные тесты для server/WatchlistStore.ps1 (совместимы с Pester 3.4+ и Pester 5)

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$SqliteModulePath = Join-Path $ProjectRoot 'modules\SqliteNative\SqliteNative.psd1'

if (Test-Path $SqliteModulePath) {
    Import-Module $SqliteModulePath -Force
} else {
    Import-Module SqliteNative -Force
}

. (Join-Path $ProjectRoot 'server\WatchlistStore.ps1')

Describe 'WatchlistStore (Хранение списков избранного в SQLite)' {
    $TestDbPath = Join-Path ([System.IO.Path]::GetTempPath()) ("moex_wl_test_{0}.db" -f [guid]::NewGuid().ToString('N'))

    Context '1. Инициализация и стартовые списки' {
        It 'Создаёт таблицы и заполняет 2 стартовых списка при пустой БД' {
            Initialize-WatchlistDatabase -DbPath $TestDbPath

            $state = Get-WatchlistState -DbPath $TestDbPath
            $state.activeId | Should Be 'list_main'
            $state.lists.Count | Should Be 2
            $state.lists[0].name | Should Be 'Основной'
            $state.lists[0].items.Count | Should Be 5
            $state.lists[1].items[0].ticker | Should Be 'TATNP/TATN'
        }

        It 'Повторный вызов Initialize-WatchlistDatabase не дублирует списки' {
            Initialize-WatchlistDatabase -DbPath $TestDbPath
            $state = Get-WatchlistState -DbPath $TestDbPath
            $state.lists.Count | Should Be 2
        }
    }

    Context '2. Обновление состояния списков и позиций' {
        It 'Сохраняет изменения списков, порядок элементов и активный список' {
            $newLists = @(
                [PSCustomObject]@{
                    id    = 'list_custom'
                    name  = 'Мой портфель'
                    items = @(
                        [PSCustomObject]@{ source = 'moex_shares'; ticker = 'sber'; name = 'Сбербанк' }
                        [PSCustomObject]@{ source = 'file';        ticker = 'BRENT'; name = 'Нефть' }
                    )
                }
            )

            $saved = Save-WatchlistState -DbPath $TestDbPath -ActiveId 'list_custom' -Lists $newLists
            $saved.activeId | Should Be 'list_custom'
            $saved.lists.Count | Should Be 1
            $saved.lists[0].name | Should Be 'Мой портфель'
            $saved.lists[0].items.Count | Should Be 2
            $saved.lists[0].items[0].ticker | Should Be 'SBER'
            $saved.lists[0].items[1].source | Should Be 'file'
        }

        It 'Выбрасывает ошибку при попытке сохранить пустой массив списков' {
            { Save-WatchlistState -DbPath $TestDbPath -ActiveId 'list_custom' -Lists @() } | Should Throw
        }
    }

    Get-Item "$TestDbPath*" -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}
