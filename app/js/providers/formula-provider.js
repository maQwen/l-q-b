// Провайдер расчётных формул (поддерживает префиксы MOEX:SBER, IDX:IMOEX, CRYPTO:BTCUSDT, US:SPX и автоопределение)
class FormulaDataProvider extends BaseDataProvider {
  constructor(providersMap, cache, repository = null) {
    super("FORMULA");
    this.providersMap = providersMap;
    this.cache = cache;
    this.repo = repository;

    this.prefixAliases = {
      MOEX: "moex_shares",
      TQBR: "moex_shares",
      SHARES: "moex_shares",
      IDX: "moex_index",
      INDEX: "moex_index",
      SNDX: "moex_index",
      CRYPTO: "crypto",
      BINANCE: "crypto",
      US: "us_market",
      SP: "us_market",
    };
  }

  // Извлекает уникальные токены из формулы (например, ['MOEX:SBER', 'IDX:IMOEX', 'TATNP'])
  extractTokens(formula) {
    const matches = formula.toUpperCase().match(/[A-Z][A-Z0-9_:-]*/g) || [];
    return Array.from(new Set(matches));
  }

  // Оставляем алиас extractTickers для обратной совместимости
  extractTickers(formula) {
    return this.extractTokens(formula);
  }

  // Разбирает токен ('IDX:IMOEX' или 'BTCUSDT') в { candidateKeys, symbol, rawToken }
  parseToken(rawToken) {
    const upper = rawToken.toUpperCase();

    // 1. Если указан явный префикс через двоеточие (напр. IDX:IMOEX или CRYPTO:BTCUSDT)
    if (upper.includes(":")) {
      const [prefix, symbol] = upper.split(":");
      const mappedKey = this.prefixAliases[prefix] || prefix.toLowerCase();
      return {
        rawToken: upper,
        symbol,
        candidateKeys: [mappedKey],
      };
    }

    // 2. Автоопределение по эвристикам, если префикс не указан
    if (
      upper.endsWith("USDT") ||
      upper.endsWith("BUSD") ||
      upper.endsWith("USDC")
    ) {
      return { rawToken: upper, symbol: upper, candidateKeys: ["crypto"] };
    }

    if (["SPX", "SPY", "NDX", "QQQ", "DJI"].includes(upper)) {
      return { rawToken: upper, symbol: upper, candidateKeys: ["us_market"] };
    }

    // По умолчанию ищем в секциях Мосбиржи (сначала акции, затем индексы)
    return {
      rawToken: upper,
      symbol: upper,
      candidateKeys: ["moex_shares", "moex_index"],
    };
  }

  // Вычисляет математическое выражение с подстановкой значений по токенам
  evaluateExpression(formula, valuesObj) {
    let expr = formula.toUpperCase();
    // Сортируем токены по убыванию длины, чтобы MOEX:TATNP заменился раньше, чем TATN
    const tokens = Object.keys(valuesObj).sort((a, b) => b.length - a.length);

    for (const token of tokens) {
      const val = valuesObj[token];
      if (val === null || val === undefined || isNaN(val)) return null;
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(
        `(?<![A-Z0-9_:-])${escaped}(?![A-Z0-9_:-])`,
        "g",
      );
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

  async _fetchTokenSeries(
    parsedToken,
    { fromDate, tillDate, interval, reverse, limitTotal },
    signal,
  ) {
    const { symbol, candidateKeys } = parsedToken;
    const baseInterval = this.repo
      ? this.repo.getIntervalConfig(interval).baseInterval
      : interval;
    const finalize = (bars) =>
      this.repo ? this.repo.resampleCandles(bars, interval) : bars;

    for (const sourceKey of candidateKeys) {
      const provider = this.providersMap[sourceKey];
      if (!provider) continue;

      const cacheKey = `${sourceKey}_${symbol}_${baseInterval}`;
      const cached = reverse
        ? []
        : await this.cache.get(cacheKey, baseInterval, fromDate);

      if (!reverse && !tillDate && cached.length > 0) {
        const firstItem = cached.at(0);
        const lastItem = cached.at(-1);

        const firstDate =
          typeof firstItem.time === "string"
            ? firstItem.time
            : new Date(firstItem.time * 1000).toISOString().slice(0, 10);

        if (firstDate <= fromDate) {
          const lastDate =
            typeof lastItem.time === "string"
              ? lastItem.time
              : new Date(lastItem.time * 1000).toISOString().slice(0, 10);

          const tail = await provider.fetchCandles(
            { ticker: symbol, fromDate: lastDate, interval: baseInterval },
            null,
            signal,
          );
          const merged = this.cache.merge(cached, tail);
          await this.cache.set(cacheKey, baseInterval, merged);
          return finalize(merged);
        }
      }

      const fetched = await provider.fetchCandles(
        {
          ticker: symbol,
          fromDate,
          tillDate,
          interval: baseInterval,
          reverse,
          limitTotal,
        },
        null,
        signal,
      );

      if (fetched.length > 0) {
        if (!reverse) {
          const merged = this.cache.merge(cached, fetched);
          await this.cache.set(cacheKey, baseInterval, merged);
          return finalize(merged);
        }
        return finalize(fetched);
      }
    }

    return [];
  }

  async fetchCandles(params, onProgress = null, signal = null) {
    const formula = params.ticker.trim().toUpperCase();
    const rawTokens = this.extractTokens(formula);

    if (rawTokens.length === 0) {
      throw new Error("В формуле не найдены тикеры.");
    }

    const parsedTokens = rawTokens.map((t) => this.parseToken(t));
    if (onProgress) onProgress(`расчёт ${formula} (${rawTokens.join(", ")})`);

    const seriesList = await Promise.all(
      parsedTokens.map((pt) => this._fetchTokenSeries(pt, params, signal)),
    );

    const mapsByToken = {};
    parsedTokens.forEach((pt, idx) => {
      const m = new Map();
      for (const bar of seriesList.at(idx)) {
        m.set(bar.time, bar);
      }
      mapsByToken[pt.rawToken] = m;
    });

    const baseSeries = seriesList.at(0) || [];
    const result = [];

    for (const baseBar of baseSeries) {
      const time = baseBar.time;
      const openVals = {};
      const highVals = {};
      const lowVals = {};
      const closeVals = {};
      let hasAll = true;

      for (const pt of parsedTokens) {
        const bar = mapsByToken[pt.rawToken].get(time);
        if (!bar) {
          hasAll = false;
          break;
        }
        openVals[pt.rawToken] = bar.open;
        highVals[pt.rawToken] = bar.high;
        lowVals[pt.rawToken] = bar.low;
        closeVals[pt.rawToken] = bar.close;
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
