# Архитектура фронтенда (Vanilla JS + TradingView Lightweight Charts)

## 1. Архитектурные принципы

1. **Без сборщиков и бандлеров:** приложение построено на классических ES6-классах в глобальной области видимости, подключаемых через теги `<script src="...">` в `public/index.html`.
2. **Thin Client + Client-Side Math:**
   - Фронтенд не хранит исторические котировки в `IndexedDB` и не обращается напрямую к внешним биржам — все запросы идут к локальному PowerShell REST API (`/api/*`).
   - Вся аналитическая обработка выполняется в браузере: ресемплинг производных таймфреймов (`M5`, `M15`, `M30`, `H4`), синхронизация рядов по пересечению `time` и вычисление расчётных формул (`ƒx`).
3. **Провайдер-агностик UI:** выпадающие списки источников (`#sourceSelect`, `#modalSourceSelect`) и бейджи в Watchlist не захардкожены в HTML, а заполняются динамически при старте из `GET /api/providers`.
4. **Резиновая вёрстка (`100vh`):** интерфейс занимает 100% высоты окна браузера без внешних полос прокрутки (`height: 100%; overflow: hidden; flex-direction: column`), график автоматически подстраивается под размер контейнера через `ResizeObserver`.

---

## 2. Структура файлов (`public/`)

```text
public/
├── index.html                   # Разметка тулбара, рабочей области (.workspace) и модальных окон
├── vendor/
│   └── lightweight-charts.js    # Библиотека TradingView (локально с фолбэком на jsDelivr v5.0.0)
├── css/
│   └── styles.css               # Стили тёмной темы, резинового layout и модальных окон
└── js/
    ├── providers/
    │   ├── base-provider.js     # BaseDataProvider: интерфейс и подбор базового таймфрейма
    │   ├── backend-provider.js  # BackendDataProvider: адаптер к /api/candles и /api/quotes
    │   ├── file-provider.js     # FileDataProvider: парсер локальных .csv, .txt, .json
    │   └── formula-provider.js  # FormulaDataProvider: парсер и вычислитель выражений (ƒx)
    ├── repository.js            # MarketRepository: единый фасад данных, ресемплинг, импорт файлов
    ├── watchlist.js             # WatchlistManager: списки избранного, котировки
    ├── chart-view.js            # ChartView: обёртка над Lightweight Charts, легенда, локальное время
    └── app.js                   # ChartApp: главный контроллер UI, автообновление, модалки
```

### Порядок подключения скриптов в `public/index.html`

Поскольку сборщик не используется, скрипты подключаются строго от базовых классов к координатору:

1. `vendor/lightweight-charts.js`
2. `js/providers/base-provider.js`
3. `js/providers/backend-provider.js`
4. `js/providers/file-provider.js`
5. `js/providers/formula-provider.js`
6. `js/repository.js`
7. `js/watchlist.js`
8. `js/chart-view.js`
9. `js/app.js`

## 3. Описание ключевых модулей

### `BaseDataProvider` и `BackendDataProvider` (`js/providers/`)

- **`BaseDataProvider`:** определяет метод `getIntervalConfig(targetInterval)`, который проверяет наличие целевого интервала в списке `nativeIntervals` провайдера. Если интервал не поддерживается нативно (например, `M5` для MOEX), автоматически выбирается ближайший меньший делимый нативный интервал (`M1`) и выставляется флаг `isAggregated = true`.
- **`BackendDataProvider`:**
  - Маппит внутренние числовые коды таймфреймов UI (`'1'`, `'5'`, `'10'`, `'15'`, `'30'`, `'60'`, `'240'`, `'24'`) в строковые коды REST API (`'M1'`, `'M5'`, `'M10'`, `'M15'`, `'M30'`, `'H1'`, `'H4'`, `'D1'`) и обратно.
  - Передаёт флаг `lastStale` наверх при работе в офлайн-режиме (когда сервер отдал данные из SQLite при недоступности биржи).

### `MarketRepository` (`js/repository.js`)

Единый фасад доступа к рыночным данным для `ChartApp`, `WatchlistManager` и `FormulaDataProvider`:

- **`initProviders()`:** при старте запрашивает `GET /api/providers`, регистрирует экземпляры `BackendDataProvider` для каждой площадки (`moex_shares`, `moex_index` и др.) и формирует `availableSources` для UI.
- **`resampleCandles()`:** выполняет клиентскую агрегацию (склейку) базовых свечей в производные таймфреймы (`M5`, `M15` из `M1`; `M30` из `M10`; `H4` из `H1`).
- **`loadSeries()` / `fetchRecentTail()` / `loadOlderHistory()`:** управляют первичной загрузкой истории, дозагрузкой последних 50 свечей при автообновлении и ленивой подгрузкой ранней истории влево.
- **`importFileCandles()` / `clearCache()`:** отправляют распарсенные из файла свечи в SQLite (`POST /api/candles/import`) и очищают серверный кэш (`POST /api/cache/clear`).

### `FormulaDataProvider` (`js/providers/formula-provider.js`)

- Вычисляет пользовательские арифметические выражения (`TATNP/TATN`, `(SBER - 1.05 * SBERP)`, `MOEX:LKOH/IDX:IMOEX`).
- Делегирует загрузку базовых компонентов в `MarketRepository.fetchSingleTickerSeries()`, выравнивает ряды по пересечению временных меток `time` через `Map` и рассчитывает `O, H, L, C` (`volume = 0`).

### `ChartView` (`js/chart-view.js`)

- Инкапсулирует работу с `LightweightCharts` (совместимость с API v5 `addSeries` и v4 `addCandlestickSeries`).
- Поддерживает **Multi-series Overlay** (`setOverlayData`, `updateOverlayBar`, `removeOverlay`): отображает до 4 дополнительных линейных серий поверх основного графика, управляет режимом правой шкалы цен (`Normal` `₽` / `Percentage` `%`) и рендерит интерактивную панель-легенду наложенных инструментов.
- Отображает свечи (`candleSeries`), линию (`lineSeries`), гистограмму объёмов (`volumeSeries`) и плавающую легенду с пользовательским именем инструмента, таймфреймом и изменением в `%`.
- Форматирует метки оси времени и перекрестия в **локальном часовом поясе браузера (Ижевск, UTC+4)**.
- Обеспечивает точечное обновление последнего бара (`updateBar`) без сброса масштаба и отслеживает скролл к левому краю (`logicalRange.from < 25`) для вызова `onNeedMoreHistory()`.

### `WatchlistManager` (`js/watchlist.js`) и `ChartApp` (`js/app.js`)

- **`WatchlistManager`:** загружает и сохраняет списки избранного в SQLite через `/api/watchlists`, поддерживает экспорт/импорт JSON, группирует инструменты по провайдерам и вычисляет значения формул.
- **`ChartApp`:** координирует UI, переводит графики формул в линейный режим, защищает автообновление от наложения запросов (`isAutoRefreshing`) и замедляет фоновый опрос до **300 секунд** при переключении вкладки (`visibilitychange`).

### `OverlayManager` (`js/overlay-manager.js`):\*\*

- Управляет наложением до 4 дополнительных серий поверх основного графика (`#overlayModal`), переключателем шкалы цен (`₽ / %`), синхронной перезагрузкой при смене таймфрейма (`reloadAll`), обновлением хвостов при автоопросе (`refreshTails`) и подгрузкой ранней истории (`loadOlderHistory`).
