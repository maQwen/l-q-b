// Базовый класс (единый интерфейс для всех источников данных)
class BaseDataProvider {
  constructor(name, nativeIntervals = null) {
    this.name = name;
    // Массив поддерживаемых напрямую интервалов (например, ['1', '10', '60', '24'])
    // Если null — агрегация не применяется
    this.nativeIntervals = nativeIntervals;
  }

  getIntervalConfig(targetInterval) {
    const iv = String(targetInterval);
    const stepMap = {
      1: 60,
      5: 300,
      10: 600,
      15: 900,
      30: 1800,
      60: 3600,
      240: 14400,
      24: 86400,
    };
    const stepSec = stepMap[iv] || 60;

    // Если список нативных интервалов не задан или целевой интервал есть в списке — отдаём напрямую
    if (!this.nativeIntervals || this.nativeIntervals.includes(iv)) {
      return { baseInterval: iv, isAggregated: false, stepSec };
    }

    // Иначе ищем ближайший меньший нативный интервал, на который целевой делится без остатка
    const targetMin = stepSec / 60;
    const candidates = this.nativeIntervals
      .filter((n) => n !== "24")
      .map((n) => ({ id: n, mins: (stepMap[n] || 60) / 60 }))
      .filter((c) => c.mins < targetMin && targetMin % c.mins === 0)
      .sort((a, b) => b.mins - a.mins);

    if (candidates.length > 0) {
      return {
        baseInterval: candidates.at(0).id,
        isAggregated: true,
        stepSec,
      };
    }

    return { baseInterval: iv, isAggregated: false, stepSec };
  }

  async fetchCandles(params, onProgress, signal) {
    throw new Error("Метод fetchCandles() должен быть реализован в наследнике");
  }
}
