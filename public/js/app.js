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
    this.overlays = new Map(); // key -> { sourceKey, ticker, candles }

    this.ui = {
      source: document.getElementById("sourceSelect"),
      modalSource: document.getElementById("modalSourceSelect"),
      ticker: document.getElementById("tickerInput"),
      intervalGroup: document.getElementById("intervalGroup"),
      chartType: document.getElementById("chartTypeSelect"),
      addOverlayBtn: document.getElementById("addOverlayBtn"),
      scaleModeBtn: document.getElementById("scaleModeBtn"),
      loadBtn: document.getElementById("loadBtn"),
      stopBtn: document.getElementById("stopBtn"),
      clearCacheBtn: document.getElementById("clearCacheBtn"),
      autoRefreshCheck: document.getElementById("autoRefreshCheck"),
      refreshSecInput: document.getElementById("refreshSecInput"),
      fileInput: document.getElementById("fileInput"),
      status: document.getElementById("statusText"),

      overlayModal: document.getElementById("overlayModal"),
      overlaySourceSelect: document.getElementById("overlaySourceSelect"),
      overlayTickerInput: document.getElementById("overlayTickerInput"),
      closeOverlayModalBtn: document.getElementById("closeOverlayModalBtn"),
      cancelOverlayModalBtn: document.getElementById("cancelOverlayModalBtn"),
      saveOverlayModalBtn: document.getElementById("saveOverlayModalBtn"),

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

    this.chartView.onNeedMoreHistory = () => this.loadMoreHistory();
    this.chartView.onRemoveOverlay = (key) => this.removeOverlay(key);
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
      this.ui.overlaySourceSelect,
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

    if (this.ui.scaleModeBtn) {
      this.ui.scaleModeBtn.addEventListener("click", () => {
        const nextMode =
          this.chartView.priceScaleMode === "percentage"
            ? "normal"
            : "percentage";
        this._applyScaleMode(nextMode);
      });
    }

    if (this.ui.addOverlayBtn) {
      this.ui.addOverlayBtn.addEventListener("click", () =>
        this.openOverlayModal(),
      );
    }
    if (this.ui.closeOverlayModalBtn) {
      this.ui.closeOverlayModalBtn.addEventListener("click", () =>
        this.closeOverlayModal(),
      );
    }
    if (this.ui.cancelOverlayModalBtn) {
      this.ui.cancelOverlayModalBtn.addEventListener("click", () =>
        this.closeOverlayModal(),
      );
    }
    if (this.ui.overlayModal) {
      this.ui.overlayModal.addEventListener("click", (e) => {
        if (e.target === this.ui.overlayModal) this.closeOverlayModal();
      });
    }
    if (this.ui.saveOverlayModalBtn) {
      this.ui.saveOverlayModalBtn.addEventListener("click", () =>
        this.confirmAddOverlay(),
      );
    }
    if (this.ui.overlayTickerInput) {
      this.ui.overlayTickerInput.addEventListener("input", (e) => {
        if (
          this.repo.isFormula(e.target.value) &&
          this.ui.overlaySourceSelect
        ) {
          this.ui.overlaySourceSelect.value = "formula";
        }
      });
      this.ui.overlayTickerInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.confirmAddOverlay();
        if (e.key === "Escape") this.closeOverlayModal();
      });
    }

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

  _applyScaleMode(mode) {
    this.chartView.setPriceScaleMode(mode);
    if (this.ui.scaleModeBtn) {
      const isPct = mode === "percentage";
      this.ui.scaleModeBtn.textContent = isPct ? "%" : "₽";
      this.ui.scaleModeBtn.style.background = isPct ? "#2962ff" : "";
    }
  }

  openOverlayModal() {
    if (this.overlays.size >= 4) {
      this.setStatus("Максимум 4 наложенных инструмента одновременно.");
      return;
    }
    if (this.ui.overlaySourceSelect) {
      this.ui.overlaySourceSelect.value =
        this.currentSource === "formula" || this.currentSource === "file"
          ? this.repo.availableSources[0]?.key || "moex_shares"
          : this.currentSource;
    }
    if (this.ui.overlayTickerInput) {
      this.ui.overlayTickerInput.value = "";
    }
    this.ui.overlayModal.style.display = "flex";
    this.ui.overlayTickerInput?.focus();
  }

  closeOverlayModal() {
    if (this.ui.overlayModal) {
      this.ui.overlayModal.style.display = "none";
    }
  }

  async confirmAddOverlay() {
    const rawTicker = (this.ui.overlayTickerInput?.value || "")
      .trim()
      .toUpperCase();
    if (!rawTicker) {
      this.ui.overlayTickerInput?.focus();
      return;
    }

    const reqSource = this.ui.overlaySourceSelect?.value || "moex_shares";
    const providerKey = this.repo.resolveProviderKey(reqSource, rawTicker);
    const key = `${providerKey}:${rawTicker}`;

    if (
      providerKey === this.currentSource &&
      rawTicker === this.currentTicker
    ) {
      this.setStatus(`${rawTicker} уже открыт как основной график.`);
      return;
    }

    this.closeOverlayModal();
    this.setStatus(`Загрузка наложения ${rawTicker}...`);

    try {
      const { finalData } = await this.repo.loadSeries({
        sourceKey: providerKey,
        ticker: rawTicker,
        interval: this.currentInterval,
      });

      if (!finalData || finalData.length === 0) {
        this.setStatus(`Нет данных для наложения ${rawTicker}.`);
        return;
      }

      const customName = this.watchlist.getItemName(providerKey, rawTicker);
      const label = customName ? `${rawTicker} (${customName})` : rawTicker;

      this.overlays.set(key, {
        sourceKey: providerKey,
        ticker: rawTicker,
        label,
        candles: finalData,
      });

      this.chartView.setOverlayData(key, label, finalData);

      // При первом наложении автоматически включаем процентную шкалу (%)
      if (this.overlays.size === 1) {
        this._applyScaleMode("percentage");
      }

      this.setStatus(
        `Наложен график ${rawTicker} (${finalData.length} баров, шкала %).`,
      );
    } catch (err) {
      this.setStatus(`Ошибка наложения ${rawTicker}: ${err.message}`);
    }
  }

  removeOverlay(key) {
    this.overlays.delete(key);
    this.chartView.removeOverlay(key);
    if (this.overlays.size === 0) {
      this._applyScaleMode("normal");
    }
  }

  async _reloadAllOverlays(interval) {
    if (this.overlays.size === 0) return;

    const entries = Array.from(this.overlays.entries());
    await Promise.all(
      entries.map(async ([key, ov]) => {
        try {
          const { finalData } = await this.repo.loadSeries({
            sourceKey: ov.sourceKey,
            ticker: ov.ticker,
            interval,
          });
          ov.candles = finalData || [];
          this.chartView.setOverlayData(key, ov.label, ov.candles);
        } catch (_) {}
      }),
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

      // Обновляем хвосты наложенных графиков
      for (const [key, ov] of this.overlays.entries()) {
        try {
          const ovTail = await this.repo.fetchRecentTail({
            sourceKey: ov.sourceKey,
            ticker: ov.ticker,
            interval,
          });
          if (ovTail.mergedToday && ovTail.mergedToday.length > 0) {
            ov.candles = this.repo.mergeBars(ov.candles, ovTail.mergedToday);
            this.chartView.updateOverlayBar(key, ovTail.mergedToday.at(-1));
          }
        } catch (_) {}
      }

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

      await this._reloadAllOverlays(interval);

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

        // Подгружаем историю и для наложенных графиков
        for (const [key, ov] of this.overlays.entries()) {
          if (!ov.candles || ov.candles.length === 0) continue;
          try {
            const ovOlder = await this.repo.loadOlderHistory({
              sourceKey: ov.sourceKey,
              ticker: ov.ticker,
              interval,
              earliestTime: ov.candles.at(0).time,
              currentCandles: ov.candles,
            });
            if (ovOlder.addedCount > 0) {
              ov.candles = ovOlder.combined;
              this.chartView.setOverlayData(key, ov.label, ov.candles);
            }
          } catch (_) {}
        }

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
