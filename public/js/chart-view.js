class ChartView {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    if (typeof LightweightCharts === "undefined") {
      throw new Error("Библиотека LightweightCharts не загружена.");
    }

    this.container.style.position = "relative";
    this.lastBar = null;
    this.chartType = "candles";
    this.barsMap = new Map();
    this.onNeedMoreHistory = null;
    this.onRemoveOverlay = null;
    this.title = "";
    this.priceScaleMode = "normal"; // 'normal' | 'percentage'

    this.overlayPalette = ["#ff9800", "#ab47bc", "#00bcd4", "#ec407a"];
    this.overlays = new Map(); // key -> { key, label, color, series, barsMap, lastBar }

    this.chart = LightweightCharts.createChart(this.container, {
      layout: {
        background: { color: "#1e222d" },
        textColor: "#d1d4dc",
      },
      grid: {
        vertLines: { color: "#2b2b43" },
        horzLines: { color: "#2b2b43" },
      },
      localization: {
        locale: "ru-RU",
        timeFormatter: (time) => {
          if (typeof time === "string") return time;
          return new Date(time * 1000).toLocaleString("ru-RU", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          });
        },
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType) => {
          if (typeof time === "string") return time;
          const d = new Date(time * 1000);
          if (tickMarkType <= 2) {
            return d.toLocaleDateString("ru-RU", {
              day: "2-digit",
              month: "2-digit",
            });
          }
          return d.toLocaleTimeString("ru-RU", {
            hour: "2-digit",
            minute: "2-digit",
          });
        },
      },
      crosshair: { mode: 0 },
    });

    this.isV5 =
      typeof this.chart.addSeries === "function" &&
      LightweightCharts.CandlestickSeries;

    const candleOptions = {
      upColor: "#26a69a",
      downColor: "#ef5350",
      borderVisible: false,
      wickUpColor: "#26a69a",
      wickDownColor: "#ef5350",
    };

    this.candleSeries = this.isV5
      ? this.chart.addSeries(LightweightCharts.CandlestickSeries, candleOptions)
      : this.chart.addCandlestickSeries(candleOptions);

    this.lineSeries = this.isV5
      ? this.chart.addSeries(LightweightCharts.LineSeries, {
          color: "#2962ff",
          lineWidth: 2,
          visible: false,
        })
      : this.chart.addLineSeries({
          color: "#2962ff",
          lineWidth: 2,
          visible: false,
        });

    this.chart.priceScale("right").applyOptions({
      scaleMargins: { top: 0.08, bottom: 0.22 },
    });

    const volumeOptions = {
      priceScaleId: "left",
      base: 0,
      priceFormat: {
        type: "custom",
        minMove: 1,
        formatter: (val) => {
          if (val < 0) return "";
          return this._formatVolume(Math.round(val));
        },
      },
    };
    this.volumeSeries = this.isV5
      ? this.chart.addSeries(LightweightCharts.HistogramSeries, volumeOptions)
      : this.chart.addHistogramSeries(volumeOptions);

    this.chart.priceScale("left").applyOptions({
      visible: true,
      autoScale: true,
      borderColor: "#2b2b43",
      scaleMargins: { top: 0.75, bottom: 0 },
    });

    this._initLegend();
    this._subscribeCrosshair();
    this._subscribeVisibleRange();

    new ResizeObserver(() => {
      this.chart.applyOptions({
        width: this.container.clientWidth,
        height: this.container.clientHeight,
      });
    }).observe(this.container);
  }

  setChartType(type) {
    this.chartType = type;
    const isCandles = type === "candles";
    this.candleSeries.applyOptions({ visible: isCandles });
    this.lineSeries.applyOptions({ visible: !isCandles });
  }

  setTitle(title, customName = "", intervalLabel = "") {
    const parts = [];
    if (title) parts.push(title);
    if (customName) parts.push(`(${customName})`);
    if (intervalLabel) parts.push(`· ${intervalLabel}`);
    this.title = parts.join(" ");
    if (this.lastBar) {
      this._updateLegend(this.lastBar);
    }
  }

  setPriceScaleMode(mode) {
    this.priceScaleMode = mode === "percentage" ? "percentage" : "normal";
    const lwMode =
      this.priceScaleMode === "percentage"
        ? (LightweightCharts.PriceScaleMode?.Percentage ?? 2)
        : (LightweightCharts.PriceScaleMode?.Normal ?? 0);

    this.chart.priceScale("right").applyOptions({ mode: lwMode });
  }

  _pickOverlayColor() {
    const used = new Set(
      Array.from(this.overlays.values()).map((o) => o.color),
    );
    for (const c of this.overlayPalette) {
      if (!used.has(c)) return c;
    }
    return this.overlayPalette[this.overlays.size % this.overlayPalette.length];
  }

  setOverlayData(key, label, candles) {
    let item = this.overlays.get(key);
    if (!item) {
      const color = this._pickOverlayColor();
      const lineOpts = {
        color,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
      };
      const series = this.isV5
        ? this.chart.addSeries(LightweightCharts.LineSeries, lineOpts)
        : this.chart.addLineSeries(lineOpts);

      item = {
        key,
        label: label || key,
        color,
        series,
        barsMap: new Map(),
        lastBar: null,
      };
      this.overlays.set(key, item);
    } else if (label) {
      item.label = label;
    }

    item.barsMap.clear();
    const linePoints = [];
    for (const bar of candles || []) {
      item.barsMap.set(bar.time, bar);
      linePoints.push({ time: bar.time, value: bar.close });
    }
    item.series.setData(linePoints);
    item.lastBar = candles && candles.length > 0 ? candles.at(-1) : null;

    this._renderOverlayLegend(null);
    return item.color;
  }

  updateOverlayBar(key, bar) {
    const item = this.overlays.get(key);
    if (!item || !bar) return;

    item.barsMap.set(bar.time, bar);
    item.series.update({ time: bar.time, value: bar.close });
    if (!item.lastBar || bar.time >= item.lastBar.time) {
      item.lastBar = bar;
      this._renderOverlayLegend(null);
    }
  }

  removeOverlay(key) {
    const item = this.overlays.get(key);
    if (!item) return;

    this.chart.removeSeries(item.series);
    this.overlays.delete(key);
    this._renderOverlayLegend(null);
  }

  clearOverlays() {
    for (const item of this.overlays.values()) {
      this.chart.removeSeries(item.series);
    }
    this.overlays.clear();
    this._renderOverlayLegend(null);
  }

  _initLegend() {
    this.legendWrap = document.createElement("div");
    Object.assign(this.legendWrap.style, {
      position: "absolute",
      top: "10px",
      left: "14px",
      zIndex: "10",
      display: "flex",
      flexDirection: "column",
      gap: "6px",
      pointerEvents: "none",
      maxWidth: "calc(100% - 90px)",
    });

    this.legend = document.createElement("div");
    Object.assign(this.legend.style, {
      fontSize: "13px",
      fontFamily: "monospace, -apple-system, sans-serif",
      backgroundColor: "rgba(30, 34, 45, 0.85)",
      padding: "6px 10px",
      borderRadius: "4px",
      display: "flex",
      flexWrap: "wrap",
      gap: "12px",
      color: "#d1d4dc",
      border: "1px solid rgba(54, 58, 69, 0.7)",
    });

    this.overlayLegend = document.createElement("div");
    Object.assign(this.overlayLegend.style, {
      display: "none",
      flexWrap: "wrap",
      gap: "6px",
      pointerEvents: "auto",
    });

    this.legendWrap.appendChild(this.legend);
    this.legendWrap.appendChild(this.overlayLegend);
    this.container.appendChild(this.legendWrap);
  }

  _renderOverlayLegend(hoverTime = null) {
    if (!this.overlayLegend) return;
    if (this.overlays.size === 0) {
      this.overlayLegend.style.display = "none";
      this.overlayLegend.innerHTML = "";
      return;
    }

    this.overlayLegend.style.display = "flex";
    this.overlayLegend.innerHTML = "";

    for (const item of this.overlays.values()) {
      const bar =
        hoverTime !== null
          ? item.barsMap.get(hoverTime) || item.lastBar
          : item.lastBar;
      const valText = bar ? bar.close : "—";

      const chip = document.createElement("div");
      Object.assign(chip.style, {
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        backgroundColor: "rgba(30, 34, 45, 0.88)",
        border: `1px solid ${item.color}`,
        borderRadius: "4px",
        padding: "3px 8px",
        fontSize: "12px",
        fontFamily: "monospace, -apple-system, sans-serif",
        color: "#d1d4dc",
      });

      chip.innerHTML = `
        <span style="width:8px; height:8px; border-radius:50%; background:${item.color}; display:inline-block;"></span>
        <b style="color:#ffffff;">${item.label}</b>
        <span style="color:${item.color}; font-weight:600;">${valText}</span>
        <span class="ov-del" title="Убрать с графика" style="cursor:pointer; color:#8c919e; margin-left:2px; font-weight:700;">×</span>
      `;

      chip.querySelector(".ov-del").addEventListener("click", (e) => {
        e.stopPropagation();
        if (typeof this.onRemoveOverlay === "function") {
          this.onRemoveOverlay(item.key);
        } else {
          this.removeOverlay(item.key);
        }
      });

      this.overlayLegend.appendChild(chip);
    }
  }

  _subscribeCrosshair() {
    this.chart.subscribeCrosshairMove((param) => {
      if (!param.point || !param.time) {
        if (this.lastBar) this._updateLegend(this.lastBar);
        this._renderOverlayLegend(null);
        return;
      }
      const bar = this.barsMap.get(param.time);
      if (bar) this._updateLegend(bar);
      this._renderOverlayLegend(param.time);
    });
  }

  _subscribeVisibleRange() {
    this.chart
      .timeScale()
      .subscribeVisibleLogicalRangeChange((logicalRange) => {
        if (!logicalRange || this.barsMap.size === 0) return;
        if (
          logicalRange.from < 25 &&
          typeof this.onNeedMoreHistory === "function"
        ) {
          this.onNeedMoreHistory();
        }
      });
  }

  _updateLegend(bar) {
    if (!bar) return;
    const isUp = bar.close >= bar.open;
    const color = isUp ? "#26a69a" : "#ef5350";
    const diffPercent = bar.open
      ? (((bar.close - bar.open) / bar.open) * 100).toFixed(2)
      : "0.00";
    const sign = isUp ? "+" : "";
    const titleHtml = this.title
      ? `<span style="color:#ffffff; font-weight:700; margin-right:4px;">${this.title}</span>`
      : "";

    this.legend.innerHTML = `
      ${titleHtml}
      <span>O: <b style="color:${color}">${bar.open}</b></span>
      <span>H: <b style="color:${color}">${bar.high}</b></span>
      <span>L: <b style="color:${color}">${bar.low}</b></span>
      <span>C: <b style="color:${color}">${bar.close}</b></span>
      <span style="color:${color}">(${sign}${diffPercent}%)</span>
      <span>Vol: <b style="color:#9598a1">${this._formatVolume(bar.volume)}</b></span>
    `;
  }

  _formatVolume(vol) {
    if (!vol) return "0";
    if (vol >= 1e9) return (vol / 1e9).toFixed(2) + "B";
    if (vol >= 1e6) return (vol / 1e6).toFixed(2) + "M";
    if (vol >= 1e3) return (vol / 1e3).toFixed(1) + "K";
    return vol.toString();
  }

  _toVolumePoint(bar) {
    return {
      time: bar.time,
      value: bar.volume || 0,
      color:
        bar.close >= bar.open
          ? "rgba(38, 166, 154, 0.45)"
          : "rgba(239, 83, 80, 0.45)",
    };
  }

  _applyAllSeries(candles) {
    this.barsMap.clear();
    const lineData = [];
    const volumeData = [];

    for (const bar of candles) {
      this.barsMap.set(bar.time, bar);
      lineData.push({ time: bar.time, value: bar.close });
      volumeData.push(this._toVolumePoint(bar));
    }

    this.candleSeries.setData(candles);
    this.lineSeries.setData(lineData);
    this.volumeSeries.setData(volumeData);

    if (candles.length > 0) {
      this.lastBar = candles.at(-1);
    }
  }

  setData(candles) {
    this._applyAllSeries(candles);
    this.chart.priceScale("left").applyOptions({ autoScale: true });
    if (this.lastBar) this._updateLegend(this.lastBar);
    this._renderOverlayLegend(null);
    this.chart.timeScale().fitContent();
  }

  prependData(allCandles, addedCount) {
    if (!allCandles || allCandles.length === 0) return;
    const currentRange = this.chart.timeScale().getVisibleLogicalRange();

    this._applyAllSeries(allCandles);

    if (currentRange && addedCount > 0) {
      this.chart.timeScale().setVisibleLogicalRange({
        from: currentRange.from + addedCount,
        to: currentRange.to + addedCount,
      });
    }
  }

  updateBar(bar) {
    if (!bar) return;
    this.barsMap.set(bar.time, bar);
    this.candleSeries.update(bar);
    this.lineSeries.update({ time: bar.time, value: bar.close });
    this.volumeSeries.update(this._toVolumePoint(bar));

    if (!this.lastBar || bar.time >= this.lastBar.time) {
      this.lastBar = bar;
      this._updateLegend(bar);
    }
  }
}
