// Провайдер расчётных формул (например, TATNP/TATN, LKOH/IMOEX, SBER - 1.05*SBERP)
class FormulaDataProvider extends BaseDataProvider {
  constructor(providersMap, cache) {
    super("FORMULA");
    this.providersMap = providersMap;
    this.cache = cache;
  }

  extractTickers(formula) {
    const matches = formula.toUpperCase().match(/[A-Z][A-Z0-9_-]*/g) || [];
    return Array.from(new Set(matches));
  }

  evaluateExpression(formula, valuesObj) {
    let expr = formula.toUpperCase();
    const tickers = Object.keys(valuesObj).sort((a, b) => b.length - a.length);

    for (const t of tickers) {
      const val = valuesObj[t];
      if (val === null || val === undefined || isNaN(val)) return null;
      const regex = new RegExp(`\\b${t}\\b`, "g");
      expr = expr.replace(regex, `(${val})`);
    }

    if (!/^[0-9+\-*/().\s]+$/.test(expr)) {
      throw new Error(`Недопустимые символы в формуле: ${formula}`);
    }

    try {
      const res = Function(`"use strict"; return (${expr});`)();
      return typeof res === "number" && isFinite(res) ? res : null;
    } catch (e) {
      return null;
    }
  }

  async _fetchSingleTickerSeries(
    ticker,
    { fromDate, tillDate, interval, reverse, limitTotal },
    signal,
  ) {
    const candidateKeys = ["moex_shares", "moex_index"];

    for (const sourceKey of candidateKeys) {
      const provider = this.providersMap[sourceKey];
      if (!provider) continue;

      const cacheKey = `${sourceKey}_${ticker}_${interval}`;
      const cached = reverse
        ? []
        : await this.cache.get(cacheKey, interval, fromDate);

      if (!reverse && !tillDate && cached.length > 0) {
        const firstDate =
          typeof cached[0].time === "string"
            ? cached[0].time
            : new Date(cached[0].time * 1000).toISOString().slice(0, 10);

        if (firstDate <= fromDate) {
          const lastDate =
            typeof cached[cached.length - 1].time === "string"
              ? cached[cached.length - 1].time
              : new Date(cached[cached.length - 1].time * 1000)
                  .toISOString()
                  .slice(0, 10);

          const tail = await provider.fetchCandles(
            { ticker, fromDate: lastDate, interval },
            null,
            signal,
          );
          const merged = this.cache.merge(cached, tail);
          await this.cache.set(cacheKey, interval, merged);
          return merged;
        }
      }

      const fetched = await provider.fetchCandles(
        { ticker, fromDate, tillDate, interval, reverse, limitTotal },
        null,
        signal,
      );

      if (fetched.length > 0) {
        if (!reverse) {
          const merged = this.cache.merge(cached, fetched);
          await this.cache.set(cacheKey, interval, merged);
          return merged;
        }
        return fetched;
      }
    }

    return [];
  }

  async fetchCandles(params, onProgress = null, signal = null) {
    const formula = params.ticker.trim().toUpperCase();
    const tickers = this.extractTickers(formula);

    if (tickers.length === 0) {
      throw new Error("В формуле не найдены тикеры.");
    }

    if (onProgress) onProgress(`расчёт ${formula} (${tickers.join(", ")})`);

    const seriesList = await Promise.all(
      tickers.map((t) => this._fetchSingleTickerSeries(t, params, signal)),
    );

    const mapsByTicker = {};
    tickers.forEach((t, idx) => {
      const m = new Map();
      for (const bar of seriesList[idx]) {
        m.set(bar.time, bar);
      }
      mapsByTicker[t] = m;
    });

    const baseSeries = seriesList[0] || [];
    const result = [];

    for (const baseBar of baseSeries) {
      const time = baseBar.time;
      const openVals = {};
      const highVals = {};
      const lowVals = {};
      const closeVals = {};
      let hasAll = true;

      for (const t of tickers) {
        const bar = mapsByTicker[t].get(time);
        if (!bar) {
          hasAll = false;
          break;
        }
        openVals[t] = bar.open;
        highVals[t] = bar.high;
        lowVals[t] = bar.low;
        closeVals[t] = bar.close;
      }

      if (!hasAll) continue;

      const c = this.evaluateExpression(formula, closeVals);
      if (c === null) continue;

      const o = this.evaluateExpression(formula, openVals) ?? c;
      const hRaw = this.evaluateExpression(formula, highVals) ?? c;
      const lRaw = this.evaluateExpression(formula, lowVals) ?? c;

      const high = Math.max(o, c, hRaw, lRaw);
      const low = Math.min(o, c, hRaw, lRaw);

      result.push({
        time,
        open: Number(o.toFixed(6)),
        high: Number(high.toFixed(6)),
        low: Number(low.toFixed(6)),
        close: Number(c.toFixed(6)),
        volume: 0,
      });
    }

    return result;
  }
}
