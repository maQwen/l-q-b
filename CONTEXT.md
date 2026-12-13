# Контекст проекта: Local Quote Board (`maQwen/l-q-b`)

## 1. Стек и ключевые правила

- **Репозиторий:** https://github.com
- **Бэкенд:** PowerShell 5.1 (`server.ps1` на `HttpListener` + `RunspacePool` 1..8 потоков, `$Port = 8080` в 1-й строке) + SQLite (`PowerShellSqliteNative`, режим `WAL`, `-BusyTimeoutMs 5000`).
- **Фронтенд:** Vanilla JS + TradingView `lightweight-charts.js` в `public/` без сборщиков и бандлеров.
- **Разделение ответственности:** бэкенд кэширует нативные интервалы в SQLite и хранит пользовательские данные (Watchlist, настройки); ресемплинг (`M5`, `M15`, `M30`, `H4`) и формулы (`ƒx`) вычисляются в браузере.
- **Правило URL MOEX:** начало URL строго фиксировано в виде `'https://moex.com'` (в одинарных кавычках).
- **Безопасность секретов:** API-токены будущих провайдеров не отдаются на фронтенд и не коммитятся в Git; хранятся в `data/secrets.json` с шифрованием Windows DPAPI (`ConvertFrom-SecureString`) + фолбэк на переменные окружения.
- **Правило вывода кода:** крупные файлы выводить частями по 60–90 строк.

## 2. Структура проекта

- `server.ps1` — точка входа HTTP-сервера (`$Port = 8080`, `RunspacePool`, graceful shutdown).
- `server/CacheStore.ps1` — таблицы `candles`, `cache_spans`, автоматический TTL, офлайн-чтение (`-AllowStale`), очистка кэша с сохранением импортированных файлов (`source <> 'FILE'`).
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
  - Динамическая загрузка источников с сервера (`MarketRepository.initProviders()`), постоянные виртуальные источники `formula` («Расчётная формула (`ƒx`)») и `file` («Локальный файл (`FILE`)») в `#sourceSelect` и `#modalSourceSelect`, единое состояние источника в `this.ui.source.value`.
  - Ревизия `FormulaDataProvider`: динамический резолвер префиксов и кандидатов по реестру `MarketRepository.availableSources`, статический хелпер `FormulaDataProvider.isFormula()`.
  - Импорт локальных файлов (`.csv`, `.txt`, `.json`) в SQLite (`POST /api/candles/import`), клиентский ресемплинг (`M5`, `M15`, `M30`, `H4`).
  - `WatchlistManager`: хранение в SQLite (`/api/watchlists`), подсветка активной строки, перетаскивание строк и разделителей мышкой (Drag & Drop), добавление разделителей групп (`source = "divider"`), inline-редактирование названий разделителей и тикеров по двойному клику (`dblclick`).

## 4. Запланированные задачи (Roadmap)

1. **Визуальная полировка UI (следующий шаг):** группировка тулбара в «островки» (`.toolbar-group`), быстрые кнопки-табы таймфреймов (`1м`..`1д`), табличные цифры (`tabular-nums`) и скрытие кнопок удаления `×` до наведения в Watchlist (а также вывод OHLCV под курсором и водяной знак на графике).
2. **Multi-series Overlay:** наложение 2–4 инструментов на один график с переключателем режима шкалы (Абсолютный `₽/п.` и Нормализованный `PriceScaleMode.Percentage` в `%`).
3. **Сохранение настроек UI в SQLite:** эндпоинты `GET/PUT /api/settings` поверх существующей таблицы `app_settings` (без отдельного JSON-файла).
4. **Бэктестер торговых стратегий (клиентский JS-движок):** прогон стратегий на загруженных барах, маркеры сделок на графике, кривая капитала и сводка метрик (`Win Rate`, `Profit Factor`, `Max Drawdown`).
5. **Улучшения Watchlist (вторая очередь):** сворачивание секций по клику на разделитель, поиск/фильтр и сортировка (`% ↑/↓`, по тикеру), цветовые флажки (теги) у строк, перемещение позиций между списками.
6. **Безопасное хранение секретов и новые провайдеры данных:** модуль `server/SecretStore.ps1` + `scripts/Set-ProviderSecret.ps1` (шифрование токенов через Windows DPAPI в `data/secrets.json` + Env) и подключение новых источников (криптобиржи, ЦБ РФ и др.) через `$script:Providers` в `server/Router.ps1`.
