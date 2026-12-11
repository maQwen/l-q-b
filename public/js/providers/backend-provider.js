// Провайдер локального бэкенда (/api/candles, /api/quotes)
class BackendDataProvider extends BaseDataProvider {
  constructor(
    source = "TQBR",
    name = "MOEX",
    nativeIntervals = ["1", "10", "60", "24"],
    meta = {},
  ) {
    super(name, nativeIntervals);
    this.source = source.toUpperCase();
    this.meta = meta;
    this.lastStale = false;
  }

  // Маппинг кодов фронтенда ('1', '10', '60', '24') в API-строки ('M1', 'M10', 'H1', 'D1')
  toApiInterval(iv) {
    const map = {
      1: "M1",
      5: "M5",
      10: "M10",
      15: "M15",
      30: "M30",
      60: "H1",
      240: "H4",
      24: "D1",
    };
    return map[String(iv)] || String(iv);
  }

  // Обратный маппинг строк API ('M1', 'M10', 'H1', 'D1') в коды фронтенда ('1', '10', '60', '24')
  static fromApiInterval(apiIv) {
    const map = {
      M1: "1",
      M5: "5",
      M10: "10",
      M15: "15",
      M30: "30",
      H1: "60",
      H4: "240",
      D1: "24",
    };
    const norm = String(apiIv).trim().toUpperCase();
    return map[norm] || norm;
  }

  dateStrToUnix(dateStr, endOfDay = false) {
    if (!dateStr) return 0;
    const suffix = endOfDay ? "T23:59:59Z" : "T00:00:00Z";
    const ms = Date.parse(dateStr.slice(0, 10) + suffix);
    return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
  }

  async fetchCandles(
    {
      ticker,
      fromDate,
      tillDate = null,
      interval,
      reverse = false,
      mode = null,
    },
    onProgress = null,
    signal = null,
  ) {
    const apiInterval = this.toApiInterval(interval);
    const reqMode = mode || (reverse ? "tail" : tillDate ? "older" : "history");

    const params = new URLSearchParams({
      source: this.source,
      ticker: ticker.trim().toUpperCase(),
      interval: apiInterval,
      mode: reqMode,
    });

    const fromTs = this.dateStrToUnix(fromDate, false);
    const tillTs = tillDate
      ? this.dateStrToUnix(tillDate, true)
      : Math.floor(Date.now() / 1000);

    if (fromTs > 0 && reqMode !== "tail") params.set("from", String(fromTs));
    if (tillTs > 0 && reqMode !== "tail") params.set("till", String(tillTs));

    const response = await fetch(`/api/candles?${params.toString()}`, { signal });
    if (!response.ok) {
      let errText = `Backend HTTP ${response.status}`;
      try {
        const errJson = await response.json();
        if (errJson && errJson.error) errText = errJson.error;
      } catch (_) {}
      throw new Error(errText);
    }

    const json = await response.json();
    const candles = Array.isArray(json.candles) ? json.candles : [];
    this.lastStale = Boolean(json.stale);

    if (onProgress) onProgress(candles.length);
    return candles;
  }

  async fetchQuotes(tickers) {
    if (!tickers || tickers.length === 0) return {};

    const qualified = tickers
      .map((t) => `${this.source}:${t.trim().toUpperCase()}`)
      .join(",");

    const response = await fetch(
      `/api/quotes?tickers=${encodeURIComponent(qualified)}`,
    );
    if (!response.ok) {
      throw new Error(`Backend Quotes HTTP ${response.status}`);
    }

    const json = await response.json();
    const rawQuotes = json.quotes || {};
    const result = {};

    for (const t of tickers) {
      const normTicker = t.trim().toUpperCase();
      const key = `${this.source}:${normTicker}`;
      const q = rawQuotes[key];
      if (!q) continue;

      result[normTicker] = {
        price: q.price ?? null,
        changePercent: q.changePct ?? null,
        low: q.low ?? null,
        high: q.high ?? null,
        volume: q.volToday ?? null,
        stale: Boolean(q.stale),
      };
    }

    return result;
  }
}
