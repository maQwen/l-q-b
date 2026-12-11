// Провайдер локальных файлов (поддерживает стандартный CSV, формат Финама и JSON)
class FileDataProvider extends BaseDataProvider {
  constructor(cache = null) {
    super("FILE");
    this.cache = cache;
  }

  _parseDateTime(dateRaw, timeRaw = "") {
    let d = dateRaw.trim();
    // Преобразуем формат Финама YYYYMMDD -> YYYY-MM-DD
    if (/^\d{8}$/.test(d)) {
      d = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    }

    const t = timeRaw.trim();
    // Если есть время (например, '103000' или '10:30:00' или внутри одной колонки '2026-12-03 10:30:00')
    if (d.length > 10) {
      const ts = Math.floor(Date.parse(d.replace(" ", "T") + "+03:00") / 1000);
      return isNaN(ts) ? null : ts;
    }

    if (t && t !== "0" && t !== "000000") {
      const formattedTime = /^\d{6}$/.test(t)
        ? `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`
        : /^\d{4}$/.test(t)
          ? `${t.slice(0, 2)}:${t.slice(2, 4)}:00`
          : t;

      const ts = Math.floor(Date.parse(`${d}T${formattedTime}+03:00`) / 1000);
      return isNaN(ts) ? null : ts;
    }

    // Для дневных свечей проверяем строгий формат YYYY-MM-DD
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
  }

  async fetchCandles(params) {
    if (!params) return [];

    // Режим 1: Запрос из репозитория (без объекта File) — читаем сохранённую серию из IndexedDB
    if (!params.file) {
      if (!this.cache || !params.ticker) return [];
      const {
        ticker,
        fromDate = "1970-01-01",
        tillDate = null,
        interval = "24",
        reverse = false,
      } = params;
      if (reverse) return [];

      // Ищем данные в запрошенном интервале или в более мелких базовых интервалах
      const candidates = Array.from(
        new Set([String(interval), "1", "10", "60", "24"]),
      );
      for (const iv of candidates) {
        const storageKey = `file_${ticker}_${iv}`;
        const bars = await this.cache.get(storageKey, iv, fromDate);
        if (bars.length > 0) {
          if (!tillDate) return bars;
          return bars.filter((b) => {
            const d =
              typeof b.time === "string"
                ? b.time
                : new Date(b.time * 1000).toISOString().slice(0, 10);
            return d <= tillDate;
          });
        }
      }
      return [];
    }

    // Режим 2: Импорт нового файла с диска (params.file передан)
    const { file } = params;
    const text = await file.text();
    const trimmed = text.trim();

    if (file.name.toLowerCase().endsWith(".json")) {
      return JSON.parse(trimmed);
    }

    const lines = trimmed.split(/\r?\n/);
    if (lines.length === 0) return [];

    const sep = lines.at(0).includes(";") ? ";" : ",";
    const headerCols = lines
      .at(0)
      .split(sep)
      .map((c) => c.trim().toUpperCase());

    // Проверяем, является ли файл выгрузкой формата Финама (<TICKER>;<PER>;<DATE>;<TIME>;<OPEN>;...)
    const isFinamFormat =
      headerCols.includes("<TICKER>") ||
      headerCols.includes("TICKER") ||
      (lines.length > 1 &&
        /^[A-Z0-9_-]+$/i.test(lines.at(1).split(sep).at(0).trim()) &&
        !/^\d{4}/.test(lines.at(1).split(sep).at(0).trim()));

    const hasHeader = isNaN(
      parseFloat(
        lines
          .at(0)
          .split(sep)
          .at(isFinamFormat ? 4 : 1),
      ),
    );
    const startIdx = hasHeader ? 1 : 0;
    const result = [];

    for (let i = startIdx; i < lines.length; i++) {
      const line = lines.at(i).trim();
      if (!line) continue;

      const cols = line.split(sep);
      let timeVal = null;
      let open, high, low, close, volume;

      if (isFinamFormat && cols.length >= 8) {
        // <TICKER>;<PER>;<DATE>;<TIME>;<OPEN>;<HIGH>;<LOW>;<CLOSE>;<VOL>
        timeVal = this._parseDateTime(cols.at(2), cols.at(3));
        open = parseFloat(cols.at(4));
        high = parseFloat(cols.at(5));
        low = parseFloat(cols.at(6));
        close = parseFloat(cols.at(7));
        volume = cols.at(8) !== undefined ? parseFloat(cols.at(8)) : 0;
      } else if (!isFinamFormat && cols.length >= 5) {
        // time,open,high,low,close,volume
        timeVal = this._parseDateTime(cols.at(0));
        open = parseFloat(cols.at(1));
        high = parseFloat(cols.at(2));
        low = parseFloat(cols.at(3));
        close = parseFloat(cols.at(4));
        volume = cols.at(5) !== undefined ? parseFloat(cols.at(5)) : 0;
      } else {
        continue;
      }

      // Пропускаем строки с некорректной датой или нечисловыми ценами
      if (
        timeVal === null ||
        isNaN(open) ||
        isNaN(high) ||
        isNaN(low) ||
        isNaN(close)
      ) {
        continue;
      }

      result.push({
        time: timeVal,
        open,
        high,
        low,
        close,
        volume: isNaN(volume) ? 0 : volume,
      });
    }

    return result;
  }
}
