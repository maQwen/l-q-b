class FormulaDataProvider extends BaseDataProvider {
  constructor(providersMap, repository) {
    super("FORMULA");
    this.providersMap = providersMap;
    this.repo = repository;

    this.prefixAliases = {
      MOEX: "moex_shares",
      TQBR: "moex_shares",
      SHARES: "moex_shares",
      IDX: "moex_index",
      INDEX: "moex_index",
      SNDX: "moex_index",
      FILE: "file",
      CSV: "file",
    };
  }

  extractTokens(formula) {
    const matches = formula.toUpperCase().match(/[A-Z][A-Z0-9_:-]*/g) || [];
    return Array.from(new Set(matches));
  }

  extractTickers(formula) {
    return this.extractTokens(formula);
  }

  parseToken(rawToken) {
    const upper = rawToken.toUpperCase();

    if (upper.includes(":")) {
      const [prefix, symbol] = upper.split(":");
      const mappedKey = this.prefixAliases[prefix] || prefix.toLowerCase();
      return { rawToken: upper, symbol, candidateKeys: [mappedKey] };
    }

    return {
      rawToken: upper,
      symbol: upper,
      candidateKeys: ["moex_shares", "moex_index"],
    };
  }

  evaluateExpression(formula, valuesObj) {
    let expr = formula.toUpperCase();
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

  async fetchCandles(params, onProgress = null, signal = null) {
    const formula = params.ticker.trim().toUpperCase();
    const rawTokens = this.extractTokens(formula);

    if (rawTokens.length === 0) {
      throw new Error("В формуле не найдены тикеры.");
    }

    const parsedTokens = rawTokens.map((t) => this.parseToken(t));
    if (onProgress) onProgress(`расчёт ${formula} (${rawTokens.join(", ")})`);

    const responses = await Promise.all(
      parsedTokens.map((pt) =>
        this.repo.fetchSingleTickerSeries(
          {
            candidateKeys: pt.candidateKeys,
            ticker: pt.symbol,
            fromDate: params.fromDate,
            tillDate: params.tillDate || null,
            interval: params.interval,
            reverse: params.reverse || false,
            limitTotal: params.limitTotal || null,
          },
          null,
          signal,
        ),
      ),
    );

    const seriesList = responses.map((r) => r.bars);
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
