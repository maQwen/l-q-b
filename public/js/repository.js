class MarketRepository {
  constructor() {
    this.providers = {
      file: new BackendDataProvider("FILE", "Локальный файл", null, {
        key: "file",
        title: "Локальный файл",
        badge: "FILE",
      }),
      fileParser: new FileDataProvider(null),
    };
    this.providers.formula = new FormulaDataProvider(this.providers, this);

    this.availableSources = [];
    this.isOfflineStale = false;

    // Регистрируем дефолтный набор до завершения запроса /api/providers
    this._registerDefaultSources();
  }

  _registerDefaultSources() {
    const defaults = [
      {
        id: "TQBR",
        key: "moex_shares",
        title: "MOEX Акции (TQBR)",
        badge: "",
        providerName: "MOEX",
        nativeIntervals: ["1", "10", "60", "24"],
      },
      {
        id: "SNDX",
        key: "moex_index",
        title: "MOEX Индексы (SNDX)",
        badge: "IDX",
        providerName: "MOEX",
        nativeIntervals: ["1", "10", "60", "24"],
      },
    ];
    this._applySourceConfigs(defaults);
  }

  _applySourceConfigs(configs) {
    this.availableSources = configs;
    for (const cfg of configs) {
      this.providers[cfg.key] = new BackendDataProvider(
        cfg.id,
        cfg.providerName || cfg.id,
        cfg.nativeIntervals,
        cfg,
      );
    }
    this.providers.formula = new FormulaDataProvider(this.providers, this);
  }

  // Загружает актуальный список источников и их нативных таймфреймов с сервера
  async initProviders() {
    try {
      const response = await fetch("/api/providers");
      if (!response.ok) return this.availableSources;

      const json = await response.json();
      const providers = Array.isArray(json.providers) ? json.providers : [];
      const configs = [];

      for (const prov of providers) {
        const nativeIntervals = Array.isArray(prov.nativeIntervals)
          ? prov.nativeIntervals.map((iv) =>
              BackendDataProvider.fromApiInterval(iv),
            )
          : ["1", "10", "60", "24"];

        for (const src of prov.sources || []) {
          const id = typeof src === "string" ? src : src.id;
          const key = typeof src === "string" ? id.toLowerCase() : src.key;
          const title = typeof src === "string" ? id : src.title || id;
          const badge = typeof src === "string" ? "" : src.badge || "";

          configs.push({
            id,
            key,
            title,
            badge,
            providerName: prov.name || prov.id,
            nativeIntervals,
          });
        }
      }

      if (configs.length > 0) {
        this._applySourceConfigs(configs);
      }
    } catch (_) {
      // При старте в офлайне оставляем дефолтный набор источников
    }
    return this.availableSources;
  }

  getSourceMeta(sourceKey) {
    if (sourceKey === "formula") {
      return { key: "formula", title: "Расчётная формула (ƒx)", badge: "ƒx" };
    }
    if (sourceKey === "file") {
      return { key: "file", title: "Локальный файл", badge: "FILE" };
    }
    return (
      this.availableSources.find((s) => s.key === sourceKey) || {
        key: sourceKey,
        title: sourceKey,
        badge: "",
      }
    );
  }

  isFormula(tickerStr) {
    return FormulaDataProvider.isFormula(tickerStr);
  }

  resolveProviderKey(requestedKey, ticker) {
    return this.isFormula(ticker) ? "formula" : requestedKey;
  }

  getIntervalConfig(interval, provider = null) {
    if (provider && typeof provider.getIntervalConfig === "function") {
      return provider.getIntervalConfig(interval);
    }
    return new BaseDataProvider("DEFAULT").getIntervalConfig(interval);
  }

  resampleCandles(candles, targetInterval, provider = null) {
    const cfg = this.getIntervalConfig(targetInterval, provider);
    if (!cfg.isAggregated || !candles || candles.length === 0) {
      return candles;
    }

    const step = cfg.stepSec;
    const result = [];
    let currentBucket = null;

    for (const bar of candles) {
      if (typeof bar.time !== "number") continue;
      const bucketTime = Math.floor(bar.time / step) * step;

      if (!currentBucket || currentBucket.time !== bucketTime) {
        if (currentBucket) result.push(currentBucket);
        currentBucket = {
          time: bucketTime,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume || 0,
        };
      } else {
        if (bar.high > currentBucket.high) currentBucket.high = bar.high;
        if (bar.low < currentBucket.low) currentBucket.low = bar.low;
        currentBucket.close = bar.close;
        currentBucket.volume += bar.volume || 0;
      }
    }

    if (currentBucket) result.push(currentBucket);
    return result;
  }

  mergeBars(existing, incoming) {
    if (!existing || existing.length === 0) return incoming || [];
    if (!incoming || incoming.length === 0) return existing;

    const map = new Map();
    for (const bar of existing) map.set(bar.time, bar);
    for (const bar of incoming) map.set(bar.time, bar);

    return Array.from(map.values()).sort((a, b) =>
      a.time < b.time ? -1 : a.time > b.time ? 1 : 0,
    );
  }

  getDefaultDaysBack(interval) {
    const iv = String(interval);
    if (iv === "1") return 3;
    if (iv === "5") return 4;
    if (iv === "15") return 5;
    if (iv === "10") return 14;
    if (iv === "30") return 21;
    if (iv === "60") return 60;
    if (iv === "240") return 120;
    return 365;
  }

  getHistoryStepDays(interval) {
    const iv = String(interval);
    if (iv === "1" || iv === "5" || iv === "15") return 5;
    if (iv === "10" || iv === "30") return 14;
    if (iv === "60" || iv === "240") return 60;
    return 365;
  }

  extractDateStr(timeVal) {
    return typeof timeVal === "string"
      ? timeVal
      : new Date(timeVal * 1000).toISOString().slice(0, 10);
  }

  async fetchSingleTickerSeries(
    {
      candidateKeys,
      ticker,
      fromDate,
      tillDate = null,
      interval,
      reverse = false,
      limitTotal = null,
    },
    onStatus = null,
    signal = null,
  ) {
    for (const sourceKey of candidateKeys) {
      const provider = this.providers[sourceKey];
      if (!provider) continue;
      const { baseInterval } = this.getIntervalConfig(interval, provider);

      if (onStatus) {
        onStatus(`Загрузка ${ticker} (${provider.name}) с ${fromDate}...`);
      }

      const fetchedBase = await provider.fetchCandles(
        {
          ticker,
          fromDate,
          tillDate,
          interval: baseInterval,
          reverse,
          limitTotal,
        },
        (count) => {
          if (onStatus) {
            onStatus(`Загрузка ${ticker}: получено ${count} свечей...`);
          }
        },
        signal,
      );

      this.isOfflineStale = Boolean(provider.lastStale);

      if (fetchedBase.length > 0) {
        return {
          bars: this.resampleCandles(fetchedBase, interval, provider),
          cachedCount: 0,
          sourceKey,
        };
      }
    }

    return { bars: [], cachedCount: 0, sourceKey: candidateKeys.at(0) };
  }

  async loadSeries(
    { sourceKey, ticker, interval },
    onStatus = null,
    signal = null,
  ) {
    const providerKey = this.resolveProviderKey(sourceKey, ticker);
    const activeKey = `${providerKey}_${ticker}_${interval}`;
    const daysBack = this.getDefaultDaysBack(interval);
    const requestedFromDate = new Date(Date.now() - daysBack * 86400000)
      .toISOString()
      .slice(0, 10);

    if (providerKey === "formula") {
      const finalData = await this.providers.formula.fetchCandles(
        { ticker, fromDate: requestedFromDate, interval },
        (msg) => {
          if (onStatus) onStatus(`Формула: ${msg}...`);
        },
        signal,
      );
      return { finalData, cachedCount: 0, cacheKey: activeKey, providerKey };
    }

    const { bars, cachedCount } = await this.fetchSingleTickerSeries(
      {
        candidateKeys: [providerKey],
        ticker,
        fromDate: requestedFromDate,
        interval,
      },
      onStatus,
      signal,
    );

    return { finalData: bars, cachedCount, cacheKey: activeKey, providerKey };
  }

  async fetchRecentTail({ sourceKey, ticker, interval }) {
    const providerKey = this.resolveProviderKey(sourceKey, ticker);
    const provider = this.providers[providerKey];
    const { baseInterval } = this.getIntervalConfig(interval, provider);
    const activeKey = `${providerKey}_${ticker}_${interval}`;
    const todayStr = new Date().toISOString().slice(0, 10);

    const freshBase = await provider.fetchCandles({
      ticker,
      fromDate: todayStr,
      interval: baseInterval,
      reverse: true,
      limitTotal: 50,
    });

    this.isOfflineStale = Boolean(provider.lastStale);
    const mergedToday = this.resampleCandles(freshBase, interval, provider);
    return { mergedToday, freshCandles: freshBase, cacheKey: activeKey };
  }

  async loadOlderHistory({
    sourceKey,
    ticker,
    interval,
    earliestTime,
    currentCandles,
  }) {
    const providerKey = this.resolveProviderKey(sourceKey, ticker);
    const provider = this.providers[providerKey];
    const { baseInterval } = this.getIntervalConfig(interval, provider);

    const earliestDateStr = this.extractDateStr(earliestTime);
    const earliestMs = Date.parse(earliestDateStr + "T00:00:00Z");
    const stepDays = this.getHistoryStepDays(interval);
    const newFromDate = new Date(earliestMs - stepDays * 86400000)
      .toISOString()
      .slice(0, 10);

    const fetchedBase = await provider.fetchCandles({
      ticker,
      fromDate: newFromDate,
      tillDate: earliestDateStr,
      interval: baseInterval,
      mode: "older",
    });

    this.isOfflineStale = Boolean(provider.lastStale);
    const resampledFetched = this.resampleCandles(
      fetchedBase,
      interval,
      provider,
    );
    const combined = this.mergeBars(resampledFetched, currentCandles);

    return {
      combined,
      addedCount: combined.length - currentCandles.length,
      newFromDate,
      earliestDateStr,
    };
  }

  // Чтение уже сохранённых свечей из файла на сервере (для подсказки в модалке)
  async getFileCandles(ticker, interval) {
    try {
      return await this.providers.file.fetchCandles({
        ticker,
        fromDate: "1970-01-01",
        interval,
        mode: "history",
      });
    } catch (_) {
      return [];
    }
  }

  // Сохранение распарсенных из файла свечей в SQLite на сервере
  async importFileCandles(ticker, interval, candles) {
    const apiInterval = this.providers.file.toApiInterval(interval);
    const response = await fetch("/api/candles/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticker, interval: apiInterval, candles }),
    });
    if (!response.ok) {
      throw new Error(`Ошибка импорта файла HTTP ${response.status}`);
    }
    return await response.json();
  }

  async clearCache() {
    const response = await fetch("/api/cache/clear", { method: "POST" });
    if (!response.ok) {
      throw new Error(`Ошибка очистки кэша HTTP ${response.status}`);
    }
  }
}
