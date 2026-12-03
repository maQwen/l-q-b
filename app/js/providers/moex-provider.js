// Провайдер Московской биржи (MOEX ISS)
class MoexDataProvider extends BaseDataProvider {
  constructor(board = "TQBR", market = "shares", engine = "stock") {
    super("MOEX", ["1", "10", "60", "24"]);
    this.board = board;
    this.market = market;
    this.engine = engine;
    this.packSize = 500;
    this.maxCandles = 25000;
  }

  async fetchCandles(
    {
      ticker,
      fromDate,
      tillDate = null,
      interval,
      reverse = false,
      limitTotal = null,
    },
    onProgress = null,
    signal = null,
  ) {
    const maxToFetch = limitTotal || this.maxCandles;
    let baseUrl =
      "https://iss.moex.com/iss/" +
      `engines/${this.engine}/markets/${this.market}/boards/${this.board}/securities/` +
      encodeURIComponent(ticker) +
      `/candles.json?from=${fromDate}&interval=${interval}` +
      `&iss.meta=off`;

    if (tillDate) {
      baseUrl += `&till=${tillDate}`;
    }

    if (reverse) {
      baseUrl += "&iss.reverse=true";
    }

    let allRows = [];
    let columns = [];
    let start = 0;

    while (allRows.length < maxToFetch) {
      if (signal && signal.aborted) break;

      const url = `${baseUrl}&start=${start}`;

      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`MOEX HTTP ${response.status}`);

      const json = await response.json();
      if (start === 0 && json.candles && json.candles.columns) {
        columns = json.candles.columns;
      }

      let rows = json.candles && json.candles.data ? json.candles.data : [];
      if (rows.length === 0) break;

      const remaining = maxToFetch - allRows.length;
      if (rows.length > remaining) {
        rows = rows.slice(0, remaining);
      }

      allRows = allRows.concat(rows);
      if (onProgress) onProgress(allRows.length);

      if (rows.length < this.packSize || allRows.length >= maxToFetch) break;

      start += rows.length;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (reverse) {
      allRows.reverse();
    }

    return this._normalize(allRows, columns, interval);
  }

  // Быстрое получение текущих цен для списка тикеров за 1 запрос
  async fetchQuotes(tickers) {
    if (!tickers || tickers.length === 0) return {};

    const secList = tickers.map((t) => encodeURIComponent(t)).join(",");
    const url =
      "https://iss.moex.com/iss/" +
      `engines/${this.engine}/markets/${this.market}/boards/${this.board}/securities.json` +
      `?iss.meta=off&iss.only=marketdata&securities=${secList}` +
      `&marketdata.columns=SECID,LAST,LASTTOPREVPRICE,CURRENTVALUE,LOW,HIGH,VOLTODAY`;

    const response = await fetch(url);
    if (!response.ok) throw new Error(`MOEX Quotes HTTP ${response.status}`);

    const json = await response.json();
    const cols = (json.marketdata && json.marketdata.columns) || [];
    const rows = (json.marketdata && json.marketdata.data) || [];

    const idxSec = cols.indexOf("SECID");
    const idxLast = cols.indexOf("LAST");
    const idxCurVal = cols.indexOf("CURRENTVALUE");
    const idxChange = cols.indexOf("LASTTOPREVPRICE");
    const idxLow = cols.indexOf("LOW");
    const idxHigh = cols.indexOf("HIGH");
    const idxVol = cols.indexOf("VOLTODAY");

    const result = {};
    for (const row of rows) {
      const secId = row[idxSec];
      const price =
        row[idxLast] !== null && row[idxLast] !== undefined
          ? row[idxLast]
          : idxCurVal !== -1
            ? row[idxCurVal]
            : null;

      result[secId] = {
        price,
        changePercent: idxChange !== -1 ? row[idxChange] : null,
        low: idxLow !== -1 ? row[idxLow] : null,
        high: idxHigh !== -1 ? row[idxHigh] : null,
        volume: idxVol !== -1 ? row[idxVol] : null,
      };
    }
    return result;
  }

  _normalize(rows, columns, interval) {
    if (!rows.length) return [];

    const idxOpen = columns.indexOf("open");
    const idxClose = columns.indexOf("close");
    const idxHigh = columns.indexOf("high");
    const idxLow = columns.indexOf("low");
    const idxVol = columns.indexOf("volume");
    const idxBegin = columns.indexOf("begin");

    return rows.map((row) => {
      const beginStr = row[idxBegin];
      const timeValue =
        String(interval) === "24"
          ? beginStr.slice(0, 10)
          : Math.floor(
              Date.parse(beginStr.replace(" ", "T") + "+03:00") / 1000,
            );

      return {
        time: timeValue,
        open: row[idxOpen],
        high: row[idxHigh],
        low: row[idxLow],
        close: row[idxClose],
        volume: idxVol !== -1 ? row[idxVol] : 0,
      };
    });
  }
}
