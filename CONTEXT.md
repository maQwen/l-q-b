# Контекст проекта: Local Quote Board (`maQwen/l-q-b`)

## 1. Стек и ключевые правила

- **Репозиторий:** https://github.com
- **Бэкенд:** PowerShell 5.1 (`server.ps1` на `HttpListener` + `RunspacePool` 1..8 потоков, `$Port = 8080` в 1-й строке) + SQLite (`PowerShellSqliteNative`, режим `WAL`, `-BusyTimeoutMs 5000`).
- **Фронтенд:** Vanilla JS + TradingView `lightweight-charts.js` в `public/` без сборщиков и бандлеров.
- **Разделение ответственности:** бэкенд кэширует нативные интервалы в SQLite, хранит пользовательские данные (Watchlist, настройки) и собирает HTML-фрагменты (`<!-- @include ... -->`); ресемплинг (`M5`, `M15`, `M30`, `H4`), наложения серий и формулы (`ƒx`) вычисляются в браузере.
- **Безопасность секретов:** API-токены будущих провайдеров не отдаются на фронтенд и не коммитятся в Git; хранятся в `data/secrets.json` с шифрованием Windows DPAPI (`ConvertFrom-SecureString`) + фолбэк на переменные окружения.
- **Правило вывода кода:** крупные файлы выводить частями по 60–90 строк.

## 2. Структура проекта

- `server.ps1` — точка входа HTTP-сервера (`$Port = 8080`, `RunspacePool`, graceful shutdown).
- `server/CacheStore.ps1` — таблицы `candles`, `cache_spans`, автоматический TTL, офлайн-чтение (`-AllowStale`), очистка кэша с сохранением импортированных файлов (`source <> 'FILE'`).
- `server/WatchlistStore.ps1` — таблицы `watchlists`, `watchlist_items`, `app_settings`, дефолтные списки, `Get-WatchlistState` и `Save-WatchlistState`.
- `server/Router.ps1` — REST API (`/api/providers`, `/api/candles`, `/api/candles/import`, `/api/quotes`, `/api/cache/clear`, `/api/watchlists`), нормализация `ConvertTo-PlainData` для PS 5.1, раздача статики из `public/` с серверной сборкой директив `<!-- @include ... -->` и защитой от Path Traversal.
- `server/providers/MoexProvider.ps1` — провайдер MOEX ISS (`TQBR`, `SNDX`, нативные `M1`, `M10`, `H1`, `D1`, `$maxPages = 30`, кэш котировок на 3 сек, офлайн-фолбэк).
- `tests/` — Pester-тесты (`CacheStore.Tests.ps1`, `WatchlistStore.Tests.ps1`, `MoexProvider.Tests.ps1`, `Router.Tests.ps1`).
- `docs/` — `BACKEND_ARCHITECTURE.md` и `FRONTEND_ARCHITECTURE.md`.
- `public/` — `index.html`, `partials/` (`watchlist.html`, `modals.html`), `css/styles.css`, `vendor/lightweight-charts.js`, `js/` (`app.js`, `repository.js`, `chart-view.js`, `overlay-manager.js`, `watchlist.js`), `js/providers/` (`base-provider.js`, `backend-provider.js`, `file-provider.js`, `formula-provider.js`).

## 3. Реализованный функционал (Готово и протестировано)

- **Бэкенд и SQLite:**
  - Кэширование свечей и отслеживание спанов в `data/cache.db` (`CacheStore.ps1`), очистка только биржевого кэша без удаления импортированных файлов (`source <> 'FILE'`).
  - Загрузка до 30 страниц (`15 000` свечей) за один запрос из MOEX ISS (`MoexProvider.ps1`), офлайн-фолбэк (`stale = true`).
  - Хранение списков избранного и активного списка в SQLite (`WatchlistStore.ps1`, эндпоинты `GET /api/watchlists` и `PUT /api/watchlists`).
  - Серверная сборка HTML-шаблонов (`Expand-HtmlIncludes` для `<!-- @include partials/... -->` в `Router.ps1`) с защитой от выхода за пределы `public/`.
  - Все 4 набора Pester-тестов (`CacheStore`, `WatchlistStore`, `MoexProvider`, `Router`) проходят успешно.
- **Фронтенд (`public/`):**
  - **UI и разметка:** модульная структура вёрстки (`index.html` + `partials/watchlist.html` + `partials/modals.html`), очищенный `styles.css`, группировка тулбара в «островки» (`.toolbar-group`), быстрые кнопки таймфреймов (`1м`..`1д`, по умолчанию `1д`), табличные цифры (`tabular-nums`) и скрытие крестиков `×` до наведения в Watchlist.
  - **Источники и формулы:** динамическая загрузка источников с сервера (`MarketRepository.initProviders()`), постоянные виртуальные источники `formula` («Расчётная формула (`ƒx`)») и `file` («Локальный файл (`FILE`)»), динамический резолвер префиксов и кандидатов в `FormulaDataProvider`.
  - **Multi-series Overlay (`OverlayManager` + `ChartView`):** наложение до 4 дополнительных инструментов поверх основного графика (`＋ Сравнить`), автоматическое включение процентной шкалы (`PriceScaleMode.Percentage`) при добавлении наложения, ручной переключатель шкалы `₽ / %`, плавающая легенда наложений и синхронное обновление при смене таймфрейма, автоопросе и подгрузке истории.
  - **Watchlist и файлы:** хранение списков в SQLite (`/api/watchlists`), Drag & Drop строк и разделителей (`source = "divider"`), inline-редактирование по двойному клику (`dblclick`), импорт `.csv`/`.txt`/`.json` в SQLite (`POST /api/candles/import`).

## 4. Запланированные задачи (Roadmap)

1. **Сохранение настроек UI в SQLite:** эндпоинты `GET/PUT /api/settings` поверх существующей таблицы `app_settings` (запоминание таймфрейма, типа графика, интервала автоопроса и ширины панели Watchlist).
2. **Бэктестер торговых стратегий (клиентский JS-движок):** прогон индикаторных или JS-стратегий на загруженных барах, маркеры сделок на свечах, кривая капитала и сводка метрик (`Win Rate`, `Profit Factor`, `Max Drawdown`).
3. **Улучшения Watchlist (вторая очередь):** сворачивание секций по клику на разделитель, поиск/фильтр и сортировка (`% ↑/↓`, по тикеру), цветовые флажки (теги) у строк, перемещение позиций между списками.
4. **Безопасное хранение секретов и новые провайдеры данных:** модуль `server/SecretStore.ps1` + `scripts/Set-ProviderSecret.ps1` (шифрование токенов через Windows DPAPI в `data/secrets.json` + Env) и подключение новых источников (криптобиржи, ЦБ РФ и др.) через `$script:Providers` в `server/Router.ps1`.
