class ChartApp {
  constructor() {
    this.cache = new CandleCache();
    this.repo = new MarketRepository(this.cache);
    this.chartView = new ChartView("chart");

    this.abortController = null;
    this.refreshTimer = null;
    this.isAutoUpdating = false;
    this.isLoadingMore = false;
    this.noMoreHistory = false;
    this.isFileMode = false;
    this.currentCandles = [];
    this.activeCacheKey = null;
    this.pendingFileCandles = [];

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

    this.activeSource = this.ui.source.value || "moex_shares";

    this.watchlist = new WatchlistManager(this.repo, {
      onSelect: (source, ticker) => {
        this.activeSource = source;
        if (source !== "file") {
          this.ui.source.value = source;
        }
        this.ui.ticker.value = ticker;
        this.loadMarketData();
        this._restartAutoRefreshIfEnabled();
      },
      onStatus: (text) => this.setStatus(text),
      getCurrentSelection: () => ({
        source: this.activeSource,
        ticker: this.ui.ticker.value,
      }),
    });

    this.chartView.onNeedMoreHistory = () => this.loadMoreHistory();
    this._bindEvents();
    this.watchlist.refreshQuotes();
  }

  _bindEvents() {
    this.ui.loadBtn.addEventListener("click", () => {
      this.loadMarketData();
      this._restartAutoRefreshIfEnabled();
    });

    this.ui.source.addEventListener("change", () => {
      this.activeSource = this.ui.source.value;
    });

    this.ui.ticker.addEventListener("input", () => {
      if (this.activeSource === "file") {
        this.activeSource = this.ui.source.value;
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
      await this.cache.clearAll();
      this.setStatus("Кэш котировок полностью очищен.");
    });

    this.ui.chartType.addEventListener("change", (e) => {
      this.chartView.setChartType(e.target.value);
    });

    this.ui.interval.addEventListener("change", () => {
      if (this.isFileMode) return;
      this.loadMarketData();
      this._restartAutoRefreshIfEnabled();
    });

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
    if (this.isAutoUpdating || this.abortController || this.isFileMode) return;

    const ticker = this.ui.ticker.value.trim().toUpperCase();
    if (!ticker) return;

    this.isAutoUpdating = true;
    try {
      const { mergedToday, freshCandles, cacheKey } =
        await this.repo.fetchRecentTail({
          sourceKey: this.activeSource || this.ui.source.value || "moex_shares",
          ticker,
          interval: this.ui.interval.value,
        });

      if (freshCandles.length > 0) {
        const chartLastBar = this.chartView.lastBar;
        if (
          this.currentCandles.length === 0 ||
          !chartLastBar ||
          this.activeCacheKey !== cacheKey
        ) {
          this.currentCandles = mergedToday;
          this.chartView.setData(mergedToday);
          this.activeCacheKey = cacheKey;
        } else {
          this.currentCandles = this.cache.merge(
            this.currentCandles,
            mergedToday,
          );
          const barsToUpdate = mergedToday.filter(
            (bar) => bar.time >= chartLastBar.time,
          );
          for (const bar of barsToUpdate) {
            this.chartView.updateBar(bar);
          }
        }
      }

      await this.watchlist.refreshQuotes();
      const nowTime = new Date().toLocaleTimeString("ru-RU");
      this.setStatus(
        `Автообновление (${ticker}): актуально на ${nowTime} (на графике: ${this.currentCandles.length})`,
      );
    } catch (err) {
      const nowTime = new Date().toLocaleTimeString("ru-RU");
      const reason =
        err.message === "Failed to fetch"
          ? "нет связи с сервером MOEX (повтор по таймеру)"
          : err.message;
      this.setStatus(`Автообновление (${nowTime}): ${reason}`);
    } finally {
      this.isAutoUpdating = false;
    }
  }

  async loadMarketData() {
    const requestedSource =
      this.activeSource || this.ui.source.value || "moex_shares";
    const ticker = this.ui.ticker.value.trim().toUpperCase();
    const interval = this.ui.interval.value;

    const providerKey = this.repo.resolveProviderKey(requestedSource, ticker);
    this.activeSource = providerKey;
    if (providerKey !== "file") {
      this.ui.source.value = providerKey;
    }

    if (!ticker) return this.setStatus("Введите тикер или формулу.");

    this.isFileMode = false;

    if (providerKey === "formula") {
      this.ui.chartType.value = "line";
      this.chartView.setChartType("line");
    }

    this.abortController = new AbortController();
    this.ui.loadBtn.disabled = true;
    this.ui.stopBtn.style.display = "inline-block";

    try {
      const { finalData, cachedCount, cacheKey } = await this.repo.loadSeries(
        { sourceKey: providerKey, ticker, interval: this.ui.interval.value },
        (msg) => this.setStatus(msg),
        this.abortController.signal,
      );

      if (finalData.length === 0) {
        return this.setStatus(`Нет данных по инструменту ${ticker}.`);
      }

      this.currentCandles = finalData;
      this.noMoreHistory = false;
      this.activeCacheKey = cacheKey;

      const watchItem = this.watchlist.items.find(
        (item) => item.source === providerKey && item.ticker === ticker,
      );
      const displayName =
        watchItem && watchItem.name ? `${watchItem.name} (${ticker})` : ticker;
      const intervalLabel =
        this.ui.interval.options[this.ui.interval.selectedIndex].text.match(
          /\(([^)]+)\)/,
        )?.[1] || this.ui.interval.value;

      this.chartView.setTitle(`${displayName} · ${intervalLabel}`);
      this.chartView.setData(finalData);
      this.watchlist.render();
      this.setStatus(
        `Готово: ${ticker} — всего ${finalData.length} свечей (в кэше было: ${cachedCount}).`,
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

  async loadMoreHistory() {
    if (
      this.isLoadingMore ||
      this.noMoreHistory ||
      this.abortController ||
      this.currentCandles.length === 0
    ) {
      return;
    }

    this.isLoadingMore = true;

    const earliestTime = this.currentCandles.at(0).time;
    const ticker = this.ui.ticker.value.trim().toUpperCase();
    const interval = this.ui.interval.value;

    try {
      const res = await this.repo.loadOlderHistory({
        sourceKey: this.activeSource || this.ui.source.value || "moex_shares",
        ticker,
        interval,
        earliestTime,
        currentCandles: this.currentCandles,
      });

      if (res.addedCount > 0) {
        this.currentCandles = res.combined;
        this.chartView.prependData(this.currentCandles, res.addedCount);
        this.setStatus(
          `Подгружено +${res.addedCount} свечей (всего: ${this.currentCandles.length}).`,
        );
      } else {
        this.noMoreHistory = true;
        this.setStatus(
          `Достигнуто начало доступной истории по ${ticker} (всего: ${this.currentCandles.length}).`,
        );
      }
    } catch (err) {
      this.setStatus(`Ошибка подгрузки истории: ${err.message}`);
    } finally {
      setTimeout(() => {
        this.isLoadingMore = false;
      }, 300);
    }
  }

  closeFileSaveModal() {
    this.ui.fileSaveModal.style.display = "none";
    this.pendingFileCandles = [];
  }

  async loadFromFile(file) {
    if (!file) return;
    try {
      const candles = await this.repo.providers.file.fetchCandles({ file });
      if (!candles || candles.length === 0) {
        return this.setStatus(
          `Файл ${file.name} не содержит корректных свечей.`,
        );
      }

      this.pendingFileCandles = candles;

      // Убираем расширение и суффиксы лет/дат (например, SBER_2024 -> SBER), чтобы файлы легко склеивались
      const baseName = file.name
        .replace(/\.[^/.]+$/, "")
        .toUpperCase()
        .replace(/[_-]?(19|20)\d{2}([_-]?\d{2})*$/g, "")
        .replace(/[^A-Z0-9_-]/g, "_");

      this.ui.fileTickerInput.value = baseName || "CUSTOM_FILE";
      this.ui.fileNameInput.value = baseName || file.name;
      this.ui.fileIntervalSelect.value =
        typeof candles.at(0).time === "string" ? "24" : this.ui.interval.value;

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

    const storageKey = `file_${ticker}_${interval}`;
    const existing = await this.cache.get(storageKey, interval, "1970-01-01");

    if (existing.length > 0) {
      const fromStr = this.repo.extractDateStr(existing.at(0).time);
      const toStr = this.repo.extractDateStr(existing.at(-1).time);
      infoEl.innerHTML = `В базе уже есть <b>${existing.length}</b> свечей (${fromStr} — ${toStr}). Новые данные дополнят и обновят этот ряд.`;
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

    const storageKey = `file_${ticker}_${interval}`;
    const beforeBars = await this.cache.get(storageKey, interval, "1970-01-01");

    // cache.set автоматически объединяет шарды и перезаписывает пересекающиеся бары по ключу time
    await this.cache.set(storageKey, interval, candles);
    const afterBars = await this.cache.get(storageKey, interval, "1970-01-01");

    if (addToWatch) {
      this.watchlist.addItem("file", ticker, customName);
    }

    this.activeSource = "file";
    this.ui.ticker.value = ticker;
    this.ui.interval.value = interval;

    this.closeFileSaveModal();
    await this.loadMarketData();

    const firstDate = this.repo.extractDateStr(afterBars.at(0).time);
    const lastDate = this.repo.extractDateStr(afterBars.at(-1).time);
    const addedNet = afterBars.length - beforeBars.length;
    const overlapCount = candles.length - addedNet;

    const details =
      beforeBars.length > 0
        ? `добавлено ${addedNet} новых, обновлено пересечений: ${overlapCount}, всего: ${afterBars.length}`
        : `загружено ${afterBars.length} свечей`;

    this.setStatus(`FILE:${ticker} (${firstDate} — ${lastDate}): ${details}.`);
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
