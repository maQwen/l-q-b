class MarketRepository {
  constructor(cache) {
    this.cache = cache;
    this.providers = {
      moex_shares: new MoexDataProvider("TQBR", "shares", "stock"),
      moex_index: new MoexDataProvider("SNDX", "index", "stock"),
      file: new FileDataProvider(),
    };
    this.providers.formula = new FormulaDataProvider(
      this.providers,
      this.cache,
      this,
    );
  }

  isFormula(tickerStr) {
    return /[+\-*/()]/.test(tickerStr);
  }

  resolveProviderKey(requestedKey, ticker) {
    return this.isFormula(ticker) ? "formula" : requestedKey;
  }

  // Определяет базовый интервал MOEX для хранения в кэше и шаг агрегации
  getIntervalConfig(interval) {
    const iv = String(interval);
    const map = {
      1: { baseInterval: "1", isAggregated: false, stepSec: 60 },
      5: { baseInterval: "1", isAggregated: true, stepSec: 300 },
      10: { baseInterval: "10", isAggregated: false, stepSec: 600 },
      15: { baseInterval: "1", isAggregated: true, stepSec: 900 },
      30: { baseInterval: "10", isAggregated: true, stepSec: 1800 },
      60: { baseInterval: "60", isAggregated: false, stepSec: 3600 },
      240: { baseInterval: "60", isAggregated: true, stepSec: 14400 },
      24: { baseInterval: "24", isAggregated: false, stepSec: 86400 },
    };
    return map[iv] || { baseInterval: iv, isAggregated: false, stepSec: 60 };
  }

  // Склейка мелких свечей в более крупный таймфрейм
  resampleCandles(candles, targetInterval) {
    const cfg = this.getIntervalConfig(targetInterval);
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

  // Загрузка полной истории с умной дозагрузкой хвоста из кэша
  async loadSeries(
    { sourceKey, ticker, interval },
    onStatus = null,
    signal = null,
  ) {
    const providerKey = this.resolveProviderKey(sourceKey, ticker);
    const provider = this.providers[providerKey];
    const { baseInterval } = this.getIntervalConfig(interval);

    const storageKey = `${providerKey}_${ticker}_${baseInterval}`;
    const activeKey = `${providerKey}_${ticker}_${interval}`;

    const daysBack = this.getDefaultDaysBack(interval);
    const requestedFromDate = new Date(Date.now() - daysBack * 86400000)
      .toISOString()
      .slice(0, 10);

    const cachedData = await this.cache.get(
      storageKey,
      baseInterval,
      requestedFromDate,
    );
    let fetchFromDate = requestedFromDate;

    if (cachedData.length > 0) {
      const firstDate = this.extractDateStr(cachedData.at(0).time);
      const lastDate = this.extractDateStr(cachedData.at(-1).time);

      if (firstDate <= requestedFromDate) {
        fetchFromDate = lastDate;
        if (onStatus)
          onStatus(
            `Из кэша: ${cachedData.length} базовых свечей. Догрузка с ${fetchFromDate}...`,
          );
      } else {
        if (onStatus) onStatus(`Догрузка истории с ${requestedFromDate}...`);
      }
    } else {
      if (onStatus)
        onStatus(`Загрузка ${ticker} (${provider.name}) с ${fetchFromDate}...`);
    }

    const newCandles = await provider.fetchCandles(
      { ticker, fromDate: fetchFromDate, interval: baseInterval },
      (count) => {
        if (onStatus)
          onStatus(`Загрузка ${ticker}: получено ${count} свечей...`);
      },
      signal,
    );

    const mergedBase = this.cache.merge(cachedData, newCandles);
    if (mergedBase.length > 0) {
      await this.cache.set(storageKey, baseInterval, mergedBase);
    }

    const finalData = this.resampleCandles(mergedBase, interval);
    return {
      finalData,
      cachedCount: cachedData.length,
      cacheKey: activeKey,
      providerKey,
    };
  }

  // Быстрая фоновая подгрузка последних 50 базовых свечей
  async fetchRecentTail({ sourceKey, ticker, interval }) {
    const providerKey = this.resolveProviderKey(sourceKey, ticker);
    const provider = this.providers[providerKey];
    const { baseInterval } = this.getIntervalConfig(interval);

    const storageKey = `${providerKey}_${ticker}_${baseInterval}`;
    const activeKey = `${providerKey}_${ticker}_${interval}`;

    const todayStr = new Date().toISOString().slice(0, 10);
    const cachedToday = await this.cache.get(
      storageKey,
      baseInterval,
      todayStr,
    );
    const fromDate =
      cachedToday.length > 0
        ? this.extractDateStr(cachedToday.at(-1).time)
        : todayStr;

    const freshBase = await provider.fetchCandles({
      ticker,
      fromDate,
      interval: baseInterval,
      reverse: true,
      limitTotal: 50,
    });

    let mergedBaseToday = cachedToday;
    if (freshBase.length > 0) {
      mergedBaseToday = this.cache.merge(cachedToday, freshBase);
      await this.cache.set(storageKey, baseInterval, mergedBaseToday);
    }

    const mergedToday = this.resampleCandles(mergedBaseToday, interval);
    return { mergedToday, freshCandles: freshBase, cacheKey: activeKey };
  }

  // Ленивая подгрузка ранней истории влево
  async loadOlderHistory({
    sourceKey,
    ticker,
    interval,
    earliestTime,
    currentCandles,
  }) {
    const providerKey = this.resolveProviderKey(sourceKey, ticker);
    const provider = this.providers[providerKey];
    const { baseInterval } = this.getIntervalConfig(interval);
    const storageKey = `${providerKey}_${ticker}_${baseInterval}`;

    const earliestDateStr = this.extractDateStr(earliestTime);
    const earliestMs = Date.parse(earliestDateStr + "T00:00:00Z");
    const stepDays = this.getHistoryStepDays(interval);
    const newFromDate = new Date(earliestMs - stepDays * 86400000)
      .toISOString()
      .slice(0, 10);

    // Проверяем наличие базовых свечей в кэше на более ранний период
    const cachedBase = await this.cache.get(
      storageKey,
      baseInterval,
      newFromDate,
    );
    let resampledCached = this.resampleCandles(cachedBase, interval);
    let combined = this.cache.merge(resampledCached, currentCandles);

    if (combined.length === currentCandles.length) {
      const fetchedBase = await provider.fetchCandles({
        ticker,
        fromDate: newFromDate,
        tillDate: earliestDateStr,
        interval: baseInterval,
      });

      if (fetchedBase.length > 0) {
        await this.cache.set(storageKey, baseInterval, fetchedBase);
        // Склеиваем с полным срезом кэша с newFromDate, чтобы на стыке дней не рвались свечи
        const fullBaseSlice = this.cache.merge(cachedBase, fetchedBase);
        const resampledFetched = this.resampleCandles(fullBaseSlice, interval);
        combined = this.cache.merge(resampledFetched, currentCandles);
      }
    }

    return {
      combined,
      addedCount: combined.length - currentCandles.length,
      newFromDate,
      earliestDateStr,
    };
  }
}
