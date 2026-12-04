class CandleCache {
  constructor() {
    this.dbName = "TradingChartsCacheDB";
    this.dbVersion = 3; // Поднимаем версию, чтобы гарантированно пересоздать структуру хранилища
    this.storeName = "candle_shards";
    this.dbPromise = null;
  }

  _openDB() {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.dbVersion);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        // Удаляем все старые таблицы от предыдущих версий
        for (const name of Array.from(db.objectStoreNames)) {
          db.deleteObjectStore(name);
        }
        const store = db.createObjectStore(this.storeName, { keyPath: "id" });
        store.createIndex("baseKey", "baseKey", { unique: false });
        store.createIndex("expiresAt", "expiresAt", { unique: false });
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    return this.dbPromise;
  }

  // Определяет период нарезки шардов и срок жизни (TTL) для каждого таймфрейма
  _getShardConfig(interval) {
    const iv = String(interval);
    const dayMs = 86400000;

    if (iv === "1" || iv === "5") {
      return { type: "day", ttlMs: 14 * dayMs };
    }
    if (iv === "10" || iv === "15" || iv === "30") {
      return { type: "month", ttlMs: 90 * dayMs };
    }
    if (iv === "60" || iv === "240") {
      return { type: "month", ttlMs: 365 * dayMs };
    }
    // Дневные свечи ('24') — по годам без срока годности
    return { type: "year", ttlMs: null };
  }

  // Вычисляет суффикс шарда ('YYYY-MM-DD', 'YYYY-MM' или 'YYYY') из времени свечи или строки даты
  _getShardPeriod(timeOrDateStr, shardType) {
    const dateStr =
      typeof timeOrDateStr === "string"
        ? timeOrDateStr
        : new Date(timeOrDateStr * 1000).toISOString().slice(0, 10);

    if (shardType === "day") return dateStr; // YYYY-MM-DD
    if (shardType === "month") return dateStr.slice(0, 7); // YYYY-MM
    return dateStr.slice(0, 4); // YYYY
  }

  async get(baseKey, interval, fromDate) {
    const db = await this._openDB();
    const cfg = this._getShardConfig(interval);
    const minPeriod = this._getShardPeriod(fromDate, cfg.type);
    const minId = `${baseKey}::${minPeriod}`;
    const maxId = `${baseKey}::\uffff`;
    const now = Date.now();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readonly");
      const store = tx.objectStore(this.storeName);
      const range = IDBKeyRange.bound(minId, maxId);
      const request = store.getAll(range);

      request.onsuccess = () => {
        const shards = request.result || [];
        const validCandles = [];

        for (const shard of shards) {
          if (shard.expiresAt && shard.expiresAt < now) continue;
          if (Array.isArray(shard.candles)) {
            validCandles.push(...shard.candles);
          }
        }

        resolve(this.merge([], validCandles));
      };
      request.onerror = () => reject(request.error);
    });
  }

  async set(baseKey, interval, candles) {
    if (!Array.isArray(candles) || candles.length === 0) return;

    const db = await this._openDB();
    const cfg = this._getShardConfig(interval);
    const now = Date.now();
    const isFile = baseKey.startsWith("file_");
    const expiresAt = !isFile && cfg.ttlMs ? now + cfg.ttlMs : null;

    // Группируем свечи по шардам
    const grouped = new Map();
    for (const bar of candles) {
      const period = this._getShardPeriod(bar.time, cfg.type);
      if (!grouped.has(period)) grouped.set(period, []);
      grouped.get(period).push(bar);
    }

    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readwrite");
      const store = tx.objectStore(this.storeName);

      for (const [period, newBars] of grouped.entries()) {
        const id = `${baseKey}::${period}`;
        const getReq = store.get(id);

        getReq.onsuccess = () => {
          const existing = getReq.result;
          const oldBars =
            existing && (!existing.expiresAt || existing.expiresAt >= now)
              ? existing.candles || []
              : [];

          const merged = this.merge(oldBars, newBars);
          store.put({
            id,
            baseKey,
            period,
            expiresAt,
            candles: merged,
          });
        };
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async cleanupExpired() {
    const db = await this._openDB();
    const now = Date.now();

    return new Promise((resolve) => {
      const tx = db.transaction(this.storeName, "readwrite");
      const store = tx.objectStore(this.storeName);
      const request = store.openCursor();

      request.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;
        const record = cursor.value;
        if (record.expiresAt && record.expiresAt < now) {
          cursor.delete();
        }
        cursor.continue();
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async clearAll() {
    const db = await this._openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, "readwrite");
      const store = tx.objectStore(this.storeName);
      const request = store.clear();

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  merge(oldData, newData) {
    const map = new Map();
    for (const bar of oldData || []) {
      map.set(bar.time, bar);
    }
    for (const bar of newData || []) {
      map.set(bar.time, bar);
    }

    const merged = Array.from(map.values());
    merged.sort((a, b) => {
      if (typeof a.time === "string" && typeof b.time === "string") {
        return a.time.localeCompare(b.time);
      }
      return Number(a.time) - Number(b.time);
    });
    return merged;
  }
}
