// Базовый класс (единый интерфейс для всех источников данных)
class BaseDataProvider {
  constructor(name) {
    this.name = name;
  }

  // Метод должен возвращать массив: [{ time, open, high, low, close, volume }, ...]
  async fetchCandles(params, onProgress, signal) {
    throw new Error("Метод fetchCandles() должен быть реализован в наследнике");
  }
}
