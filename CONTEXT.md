# Контекст проекта: Веб-приложение графиков Мосбиржи (PowerShell Backend + SQLite + TradingView Lightweight Charts)

## 1. Стек, архитектура и ключевые правила
- **Среда запуска:** локальный многопоточный HTTP-сервер на PowerShell 5.1 (`server.ps1` на основе `System.Net.HttpListener` + `RunspacePool` 1..8 потоков, порт настраивается в первой строке `$Port = 8080`).
- **Бэкенд-хранилище кэша:** нативный SQLite через модуль `PowerShellSqliteNative` (`SqliteNative.psd1`, `sqlite3.dll`) в режиме `WAL` и `-BusyTimeoutMs 5000`.
- **Провайдер-агностик архитектура:**
  - Ядро бэкенда (`CacheStore.ps1`, `Router.ps1`) не привязано к конкретной бирже или фиксированному списку таймфреймов.
  - Каждый серверный провайдер (`server/providers/*.ps1`) определяет свои площадки (`sources` с полями `id`, `key`, `title`, `badge`) и нативные интервалы (`nativeIntervals`).
  - Фронтенд при запуске (`MarketRepository.initProviders()`) запрашивает `GET /api/providers` и динамически заполняет списки источников (`#sourceSelect`, `#modalSourceSelect`), добавляя постоянные виртуальные источники `formula` («Расчётная формула (`ƒx`)») и `file` («Локальный файл (`FILE`)»).
  - **Разделение ответственности:** бэкенд отвечает за сеть и персистентный кэш нативных интервалов в SQLite; **ресемплинг (`M5`, `M15`, `M30`, `H4`) и все вычислительные операции (формулы `ƒx`, расчёт значений формул для Watchlist)** выполняются на стороне JavaScript.
- **Фронтенд-библиотека графиков:** TradingView `lightweight-charts.js` в каталоге `public/vendor/` (локально с фолбэком на jsDelivr v5.0.0; совместимость с API v5 `addSeries` и v4 `addCandlestickSeries`).
- **Модульность фронтенда:** обычные JS-файлы с классами в `public/js/`, подключённые через `<script src="...">` в `public/index.html` без сборщиков и бандлеров.
- **Критичное правило URL:** начало URL для всех запросов к Мосбирже строго фиксировано в виде `'https://moex.com'` (в обычных одинарных кавычках).
- **Офлайн-устойчивость:** при недоступности источников данных бэкенд возвращает последние сохранённые свечи/котировки из SQLite с флагом `stale = $true`, а фронтенд отображает статус `[офлайн-кэш]`.
- **Правило вывода кода в чате:** крупные файлы всегда выводятся разбитыми на логические части (по 80–120 строк), чтобы исключить обрезание.

---

## 2. Актуальная файловая структура
```text
moex-chart/
├── CONTEXT.md                   # Актуальный контекст проекта
├── .gitignore                   # Исключает */vendor/*, modules/*, data/*, *.dll, *.db*
├── server.ps1                   # [ГОТОВО] Точка входа (\$Port = 8080 в 1-й строке, RunspacePool, graceful shutdown)
├── docs/
│   ├── BACKEND_ARCHITECTURE.md  # Техническая документация серверной части
│   └── FRONTEND_ARCHITECTURE.md # Техническая документация клиентской части
├── modules/
│   └── SqliteNative/            # Модуль работы с SQLite (SqliteNative.psd1, .psm1, sqlite3.dll)
├── server/
│   ├── CacheStore.ps1           # [ГОТОВО] Универсальный слой кэширования в SQLite (candles + cache_spans + TTL)
│   ├── Router.ps1               # [ГОТОВО] Маршрутизация /api/*, импорт файлов в SQLite, статика из public/
│   └── providers/
│       └── MoexProvider.ps1     # [ГОТОВО] Провайдер MOEX ISS (свечи + котировки marketdata + офлайн-фолбэк)
├── tests/
│   ├── CacheStore.Tests.ps1     # [ГОТОВО] Pester-тесты для CacheStore.ps1
│   ├── MoexProvider.Tests.ps1   # [ГОТОВО] Pester-тесты для MoexProvider.ps1
│   └── Router.Tests.ps1         # [ГОТОВО] Pester-тесты для Router.ps1
├── data/
│   └── cache.db                 # Runtime-файл базы SQLite (создаётся автоматически при старте)
└── public/                      # [ГОТОВО] Корень статики веб-сервера
    ├── index.html               # Двухколоночный UI (график + Watchlist), динамические селекты источников
    ├── vendor/
    │   └── lightweight-charts.js
    ├── css/
    │   └── styles.css           # Резиновая вёрстка на 100% высоты окна (height: 100%; overflow: hidden)
    └── js/
        ├── repository.js        # Фасад: initProviders(), BackendDataProvider, ресемплинг, импорт файлов
        ├── watchlist.js         # Списки избранного (localStorage v2, динамические бейджи и группировка)
        ├── chart-view.js        # Отрисовка свечей/линии/объёмов, локальное время UTC+4 (Ижевск)
        ├── app.js               # Координатор UI, индикация источника (биржа/формула/файл), автообновление
        └── providers/
            ├── base-provider.js     # Базовый класс и автоматический подбор базового интервала
            ├── backend-provider.js  # Адаптер к локальному REST API (/api/candles, /api/quotes)
            ├── file-provider.js     # Клиентский парсер локальных файлов (.csv, .txt, .json)
            └── formula-provider.js  # Вычислитель формул на клиенте (напр. MOEX:LKOH/IDX:IMOEX)
```

## 3. Реализованный функционал (Готово и протестировано)

### ✅ Бэкенд (PowerShell 5.1 + SQLite):
1. **`server/CacheStore.ps1`:**
   - Таблицы `candles` (уникальный индекс `(source, ticker, interval, ts)`) и `cache_spans` (отслеживание отрезков `[from_ts, till_ts]` и `updated_at`).
   - Автоматический расчёт TTL (`Get-IntervalTtlSeconds`) для любого строкового интервала (`M1`..`M9` — 14 дн., `M10`..`M59` — 90 дн., `H*` — 365 дн., `D*`/`W*`/`MN*` — бессрочно).
   - Пакетная запись `Add-SqliteData -OrReplace` со склейкой смежных спанов в транзакции, чтение с `-AllowStale`, расчёт офлайн-котировки строго внутри одного самого свежего таймфрейма, полная очистка с `VACUUM`.
2. **`server/providers/MoexProvider.ps1`:**
   - Метаданные `Get-MoexProviderInfo` со структурированными площадками (`TQBR`, `SNDX`) и нативными интервалами (`M1`, `M10`, `H1`, `D1`).
   - Загрузка свечей (`history`, `tail` с `&iss.reverse=true`, `older`; парсинг `+03:00`), пакетные котировки `marketdata` с потокобезопасным кэшем в памяти (TTL 3 сек), безопасная обработка 1-строчных ответов (`ConvertTo-MoexRowList`) и офлайн-фолбэк на SQLite.
3. **`server/Router.ps1` и `server.ps1`:**
   - Эндпоинты: `GET /api/providers`, `GET /api/candles`, `POST /api/candles/import` (сохранение CSV/JSON файлов в SQLite под источником `FILE`), `GET /api/quotes`, `POST /api/cache/clear`.
   - Безопасная раздача статики из `public/` с защитой от Path Traversal (`403`).
   - Многопоточность через `BeginGetContext` + `RunspacePool` (1..8 потоков), гарантированное закрытие `OutputStream` при ошибках и мгновенная остановка по `Ctrl+C`.
4. **`tests/*.Tests.ps1`:** Полное покрытие бэкенда модульными Pester-тестами (`CacheStore`, `MoexProvider`, `Router`).

### ✅ Фронтенд (`public/`):
- Полностью убрана зависимость от браузерного `IndexedDB` (`js/cache.js`).
- `BackendDataProvider` + `MarketRepository` динамически инициализируют провайдеры с сервера, маппят интервалы (`'1'` <-> `'M1'` и т.д.), выполняют клиентский ресемплинг (`M5`, `M15`, `M30`, `H4`), ленивую подгрузку влево и импорт файлов в SQLite.
- Селект `#sourceSelect` в верхней панели всегда содержит все серверные источники плюс `Расчётная формула (ƒx)` и `Локальный файл (FILE)` и автоматически переключается при открытии формулы или файла.
- `WatchlistManager` группирует котировки и рендерит бейджи динамически по метаданным из `MarketRepository`.

---

## 4. Точечные улучшения на будущее (по мере развития)
- Вынести работу с таблицами списков избранного в отдельный модуль `server/WatchlistStore.ps1`, чтобы не перегружать `server/Router.ps1`.
- Проверить разрешение префиксов в `FormulaDataProvider` (`public/js/providers/formula-provider.js`) через динамический реестр `MarketRepository.availableSources` перед добавлением новых бирж/провайдеров.
- Объединить маппинг интервалов (`'1' <-> 'M1'`) и шаги в секундах (`stepMap`) в едином конфиге `BaseDataProvider`.

---

## 5. Запланированные задачи на следующие сессии
1. **Перенос Watchlist на бэкенд (SQLite):**
   - Добавить таблицы `watchlists` и `watchlist_items` (`server/WatchlistStore.ps1`), REST API `/api/watchlists` (CRUD + импорт/экспорт) в `Router.ps1` и перевести `WatchlistManager` с `localStorage` на серверное хранение (с миграцией существующих списков).
2. **Наложение нескольких тикеров на один график (Multi-series Overlay):**
   - Возможность наложить 2–4 инструмента на текущий график с переключателем режима шкалы: **Абсолютный** (руб./п.) и **Нормализованный** (`PriceScaleMode.Percentage` — в `%` от левого края видимой области).
3. **Подключение новых серверных провайдеров данных** (криптобиржи, ЦБ РФ и др.) через расширение `$script:Providers` в `server/Router.ps1`.
