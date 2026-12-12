# Контекст проекта: Local Quote Board (`maQwen/l-q-b`)

## 1. Стек и ключевые правила
- **Репозиторий:** https://github.com
- **Бэкенд:** PowerShell 5.1 (`server.ps1` на `HttpListener` + `RunspacePool` 1..8 потоков, `$Port = 8080` в 1-й строке) + SQLite (`PowerShellSqliteNative`, режим `WAL`, `-BusyTimeoutMs 5000`).
- **Фронтенд:** Vanilla JS + TradingView `lightweight-charts.js` в `public/` без сборщиков и бандлеров.
- **Разделение ответственности:** бэкенд кэширует нативные интервалы в SQLite и хранит Watchlist; ресемплинг (`M5`, `M15`, `M30`, `H4`) и формулы (`ƒx`) вычисляются в браузере.
- **Правило вывода кода:** крупные файлы выводить частями по 60–90 строк.

## 2. Структура проекта
- `server.ps1` — точка входа HTTP-сервера (`$Port = 8080`, `RunspacePool`, graceful shutdown).
- `server/CacheStore.ps1` — таблицы `candles`, `cache_spans`, автоматический TTL, офлайн-чтение (`-AllowStale`), очистка кэша с сохранением файлов (`source <> 'FILE'`).
- `server/WatchlistStore.ps1` — таблицы `watchlists`, `watchlist_items`, `app_settings`, дефолтные списки, `Get-WatchlistState` и `Save-WatchlistState`.
- `server/Router.ps1` — REST API (`/api/providers`, `/api/candles`, `/api/candles/import`, `/api/quotes`, `/api/cache/clear`, `/api/watchlists`), нормализация `ConvertTo-PlainData` для PS 5.1, раздача статики из `public/` с защитой от Path Traversal.
- `server/providers/MoexProvider.ps1` — провайдер MOEX ISS (`TQBR`, `SNDX`, нативные `M1`, `M10`, `H1`, `D1`, `$maxPages = 30`, кэш котировок на 3 сек, офлайн-фолбэк).
- `tests/` — Pester-тесты (`CacheStore.Tests.ps1`, `WatchlistStore.Tests.ps1`, `MoexProvider.Tests.ps1`, `Router.Tests.ps1`).
- `docs/` — `BACKEND_ARCHITECTURE.md` и `FRONTEND_ARCHITECTURE.md`.
- `public/` — `index.html`, `css/styles.css`, `vendor/lightweight-charts.js`, `js/app.js`, `js/repository.js`, `js/watchlist.js`, `js/chart-view.js`, `js/providers/` (`base-provider.js`, `backend-provider.js`, `file-provider.js`, `formula-provider.js`).

## 3. Реализованный функционал (Готово и протестировано)
- **Бэкенд и SQLite:**
  - Кэширование свечей и отслеживание спанов в `data/cache.db` (`CacheStore.ps1`), очистка только биржевого кэша без удаления импортированных файлов (`source <> 'FILE'`).
  - Загрузка до 30 страниц (`15 000` свечей) за один запрос из MOEX ISS (`MoexProvider.ps1`), офлайн-фолбэк (`stale = true`).
  - Хранение списков избранного и активного списка в SQLite (`WatchlistStore.ps1`, эндпоинты `GET /api/watchlists` и `PUT /api/watchlists`).
  - Все 4 набора Pester-тестов (`CacheStore`, `WatchlistStore`, `MoexProvider`, `Router`) проходят успешно.
- **Фронтенд (`public/`):**
  - Динамическая загрузка источников с сервера (`MarketRepository.initProviders()`), постоянные виртуальные источники `formula` («Расчётная формула (`ƒx`)») и `file` («Локальный файл (`FILE`)») в `#sourceSelect` и `#modalSourceSelect`.
  - Импорт локальных файлов (`.csv`, `.txt`, `.json`) в SQLite (`POST /api/candles/import`), клиентский ресемплинг (`M5`, `M15`, `M30`, `H4`) и формулы (`ƒx`).
  - `WatchlistManager` полностью переведён с `localStorage` на `/api/watchlists` (SQLite) с подсветкой активной позиции и динамическими бейджами.

## 4. Запланированные задачи (Roadmap)
1. **Multi-series Overlay:** наложение 2–4 инструментов на один график с переключателем режима шкалы (Абсолютный `₽/п.` и Нормализованный `PriceScaleMode.Percentage` в `%`).
2. **Ревизия `FormulaDataProvider`:** проверка разрешения префиксов через динамический реестр `MarketRepository.availableSources` перед добавлением новых провайдеров.
3. **Подключение новых серверных провайдеров данных** (криптобиржи, ЦБ РФ и др.) через `$script:Providers` в `server/Router.ps1`.
