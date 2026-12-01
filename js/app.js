class ChartApp {
  constructor() {
    this.cache = new CandleCache();
    this.chartView = new ChartView("chart");
    this.abortController = null;
    this.refreshTimer = null;
    this.isAutoUpdating = false;

    this.isLoadingMore = false;
    this.noMoreHistory = false; // Флаг, если дошли до самого начала торгов по бумаге
    this.currentCandles = []; // Текущий массив свечей на экране

    this.chartView.onNeedMoreHistory = () => this.loadMoreHistory();

    this.providers = {
      moex_shares: new MoexDataProvider("TQBR", "shares", "stock"),
      moex_index: new MoexDataProvider("SNDX", "index", "stock"),
      file: new FileDataProvider(),
    };
    this.providers.formula = new FormulaDataProvider(
      this.providers,
      this.cache,
    );

    this.watchlistKey = "moex_chart_watchlist_v1";
    this.watchlist = this._loadWatchlist();
    this.quotesMap = {}; // Кэш текущих цен для правой панели: { 'moex_shares:SBER': { price, changePercent } }

    this.ui = {
      source: document.getElementById("sourceSelect"),
      ticker: document.getElementById("tickerInput"),
      interval: document.getElementById("intervalSelect"),
      chartType: document.getElementById("chartTypeSelect"),
      loadBtn: document.getElementById("loadBtn"),
      stopBtn: document.getElementById("stopBtn"),
      clearCacheBtn: document.getElementById("clearCacheBtn"),
      autoRefreshCheck: document.getElementById("autoRefreshCheck"),
      refreshSecInput: document.getElementById("refreshSecInput"),
      fileInput: document.getElementById("fileInput"),
      status: document.getElementById("statusText"),
      addWatchBtn: document.getElementById("addWatchBtn"),
      watchlistBar: document.getElementById("watchlistBar"),
      addWatchBtn: document.getElementById("addWatchBtn"),
      refreshWatchBtn: document.getElementById("refreshWatchBtn"),
      watchlistBody: document.getElementById("watchlistBody"),
      // Элементы модального окна Watchlist
      watchModal: document.getElementById("watchModal"),
      modalSource: document.getElementById("modalSourceSelect"),
      modalTicker: document.getElementById("modalTickerInput"),
      modalName: document.getElementById("modalNameInput"),
      closeModalBtn: document.getElementById("closeModalBtn"),
      cancelModalBtn: document.getElementById("cancelModalBtn"),
      saveModalBtn: document.getElementById("saveModalBtn"),
    };

    this._bindEvents();
    this._renderWatchlist();
    this.refreshWatchlistQuotes();
  }

  _bindEvents() {
    this.ui.loadBtn.addEventListener("click", () => {
      this.loadMarketData();
      this._restartAutoRefreshIfEnabled();
    });

    this.ui.stopBtn.addEventListener("click", () => {
      if (this.abortController) this.abortController.abort();
    });

    this.ui.clearCacheBtn.addEventListener("click", async () => {
      await this.cache.clearAll();
      this.setStatus("Кэш котировок полностью очищен.");
    });

    this.ui.chartType.addEventListener("change", (e) => {
      this.chartView.setChartType(e.target.value);
    });

    this.ui.fileInput.addEventListener("change", (e) => {
      this.ui.autoRefreshCheck.checked = false;
      this.stopAutoRefresh();
      this.loadFromFile(e.target.files);
    });

    // Управление таймером автообновления
    this.ui.autoRefreshCheck.addEventListener("change", () => {
      if (this.ui.autoRefreshCheck.checked) {
        this.startAutoRefresh(true);
      } else {
        this.stopAutoRefresh();
        this.setStatus("Автообновление остановлено.");
      }
    });

    this.ui.refreshSecInput.addEventListener("change", () => {
      this._restartAutoRefreshIfEnabled();
    });

    this.ui.refreshWatchBtn.addEventListener("click", () =>
      this.refreshWatchlistQuotes(),
    );
    this.ui.ticker.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.loadMarketData();
        this._restartAutoRefreshIfEnabled();
      }
    });

    // Реакция на сворачивание/переключение вкладки браузера
    document.addEventListener("visibilitychange", () => {
      if (!this.ui.autoRefreshCheck.checked) return;

      if (document.hidden) {
        // Вкладка ушла в фон — переводим на редкий опрос (5 минут) без лишнего немедленного запроса
        this.startAutoRefresh(false);
      } else {
        // Вкладка снова активна — сразу обновляем котировки и возвращаем штатный интервал
        this.startAutoRefresh(true);
      }
    });

    // Открытие модального окна по кнопке ★
    this.ui.addWatchBtn.addEventListener("click", () => this.openWatchModal());

    // Закрытие модального окна
    this.ui.closeModalBtn.addEventListener("click", () =>
      this.closeWatchModal(),
    );
    this.ui.cancelModalBtn.addEventListener("click", () =>
      this.closeWatchModal(),
    );
    this.ui.watchModal.addEventListener("click", (e) => {
      if (e.target === this.ui.watchModal) this.closeWatchModal();
    });

    // Автоопределение формулы при вводе в модальном окне
    this.ui.modalTicker.addEventListener("input", (e) => {
      if (this._isFormula(e.target.value)) {
        this.ui.modalSource.value = "formula";
      }
    });

    // Сохранение по кнопке или нажатию Enter в полях модального окна
    this.ui.saveModalBtn.addEventListener("click", () =>
      this.saveFromWatchModal(),
    );
    [this.ui.modalTicker, this.ui.modalName].forEach((inp) => {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.saveFromWatchModal();
        if (e.key === "Escape") this.closeWatchModal();
      });
    });
  }

  setStatus(text) {
    this.ui.status.textContent = text;
  }

  // === УПРАВЛЕНИЕ АВТООБНОВЛЕНИЕМ ===

  startAutoRefresh(immediate = true) {
    this.stopAutoRefresh();

    let userSeconds = parseInt(this.ui.refreshSecInput.value, 10);
    if (isNaN(userSeconds) || userSeconds < 5) {
      userSeconds = 5;
      this.ui.refreshSecInput.value = 5;
    }

    // Если вкладка скрыта — ставим 300 секунд (5 минут), иначе используем интервал пользователя
    const activeSeconds = document.hidden ? 300 : userSeconds;

    if (immediate) {
      this.tickAutoRefresh();
    }

    this.refreshTimer = setInterval(
      () => this.tickAutoRefresh(),
      activeSeconds * 1000,
    );
  }

  stopAutoRefresh() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  _restartAutoRefreshIfEnabled() {
    if (this.ui.autoRefreshCheck.checked) {
      this.startAutoRefresh(false);
    }
  }

  setStatus(text) {
    this.ui.status.textContent = text;
  }

  // === УПРАВЛЕНИЕ АВТООБНОВЛЕНИЕМ ===

  startAutoRefresh() {
    this.stopAutoRefresh();

    let seconds = parseInt(this.ui.refreshSecInput.value, 10);
    if (isNaN(seconds) || seconds < 5) {
      seconds = 5;
      this.ui.refreshSecInput.value = 5;
    }

    // Сразу делаем первый тик обновления, затем запускаем интервал
    this.tickAutoRefresh();
    this.refreshTimer = setInterval(
      () => this.tickAutoRefresh(),
      seconds * 1000,
    );
  }

  stopAutoRefresh() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  _restartAutoRefreshIfEnabled() {
    if (this.ui.autoRefreshCheck.checked) {
      this.startAutoRefresh();
    }
  }

  async tickAutoRefresh() {
    if (this.isAutoUpdating || this.abortController) return;

    const ticker = this.ui.ticker.value.trim().toUpperCase();
    let providerKey = this.ui.source.value;
    if (this._isFormula(ticker)) {
      providerKey = "formula";
      this.ui.source.value = "formula";
    }
    const provider = this.providers[providerKey];
    const interval = this.ui.interval.value;

    if (!ticker || !provider) return;

    this.isAutoUpdating = true;
    const cacheKey = `${providerKey}_${ticker}_${interval}`;

    try {
      const todayStr = new Date().toISOString().slice(0, 10);
      // Читаем из IndexedDB ТОЛЬКО текущий шард (сегодняшний день для M1 или текущий месяц для M10/H1)
      const cachedData = await this.cache.get(cacheKey, interval, todayStr);
      const fromDate =
        cachedData.length > 0
          ? this._extractDateStr(cachedData[cachedData.length - 1].time)
          : todayStr;

      const freshCandles = await provider.fetchCandles({
        ticker,
        fromDate,
        interval,
        reverse: true,
        limitTotal: 50,
      });

      if (freshCandles.length > 0) {
        const mergedData = this.cache.merge(cachedData, freshCandles);
        // Перезаписываем в IndexedDB только затронутый текущий шард
        await this.cache.set(cacheKey, interval, mergedData);

        const chartLastBar = this.chartView.lastBar;

        this.currentCandles = this.cache.merge(this.currentCandles, mergedData);

        // Если на графике ещё пусто или загружен другой тикер/таймфрейм — перерисовываем целиком
        if (
          cachedData.length === 0 ||
          !chartLastBar ||
          this.activeCacheKey !== cacheKey
        ) {
          this.chartView.setData(mergedData);
          this.activeCacheKey = cacheKey;
        } else {
          // Берём ТОЛЬКО свечи, время которых >= времени последней свечи на графике
          const barsToUpdate = mergedData.filter(
            (bar) => bar.time >= chartLastBar.time,
          );
          for (const bar of barsToUpdate) {
            this.chartView.updateBar(bar);
          }
        }
      }

      await this.refreshWatchlistQuotes();

      const nowTime = new Date().toLocaleTimeString("ru-RU");
      const totalCount = Math.max(cachedData.length, freshCandles.length);
      this.setStatus(
        `Автообновление (${ticker}): актуально на ${nowTime} (всего свечей: ${totalCount})`,
      );
    } catch (err) {
      this.setStatus(`Ошибка автообновления: ${err.message}`);
    } finally {
      this.isAutoUpdating = false;
    }
  }

  // === ОСНОВНАЯ ЗАГРУЗКА ===

  async loadMarketData() {
    const ticker = this.ui.ticker.value.trim().toUpperCase();
    let providerKey = this.ui.source.value;
    if (this._isFormula(ticker)) {
      providerKey = "formula";
      this.ui.source.value = "formula";
    }
    const provider = this.providers[providerKey];
    const interval = this.ui.interval.value;
    const iv = String(interval);
    const daysBack = iv === "1" ? 3 : iv === "10" ? 14 : iv === "60" ? 60 : 365;

    if (!ticker) return this.setStatus("Введите тикер инструмента.");

    const cacheKey = `${providerKey}_${ticker}_${interval}`;
    const requestedFromDate = new Date(Date.now() - daysBack * 86400000)
      .toISOString()
      .slice(0, 10);

    this.abortController = new AbortController();
    this.ui.loadBtn.disabled = true;
    this.ui.stopBtn.style.display = "inline-block";

    try {
      //const cachedData = await this.cache.get(cacheKey);
      const cachedData = await this.cache.get(
        cacheKey,
        interval,
        requestedFromDate,
      );
      let fetchFromDate = requestedFromDate;

      if (cachedData.length > 0) {
        this.chartView.setData(cachedData);
        const firstDate = this._extractDateStr(cachedData[0].time);
        const lastDate = this._extractDateStr(
          cachedData[cachedData.length - 1].time,
        );

        if (firstDate <= requestedFromDate) {
          fetchFromDate = lastDate;
          this.setStatus(
            `Из кэша: ${cachedData.length} свечей. Догрузка с ${fetchFromDate}...`,
          );
        } else {
          this.setStatus(`Догрузка ранней истории с ${requestedFromDate}...`);
        }
      } else {
        this.setStatus(
          `Загрузка ${ticker} (${provider.name}) с ${fetchFromDate}...`,
        );
      }

      const newCandles = await provider.fetchCandles(
        { ticker, fromDate: fetchFromDate, interval },
        (count) =>
          this.setStatus(`Загрузка ${ticker}: получено ${count} свечей...`),
        this.abortController.signal,
      );

      const finalData = this.cache.merge(cachedData, newCandles);
      if (finalData.length === 0) {
        return this.setStatus(`Нет данных по тикеру ${ticker}.`);
      }

      this.currentCandles = finalData;
      this.noMoreHistory = false;
      this.chartView.setData(finalData);
      this.activeCacheKey = cacheKey;
      this._renderWatchlist();

      //await this.cache.set(cacheKey, finalData);
      await this.cache.set(cacheKey, interval, finalData);
      this.chartView.setData(finalData);
      this.activeCacheKey = cacheKey;
      this._renderWatchlist();
      this.setStatus(
        `Готово: ${ticker} — всего ${finalData.length} свечей (в кэше было: ${cachedData.length}).`,
      );
    } catch (err) {
      this.setStatus(
        err.name === "AbortError"
          ? "Загрузка остановлена."
          : `Ошибка: ${err.message}`,
      );
    } finally {
      this.ui.loadBtn.disabled = false;
      this.ui.stopBtn.style.display = "none";
      this.abortController = null;
    }
  }

  async loadFromFile(file) {
    if (!file) return;
    try {
      const candles = await this.providers.file.fetchCandles({ file });
      this.chartView.setData(candles);
      this.setStatus(`Файл ${file.name}: загружено ${candles.length} свечей.`);
    } catch (err) {
      this.setStatus(`Ошибка чтения файла: ${err.message}`);
    }
  }

  _extractDateStr(timeVal) {
    return typeof timeVal === "string"
      ? timeVal
      : new Date(timeVal * 1000).toISOString().slice(0, 10);
  }

  async loadMoreHistory() {
    // Не запускаем, если уже грузим, достигнут конец истории или открыт локальный файл
    if (
      this.isLoadingMore ||
      this.noMoreHistory ||
      this.abortController ||
      this.currentCandles.length === 0
    ) {
      return;
    }

    const ticker = this.ui.ticker.value.trim().toUpperCase();
    let providerKey = this.ui.source.value;
    if (this._isFormula(ticker)) {
      providerKey = "formula";
      this.ui.source.value = "formula";
    }
    const provider = this.providers[providerKey];
    const interval = this.ui.interval.value;

    if (!ticker || !provider) return;

    this.isLoadingMore = true;
    const cacheKey = `${providerKey}_${ticker}_${interval}`;

    // Определяем дату самой ранней свечи, которая сейчас есть на графике
    const earliestBar = this.currentCandles[0];
    const earliestDateStr = this._extractDateStr(earliestBar.time);
    const earliestMs = Date.parse(earliestDateStr + "T00:00:00Z");

    // Выбираем шаг сдвига влево в зависимости от таймфрейма
    const iv = String(interval);
    const stepDays = iv === "1" ? 5 : iv === "10" ? 14 : iv === "60" ? 60 : 365;
    const newFromDate = new Date(earliestMs - stepDays * 86400000)
      .toISOString()
      .slice(0, 10);

    this.setStatus(
      `Подгрузка ранней истории (${ticker}) с ${newFromDate} по ${earliestDateStr}...`,
    );

    try {
      // 1. Сначала проверяем, нет ли этого отрезка уже в шардах IndexedDB
      const cachedChunk = await this.cache.get(cacheKey, interval, newFromDate);
      let combined = this.cache.merge(cachedChunk, this.currentCandles);

      // Если в кэше новых старых свечей не нашлось — запрашиваем у MOEX с параметром tillDate
      if (combined.length === this.currentCandles.length) {
        const fetchedChunk = await provider.fetchCandles({
          ticker,
          fromDate: newFromDate,
          tillDate: earliestDateStr,
          interval,
        });

        if (fetchedChunk.length > 0) {
          await this.cache.set(cacheKey, interval, fetchedChunk);
          combined = this.cache.merge(fetchedChunk, this.currentCandles);
        }
      }

      const addedCount = combined.length - this.currentCandles.length;

      if (addedCount > 0) {
        this.currentCandles = combined;
        this.chartView.prependData(this.currentCandles, addedCount);
        this.setStatus(
          `Подгружено +${addedCount} свечей (всего на графике: ${this.currentCandles.length}).`,
        );
      } else {
        // Биржа больше не вернула более старых свечей — достигнуто начало истории
        this.noMoreHistory = true;
        this.setStatus(
          `Достигнуто начало доступной истории по ${ticker} (всего: ${this.currentCandles.length} свечей).`,
        );
      }
    } catch (err) {
      this.setStatus(`Ошибка подгрузки истории: ${err.message}`);
    } finally {
      // Небольшая задержка перед снятием блокировки, чтобы избежать повторного срабатывания во время сдвига шкалы
      setTimeout(() => {
        this.isLoadingMore = false;
      }, 300);
    }
  }

  // === ПРАВАЯ ПАНЕЛЬ WATCHLIST ===

  _loadWatchlist() {
    try {
      const saved = localStorage.getItem(this.watchlistKey);
      if (saved) return JSON.parse(saved);
    } catch (e) {}

    return [
      { source: "moex_shares", ticker: "SBER" },
      { source: "moex_shares", ticker: "GAZP" },
      { source: "moex_shares", ticker: "LKOH" },
      { source: "moex_shares", ticker: "YDEX" },
      { source: "moex_shares", ticker: "ROSN" },
      { source: "moex_index", ticker: "IMOEX" },
    ];
  }

  _saveWatchlist() {
    try {
      localStorage.setItem(this.watchlistKey, JSON.stringify(this.watchlist));
    } catch (e) {}
  }

  openWatchModal() {
    // Предзаполняем текущими значениями из верхней панели
    const currentTicker = this.ui.ticker.value.trim().toUpperCase();
    const currentSource = this._isFormula(currentTicker)
      ? "formula"
      : this.ui.source.value;

    this.ui.modalSource.value = currentSource;
    this.ui.modalTicker.value = currentTicker;
    this.ui.modalName.value = "";

    this.ui.watchModal.style.display = "flex";
    this.ui.modalTicker.focus();
    this.ui.modalTicker.select();
  }

  closeWatchModal() {
    this.ui.watchModal.style.display = "none";
  }

  saveFromWatchModal() {
    const ticker = this.ui.modalTicker.value.trim().toUpperCase();
    if (!ticker) {
      this.ui.modalTicker.focus();
      return;
    }

    const source = this._isFormula(ticker)
      ? "formula"
      : this.ui.modalSource.value;
    const customName = this.ui.modalName.value.trim();

    const existingIndex = this.watchlist.findIndex(
      (item) => item.source === source && item.ticker === ticker,
    );

    if (existingIndex !== -1) {
      // Если тикер/формула уже есть — обновляем отображаемое имя
      this.watchlist[existingIndex].name = customName;
      this.setStatus(`Обновлено название для ${ticker}.`);
    } else {
      this.watchlist.push({ source, ticker, name: customName });
      this.setStatus(
        `Инструмент «${customName || ticker}» добавлен в Watchlist.`,
      );
    }

    this._saveWatchlist();
    this._renderWatchlist();
    this.refreshWatchlistQuotes();
    this.closeWatchModal();
  }

  removeFromWatchlist(source, ticker) {
    this.watchlist = this.watchlist.filter(
      (item) => !(item.source === source && item.ticker === ticker),
    );
    this._saveWatchlist();
    this._renderWatchlist();
  }

  selectFromWatchlist(source, ticker) {
    this.ui.source.value = source;
    this.ui.ticker.value = ticker;
    this._renderWatchlist();
    this.loadMarketData();
    this._restartAutoRefreshIfEnabled();
  }

  async refreshWatchlistQuotes() {
    const grouped = { moex_shares: [], moex_index: [] };
    const formulas = [];

    for (const item of this.watchlist) {
      if (item.source === "formula" || this._isFormula(item.ticker)) {
        formulas.push(item);
        // Добавляем все тикеры из формулы в запрос котировок
        const subTickers = this.providers.formula.extractTickers(item.ticker);
        for (const t of subTickers) {
          if (!grouped.moex_shares.includes(t)) grouped.moex_shares.push(t);
          if (!grouped.moex_index.includes(t)) grouped.moex_index.push(t);
        }
      } else if (grouped[item.source]) {
        if (!grouped[item.source].includes(item.ticker)) {
          grouped[item.source].push(item.ticker);
        }
      }
    }

    // 1. Запрашиваем котировки по акциям и индексам
    const flatPrices = {}; // { SBER: 310.5, IMOEX: 2800.1, ... }
    for (const [sourceKey, tickers] of Object.entries(grouped)) {
      const provider = this.providers[sourceKey];
      if (!provider || tickers.length === 0) continue;

      try {
        const quotes = await provider.fetchQuotes(tickers);
        for (const [ticker, data] of Object.entries(quotes)) {
          this.quotesMap[`${sourceKey}:${ticker}`] = data;
          if (data && data.price !== null && data.price !== undefined) {
            flatPrices[ticker] = Number(data.price);
          }
        }
      } catch (e) {}
    }

    // 2. Вычисляем текущие значения для всех формул в Watchlist
    for (const item of formulas) {
      const val = this.providers.formula.evaluateExpression(
        item.ticker,
        flatPrices,
      );
      if (val !== null) {
        this.quotesMap[`formula:${item.ticker}`] = {
          price: Number(val.toFixed(4)),
          changePercent: null,
        };
      }
    }

    this._renderWatchlist();
  }

  _renderWatchlist() {
    const container = this.ui.watchlistBody;
    if (!container) return;

    const currentSource = this.ui.source.value;
    const currentTicker = this.ui.ticker.value.trim().toUpperCase();

    container.innerHTML = "";

    for (const item of this.watchlist) {
      const row = document.createElement("div");
      const isActive =
        item.source === currentSource && item.ticker === currentTicker;
      row.className = "watch-row" + (isActive ? " active" : "");

      const quote = this.quotesMap[`${item.source}:${item.ticker}`];
      const priceText =
        quote && quote.price !== null && quote.price !== undefined
          ? quote.price
          : "—";

      let changeText = "";
      let colorClass = "flat";
      if (
        quote &&
        quote.changePercent !== null &&
        quote.changePercent !== undefined
      ) {
        const val = Number(quote.changePercent);
        const sign = val > 0 ? "+" : "";
        changeText = `${sign}${val.toFixed(2)}%`;
        colorClass = val > 0 ? "up" : val < 0 ? "down" : "flat";
      }

      let badge = "";
      if (item.source === "moex_index")
        badge = '<span class="watch-badge">IDX</span>';
      if (item.source === "formula")
        badge = '<span class="watch-badge" style="color:#64b5f6;">ƒx</span>';

      const titleText = item.name ? item.name : item.ticker;
      const subText = item.name
        ? `<div class="watch-sub" title="${item.ticker}">${item.ticker}</div>`
        : "";

      row.innerHTML = `
                <div class="watch-left">
                    <div class="watch-ticker">${titleText} ${badge}</div>
                    ${subText}
                </div>
                <div class="watch-right">
                    <div class="watch-quotes">
                        <div class="watch-price">${priceText}</div>
                        <div class="watch-change ${colorClass}">${changeText}</div>
                    </div>
                    <span class="watch-del" title="Удалить">×</span>
                </div>
            `;

      row.addEventListener("click", (e) => {
        if (e.target.classList.contains("watch-del")) return;
        this.selectFromWatchlist(item.source, item.ticker);
      });

      row.querySelector(".watch-del").addEventListener("click", (e) => {
        e.stopPropagation();
        this.removeFromWatchlist(item.source, item.ticker);
      });

      container.appendChild(row);
    }
  }
  _isFormula(tickerStr) {
    return /[+\-*/()]/.test(tickerStr);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  try {
    const app = new ChartApp();
    app.cache.cleanupExpired().catch(() => {});
    app.loadMarketData();
  } catch (err) {
    document.getElementById("statusText").textContent = err.message;
  }
});
