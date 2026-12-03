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
    this.title = "";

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

    const isV5 =
      typeof this.chart.addSeries === "function" &&
      LightweightCharts.CandlestickSeries;

    const candleOptions = {
      upColor: "#26a69a",
      downColor: "#ef5350",
      borderVisible: false,
      wickUpColor: "#26a69a",
      wickDownColor: "#ef5350",
    };

    this.candleSeries = isV5
      ? this.chart.addSeries(LightweightCharts.CandlestickSeries, candleOptions)
      : this.chart.addCandlestickSeries(candleOptions);

    this.lineSeries = isV5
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
    this.volumeSeries = isV5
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

  setTitle(title) {
    this.title = title || "";
    if (this.lastBar) {
      this._updateLegend(this.lastBar);
    }
  }

  _initLegend() {
    this.legend = document.createElement("div");
    Object.assign(this.legend.style, {
      position: "absolute",
      top: "10px",
      left: "14px",
      zIndex: "10",
      fontSize: "13px",
      fontFamily: "monospace, -apple-system, sans-serif",
      backgroundColor: "rgba(30, 34, 45, 0.82)",
      padding: "6px 10px",
      borderRadius: "4px",
      pointerEvents: "none",
      display: "flex",
      flexWrap: "wrap",
      gap: "12px",
      color: "#d1d4dc",
      border: "1px solid rgba(54, 58, 69, 0.7)",
    });
    this.container.appendChild(this.legend);
  }

  _subscribeCrosshair() {
    this.chart.subscribeCrosshairMove((param) => {
      if (!param.point || !param.time) {
        if (this.lastBar) this._updateLegend(this.lastBar);
        return;
      }
      const bar = this.barsMap.get(param.time);
      if (bar) this._updateLegend(bar);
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
      this.lastBar = candles[candles.length - 1];
    }
  }

  setData(candles) {
    this._applyAllSeries(candles);
    this.chart.priceScale("left").applyOptions({ autoScale: true });
    if (this.lastBar) this._updateLegend(this.lastBar);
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
