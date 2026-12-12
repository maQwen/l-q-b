class FormulaDataProvider extends BaseDataProvider {
  constructor(providersMap, repository) {
    super("FORMULA");
    this.providersMap = providersMap;
    this.repo = repository;

    // Обратная совместимость для исторических префиксов
    this.staticAliases = {
      MOEX: "moex_shares",
      SHARES: "moex_shares",
      IDX: "moex_index",
      INDEX: "moex_index",
      FILE: "file",
      CSV: "file",
    };
  }

  static isFormula(tickerStr) {
    return typeof tickerStr === "string" && /[+\-*/()]/.test(tickerStr);
  }

  extractTokens(formula) {
    const matches = formula.toUpperCase().match(/[A-Z][A-Z0-9_:-]*/g) || [];
    return Array.from(new Set(matches));
  }

  extractTickers(formula) {
    return this.extractTokens(formula);
  }

  _resolvePrefix(prefix) {
    const up = prefix.toUpperCase();
    const low = prefix.toLowerCase();

    // 1. Поиск среди динамически загруженных источников бэкенда (по id, badge или key)
    const sources = (this.repo && this.repo.availableSources) || [];
    const matched = sources.find(
      (s) =>
        String(s.id || "").toUpperCase() === up ||
        String(s.badge || "").toUpperCase() === up ||
        String(s.key || "").toLowerCase() === low,
    );
    if (matched) return matched.key;

    // 2. Статические алиасы обратной совместимости (MOEX, IDX, FILE, CSV)
    if (this.staticAliases[up]) {
      return this.staticAliases[up];
    }

    // 3. Прямое совпадение с ключом зарегистрированного провайдера
    if (this.providersMap && this.providersMap[low]) {
      return low;
    }

    return low;
  }

  _getDefaultCandidateKeys() {
    const sources = (this.repo && this.repo.availableSources) || [];
    const keys = sources.map((s) => s.key);
    if (keys.length === 0) {
      keys.push("moex_shares", "moex_index");
    }
    if (!keys.includes("file")) {
      keys.push("file");
    }
    return keys;
  }

  parseToken(rawToken) {
    const upper = rawToken.toUpperCase();

    if (upper.includes(":")) {
      const colonIdx = upper.indexOf(":");
      const prefix = upper.slice(0, colonIdx);
      const symbol = upper.slice(colonIdx + 1);
      const mappedKey = this._resolvePrefix(prefix);
      return { rawToken: upper, symbol, candidateKeys: [mappedKey] };
    }

    return {
      rawToken: upper,
      symbol: upper,
      candidateKeys: this._getDefaultCandidateKeys(),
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
    } catch (_) {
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
