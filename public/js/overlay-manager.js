class OverlayManager {
  constructor(repository, chartView, callbacks) {
    this.repo = repository;
    this.chartView = chartView;
    this.onStatus = callbacks.onStatus;
    this.getCurrentParams = callbacks.getCurrentParams;
    this.getItemName = callbacks.getItemName;

    this.overlays = new Map(); // key -> { sourceKey, ticker, label, candles }

    this.ui = {
      addBtn: document.getElementById("addOverlayBtn"),
      scaleModeBtn: document.getElementById("scaleModeBtn"),
      modal: document.getElementById("overlayModal"),
      sourceSelect: document.getElementById("overlaySourceSelect"),
      tickerInput: document.getElementById("overlayTickerInput"),
      closeModalBtn: document.getElementById("closeOverlayModalBtn"),
      cancelModalBtn: document.getElementById("cancelOverlayModalBtn"),
      saveModalBtn: document.getElementById("saveOverlayModalBtn"),
    };

    this.chartView.onRemoveOverlay = (key) => this.removeOverlay(key);
    this._bindEvents();
  }

  _bindEvents() {
    if (this.ui.scaleModeBtn) {
      this.ui.scaleModeBtn.addEventListener("click", () => {
        const nextMode =
          this.chartView.priceScaleMode === "percentage"
            ? "normal"
            : "percentage";
        this.applyScaleMode(nextMode);
      });
    }

    if (this.ui.addBtn) {
      this.ui.addBtn.addEventListener("click", () => this.openModal());
    }
    if (this.ui.closeModalBtn) {
      this.ui.closeModalBtn.addEventListener("click", () => this.closeModal());
    }
    if (this.ui.cancelModalBtn) {
      this.ui.cancelModalBtn.addEventListener("click", () => this.closeModal());
    }
    if (this.ui.modal) {
      this.ui.modal.addEventListener("click", (e) => {
        if (e.target === this.ui.modal) this.closeModal();
      });
    }
    if (this.ui.saveModalBtn) {
      this.ui.saveModalBtn.addEventListener("click", () =>
        this.confirmAddOverlay(),
      );
    }
    if (this.ui.tickerInput) {
      this.ui.tickerInput.addEventListener("input", (e) => {
        if (this.repo.isFormula(e.target.value) && this.ui.sourceSelect) {
          this.ui.sourceSelect.value = "formula";
        }
      });
      this.ui.tickerInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.confirmAddOverlay();
        if (e.key === "Escape") this.closeModal();
      });
    }
  }

  applyScaleMode(mode) {
    this.chartView.setPriceScaleMode(mode);
    if (this.ui.scaleModeBtn) {
      const isPct = mode === "percentage";
      this.ui.scaleModeBtn.textContent = isPct ? "%" : "₽";
      this.ui.scaleModeBtn.style.background = isPct ? "#2962ff" : "";
    }
  }

  openModal() {
    if (this.overlays.size >= 4) {
      this.onStatus("Максимум 4 наложенных инструмента одновременно.");
      return;
    }

    const { sourceKey } = this.getCurrentParams();
    if (this.ui.sourceSelect) {
      this.ui.sourceSelect.value =
        sourceKey === "formula" || sourceKey === "file"
          ? this.repo.availableSources[0]?.key || "moex_shares"
          : sourceKey;
    }
    if (this.ui.tickerInput) {
      this.ui.tickerInput.value = "";
    }

    this.ui.modal.style.display = "flex";
    this.ui.tickerInput?.focus();
  }

  closeModal() {
    if (this.ui.modal) {
      this.ui.modal.style.display = "none";
    }
  }

  async confirmAddOverlay() {
    const rawTicker = (this.ui.tickerInput?.value || "")
      .trim()
      .toUpperCase();
    if (!rawTicker) {
      this.ui.tickerInput?.focus();
      return;
    }

    const reqSource = this.ui.sourceSelect?.value || "moex_shares";
    const providerKey = this.repo.resolveProviderKey(reqSource, rawTicker);
    const key = `${providerKey}:${rawTicker}`;
    const current = this.getCurrentParams();

    if (providerKey === current.sourceKey && rawTicker === current.ticker) {
      this.onStatus(`${rawTicker} уже открыт как основной график.`);
      return;
    }

    this.closeModal();
    this.onStatus(`Загрузка наложения ${rawTicker}...`);

    try {
      const { finalData } = await this.repo.loadSeries({
        sourceKey: providerKey,
        ticker: rawTicker,
        interval: current.interval,
      });

      if (!finalData || finalData.length === 0) {
        this.onStatus(`Нет данных для наложения ${rawTicker}.`);
        return;
      }

      const customName = this.getItemName(providerKey, rawTicker);
      const label = customName ? `${rawTicker} (${customName})` : rawTicker;

      this.overlays.set(key, {
        sourceKey: providerKey,
        ticker: rawTicker,
        label,
        candles: finalData,
      });

      this.chartView.setOverlayData(key, label, finalData);

      if (this.overlays.size === 1) {
        this.applyScaleMode("percentage");
      }

      this.onStatus(
        `Наложен график ${rawTicker} (${finalData.length} баров, шкала %).`,
      );
    } catch (err) {
      this.onStatus(`Ошибка наложения ${rawTicker}: ${err.message}`);
    }
  }

  removeOverlay(key) {
    this.overlays.delete(key);
    this.chartView.removeOverlay(key);
    if (this.overlays.size === 0) {
      this.applyScaleMode("normal");
    }
  }

  async reloadAll(interval) {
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

  async refreshTails(interval) {
    if (this.overlays.size === 0) return;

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
  }

  async loadOlderHistory(interval) {
    if (this.overlays.size === 0) return;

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
  }
}
