// Провайдер локальных файлов (CSV / JSON)
class FileDataProvider extends BaseDataProvider {
  constructor() {
    super("FILE");
  }

  async fetchCandles({ file }) {
    const text = await file.text();
    const trimmed = text.trim();

    if (file.name.toLowerCase().endsWith(".json")) {
      return JSON.parse(trimmed);
    }

    const lines = trimmed.split(/\r?\n/);
    if (lines.length === 0) return [];

    const sep = lines[0].includes(";") ? ";" : ",";
    const firstCols = lines[0].split(sep);
    const startIdx = isNaN(parseFloat(firstCols[1])) ? 1 : 0;
    const result = [];

    for (let i = startIdx; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const cols = line.split(sep);
      if (cols.length >= 5) {
        const rawTime = cols[0].trim();
        const timeVal =
          rawTime.length > 10
            ? Math.floor(
                Date.parse(rawTime.replace(" ", "T") + "+03:00") / 1000,
              )
            : rawTime;

        result.push({
          time: timeVal,
          open: parseFloat(cols[1]),
          high: parseFloat(cols[2]),
          low: parseFloat(cols[3]),
          close: parseFloat(cols[4]),
          volume: cols[5] !== undefined ? parseFloat(cols[5]) : 0,
        });
      }
    }
    return result;
  }
}
