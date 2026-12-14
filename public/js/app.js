class ChartApp {
  constructor() {
    this.repo = new MarketRepository();
    this.chartView = new ChartView("chart");

    this.abortController = null;
    this.refreshTimer = null;
    this.isAutoRefreshing = false;
    this.isLoadingMore = false;
    this.currentCandles = [];
    this.currentCacheKey = null;
    this.pendingFileCandles = [];
    this.selectedInterval = "24";

    this.ui = {
      source: document.getElementById("sourceSelect"),
      modalSource: document.getElementById("modalSourceSelect"),
      overlaySource: document.getElementById("overlaySourceSelect"),
      ticker: document.getElementById("tickerInput"),
      intervalGroup: document.getElementById("intervalGroup"),
      chartType: document.getElementById("chartTypeSelect"),
      loadBtn: document.getElementById("loadBtn"),
      stopBtn: document.getElementById("stopBtn"),
      clearCacheBtn: document.getElementById("clearCacheBtn"),
      autoRefreshCheck: document.getElementById("autoRefreshCheck"),
      refreshSecInput: document.getElementById("refreshSecInput"),
      fileInput: document.getElementById("fileInput"),
      status: document.getElementById("statusText"),

      fileSaveModal: document.getElementById("fileSaveModal"),
      fileTickerInput: document.getElementById("fileTickerInput"),
      fileNameInput: document.getElementById("fileNameInput"),
      fileIntervalSelect: document.getElementById("fileIntervalSelect"),
      fileAddToWatchCheck: document.getElementById("fileAddToWatchCheck"),
      closeFileModalBtn: document.getElementById("closeFileModalBtn"),
      cancelFileModalBtn: document.getElementById("cancelFileModalBtn"),
      saveFileModalBtn: document.getElementById("saveFileModalBtn"),
      fileExistingInfo: document.getElementById("fileExistingInfo"),
    };

    this.watchlist = new WatchlistManager(this.repo, {
      onSelect: (source, ticker) => {
        this.ui.source.value = source;
        this.ui.ticker.value = ticker;
        this.loadMarketData();
        this._restartAutoRefreshIfEnabled();
      },
      onStatus: (text) => this.setStatus(text),
      getCurrentSelection: () => ({
        source: this.currentSource,
        ticker: this.currentTicker,
      }),
    });

    this.overlayManager = new OverlayManager(this.repo, this.chartView, {
      onStatus: (text) => this.setStatus(text),
      getCurrentParams: () => this.currentParams,
      getItemName: (source, ticker) =>
        this.watchlist.getItemName(source, ticker),
    });

    this.chartView.onNeedMoreHistory = () => this.loadMoreHistory();
    this._bindEvents();
  }

  async init() {
    await Promise.all([this.repo.initProviders(), this.watchlist.init()]);
    this._populateSourceSelects();
    this.watchlist.render();
    this.watchlist.refreshQuotes();
    await this.loadMarketData();
  }

  _populateSourceSelects() {
    const sources = this.repo.availableSources || [];
    const prevTop = this.ui.source.value;

    const targetSelects = [
      this.ui.source,
      this.ui.modalSource,
      this.ui.overlaySource,
    ].filter(Boolean);

    targetSelects.forEach((sel) => (sel.innerHTML = ""));

    const virtualSources = [
      { key: "formula", title: "Расчётная формула (ƒx)" },
      { key: "file", title: "Локальный файл (FILE)" },
    ];

    for (const src of [...sources, ...virtualSources]) {
      for (const sel of targetSelects) {
        const opt = document.createElement("option");
        opt.value = src.key;
        opt.textContent = src.title;
        sel.appendChild(opt);
      }
    }

    const allKeys = [...sources, ...virtualSources].map((s) => s.key);
    if (allKeys.includes(prevTop)) {
      this.ui.source.value = prevTop;
    } else if (sources.length > 0) {
      this.ui.source.value = sources[0].key;
    }
  }

  get currentSource() {
    return this.ui.source.value || "moex_shares";
  }

  get currentTicker() {
    return this.ui.ticker.value.trim().toUpperCase();
  }

  get currentInterval() {
    return this.selectedInterval || "24";
  }

  _setIntervalUI(intervalVal) {
    this.selectedInterval = String(intervalVal);
    if (!this.ui.intervalGroup) return;
    this.ui.intervalGroup.querySelectorAll(".tf-btn").forEach((btn) => {
      btn.classList.toggle(
        "active",
        btn.dataset.interval === this.selectedInterval,
      );
    });
  }

  get currentParams() {
    return {
      sourceKey: this.currentSource,
      ticker: this.currentTicker,
      interval: this.currentInterval,
    };
  }

  _bindEvents() {
    this.ui.loadBtn.addEventListener("click", () => {
      this.loadMarketData();
      this._restartAutoRefreshIfEnabled();
    });

    this.ui.ticker.addEventListener("input", () => {
      const val = this.ui.ticker.value;
      if (this.repo.isFormula(val)) {
        this.ui.source.value = "formula";
      } else if (this.ui.source.value === "formula") {
        this.ui.source.value =
          this.repo.availableSources[0]?.key || "moex_shares";
      }
    });

    this.ui.ticker.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.loadMarketData();
        this._restartAutoRefreshIfEnabled();
      }
    });

    this.ui.stopBtn.addEventListener("click", () => {
      if (this.abortController) this.abortController.abort();
    });

    this.ui.clearCacheBtn.addEventListener("click", async () => {
      try {
        await this.repo.clearCache();
        this.setStatus("Кэш биржевых котировок очищен (файлы сохранены).");
      } catch (err) {
        this.setStatus(`Ошибка очистки кэша: ${err.message}`);
      }
    });

    this.ui.chartType.addEventListener("change", (e) => {
      this.chartView.setChartType(e.target.value);
    });

    if (this.ui.intervalGroup) {
      this.ui.intervalGroup.addEventListener("click", (e) => {
        const btn = e.target.closest(".tf-btn");
        if (!btn) return;
        const nextInterval = btn.dataset.interval;
        if (nextInterval === this.selectedInterval) return;

        this._setIntervalUI(nextInterval);
        this.loadMarketData();
        this._restartAutoRefreshIfEnabled();
      });
    }

    this.ui.fileInput.addEventListener("change", (e) => {
      this.ui.autoRefreshCheck.checked = false;
      this.stopAutoRefresh();
      this.loadFromFile(e.target.files[0]);
    });

    this.ui.autoRefreshCheck.addEventListener("change", () => {
      if (this.ui.autoRefreshCheck.checked) {
        this.startAutoRefresh(true);
      } else {
        this.stopAutoRefresh();
        this.setStatus("Автообновление остановлено.");
      }
    });

    this.ui.refreshSecInput.addEventListener("change", () =>
      this._restartAutoRefreshIfEnabled(),
    );

    document.addEventListener("visibilitychange", () => {
      if (!this.ui.autoRefreshCheck.checked) return;
      this.startAutoRefresh(!document.hidden);
    });

    this.ui.closeFileModalBtn.addEventListener("click", () =>
      this.closeFileSaveModal(),
    );
    this.ui.cancelFileModalBtn.addEventListener("click", () =>
      this.closeFileSaveModal(),
    );
    this.ui.fileSaveModal.addEventListener("click", (e) => {
      if (e.target === this.ui.fileSaveModal) this.closeFileSaveModal();
    });
    this.ui.saveFileModalBtn.addEventListener("click", () =>
      this.confirmFileSave(),
    );
    [this.ui.fileTickerInput, this.ui.fileNameInput].forEach((inp) => {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.confirmFileSave();
        if (e.key === "Escape") this.closeFileSaveModal();
      });
    });

    this.ui.fileTickerInput.addEventListener("input", () =>
      this._updateFileExistingHint(),
    );
    this.ui.fileIntervalSelect.addEventListener("change", () =>
      this._updateFileExistingHint(),
    );
  }

  setStatus(text) {
    this.ui.status.textContent = text;
  }

  startAutoRefresh(immediate = true) {
    this.stopAutoRefresh();
    let userSeconds = parseInt(this.ui.refreshSecInput.value, 10);
    if (isNaN(userSeconds) || userSeconds < 5) {
      userSeconds = 5;
      this.ui.refreshSecInput.value = 5;
    }
    const activeSeconds = document.hidden ? 300 : userSeconds;
    if (immediate) this.tickAutoRefresh();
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
    if (this.ui.autoRefreshCheck.checked) this.startAutoRefresh(false);
  }

  async tickAutoRefresh() {
    if (this.isAutoRefreshing || this.isLoadingMore || this.abortController)
      return;
    const { sourceKey, ticker, interval } = this.currentParams;
    if (!ticker || this.currentCandles.length === 0) return;

    this.isAutoRefreshing = true;
    try {
      const { mergedToday, freshCandles, cacheKey } =
        await this.repo.fetchRecentTail({
          sourceKey,
          ticker,
          interval,
        });

      if (
        cacheKey === this.currentCacheKey &&
        freshCandles.length > 0 &&
        mergedToday.length > 0
      ) {
        this.currentCandles = this.repo.mergeBars(
          this.currentCandles,
          mergedToday,
        );
        this.chartView.updateBar(mergedToday.at(-1));
      }

      await this.overlayManager.refreshTails(interval);
      await this.watchlist.refreshQuotes();
    } catch (_) {
    } finally {
      this.isAutoRefreshing = false;
    }
  }

  async loadMarketData() {
    const { sourceKey, ticker, interval } = this.currentParams;
    if (!ticker) return this.setStatus("Введите тикер или формулу.");

    if (this.abortController) this.abortController.abort();
    this.abortController = new AbortController();

    const providerKey = this.repo.resolveProviderKey(sourceKey, ticker);
    this.ui.source.value = providerKey;
    this.watchlist.render();

    if (providerKey === "formula" && this.ui.chartType.value === "candles") {
      this.ui.chartType.value = "line";
      this.chartView.setChartType("line");
    }

    this.ui.loadBtn.disabled = true;
    this.ui.stopBtn.style.display = "inline-block";

    try {
      const { finalData, cacheKey } = await this.repo.loadSeries(
        { sourceKey: providerKey, ticker, interval },
        (statusText) => this.setStatus(statusText),
        this.abortController.signal,
      );

      this.currentCacheKey = cacheKey;
      this.currentCandles = finalData;

      const customName = this.watchlist.getItemName(providerKey, ticker);
      const activeTfBtn =
        this.ui.intervalGroup?.querySelector(".tf-btn.active");
      const intervalLabel = activeTfBtn?.dataset.label || interval;
      this.chartView.setTitle(ticker, customName, intervalLabel);
      this.chartView.setData(finalData);

      await this.overlayManager.reloadAll(interval);

      const staleNote = this.repo.isOfflineStale ? " [офлайн-кэш]" : "";
      this.setStatus(
        finalData.length > 0
          ? `Загружено ${finalData.length} свечей${staleNote}.`
          : `Нет данных по ${ticker} за выбранный период.`,
      );
    } catch (err) {
      if (err.name === "AbortError") {
        this.setStatus("Загрузка отменена пользователем.");
      } else {
        this.setStatus(`Ошибка: ${err.message}`);
      }
    } finally {
      this.ui.loadBtn.disabled = false;
      this.ui.stopBtn.style.display = "none";
      this.abortController = null;
    }
  }

  async loadMoreHistory() {
    if (this.isLoadingMore || this.currentCandles.length === 0) return;
    const { sourceKey, ticker, interval } = this.currentParams;
    if (!ticker) return;

    this.isLoadingMore = true;
    const earliestTime = this.currentCandles.at(0).time;

    try {
      const res = await this.repo.loadOlderHistory({
        sourceKey,
        ticker,
        interval,
        earliestTime,
        currentCandles: this.currentCandles,
      });

      if (res.addedCount > 0) {
        this.currentCandles = res.combined;
        this.chartView.prependData(this.currentCandles, res.addedCount);
        await this.overlayManager.loadOlderHistory(interval);

        this.setStatus(
          `Подгружено +${res.addedCount} ранних свечей (всего ${this.currentCandles.length}).`,
        );
      }
    } catch (err) {
      this.setStatus(`Ошибка подгрузки истории: ${err.message}`);
    } finally {
      this.isLoadingMore = false;
    }
  }

  closeFileSaveModal() {
    this.ui.fileSaveModal.style.display = "none";
    this.pendingFileCandles = [];
  }

  async loadFromFile(file) {
    if (!file) return;
    try {
      const candles = await this.repo.providers.fileParser.fetchCandles({
        file,
      });
      if (!candles || candles.length === 0) {
        return this.setStatus(
          `Файл ${file.name} не содержит корректных свечей.`,
        );
      }

      this.pendingFileCandles = candles;

      const baseName = file.name
        .replace(/\.[^/.]+$/, "")
        .toUpperCase()
        .replace(/[_-]?(19|20)\d{2}([_-]?\d{2})*$/g, "")
        .replace(/[^A-Z0-9_-]/g, "_");

      this.ui.fileTickerInput.value = baseName || "CUSTOM_FILE";
      this.ui.fileNameInput.value = baseName || file.name;
      this.ui.fileIntervalSelect.value =
        typeof candles.at(0).time === "string" ? "24" : this.currentInterval;

      await this._updateFileExistingHint();

      this.ui.fileSaveModal.style.display = "flex";
      this.ui.fileTickerInput.focus();
      this.ui.fileTickerInput.select();
    } catch (err) {
      this.setStatus(`Ошибка чтения файла: ${err.message}`);
    } finally {
      this.ui.fileInput.value = "";
    }
  }

  async _updateFileExistingHint() {
    const ticker = this.ui.fileTickerInput.value
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "");
    const interval = this.ui.fileIntervalSelect.value;
    const infoEl = this.ui.fileExistingInfo;

    if (!ticker || !infoEl) {
      if (infoEl) infoEl.style.display = "none";
      return;
    }

    const existing = await this.repo.getFileCandles(ticker, interval);

    if (existing.length > 0) {
      const fromStr = this.repo.extractDateStr(existing.at(0).time);
      const toStr = this.repo.extractDateStr(existing.at(-1).time);
      infoEl.innerHTML = `В базе SQLite уже есть <b>${existing.length}</b> свечей (${fromStr} — ${toStr}). Новые данные дополнят и обновят этот ряд.`;
      infoEl.style.color = "#81c784";
      infoEl.style.display = "block";
    } else {
      infoEl.textContent = `Будет создана новая серия FILE:${ticker} (${this.pendingFileCandles.length} свечей).`;
      infoEl.style.color = "#8c919e";
      infoEl.style.display = "block";
    }
  }

  async confirmFileSave() {
    const ticker = this.ui.fileTickerInput.value
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "");
    if (!ticker) {
      this.ui.fileTickerInput.focus();
      return;
    }

    const customName = this.ui.fileNameInput.value.trim();
    const interval = this.ui.fileIntervalSelect.value;
    const addToWatch = this.ui.fileAddToWatchCheck.checked;
    const candles = this.pendingFileCandles;

    if (!candles || candles.length === 0) return this.closeFileSaveModal();

    try {
      const beforeBars = await this.repo.getFileCandles(ticker, interval);
      const res = await this.repo.importFileCandles(ticker, interval, candles);

      if (addToWatch) {
        await this.watchlist.addItem("file", ticker, customName);
      }

      this.ui.source.value = "file";
      this.ui.ticker.value = ticker;
      this._setIntervalUI(interval);

      this.closeFileSaveModal();
      await this.loadMarketData();

      const firstDate = this.repo.extractDateStr(res.firstTime);
      const lastDate = this.repo.extractDateStr(res.lastTime);
      const addedNet = res.totalCount - beforeBars.length;
      const overlapCount = candles.length - addedNet;

      const details =
        beforeBars.length > 0
          ? `добавлено ${addedNet} новых, обновлено пересечений: ${overlapCount}, всего: ${res.totalCount}`
          : `загружено ${res.totalCount} свечей`;

      this.setStatus(
        `FILE:${ticker} (${firstDate} — ${lastDate}): ${details}.`,
      );
    } catch (err) {
      this.setStatus(`Ошибка сохранения файла: ${err.message}`);
    }
  }
}

window.addEventListener("DOMContentLoaded", async () => {
  try {
    const app = new ChartApp();
    await app.init();
  } catch (err) {
    document.getElementById("statusText").textContent = err.message;
  }
});
