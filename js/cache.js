class CandleCache {
    constructor(dbName = 'TradingChartsCacheDB', storeName = 'shards') {
        this.dbName = dbName;
        this.storeName = storeName;

        // Время жизни (TTL) шардов в днях по таймфреймам (null = хранить бессрочно)
        this.ttlDays = {
            '1': 14,    // Минутки (шард = 1 день): храним 14 дней
            '10': 90,   // 10-минутки (шард = 1 месяц): храним 90 дней
            '60': 365,  // Часовики (шард = 1 месяц): храним 1 год
            '24': null  // Дневки (шард = 1 год): храним бессрочно
        };
    }

    openDB() {
        return new Promise((resolve, reject) => {
            // Версия 2: переход на шардированное хранение с метаданными updatedAt
            const request = indexedDB.open(this.dbName, 2);
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (db.objectStoreNames.contains('candles')) {
                    db.deleteObjectStore('candles');
                }
                if (!db.objectStoreNames.contains(this.storeName)) {
                    db.createObjectStore(this.storeName);
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    // Определяет имя шарда (период) в зависимости от таймфрейма и времени свечи
    _getPeriodKey(timeVal, interval) {
        const dateStr = (typeof timeVal === 'string')
            ? timeVal
            : new Date(timeVal * 1000).toISOString().slice(0, 10); // YYYY-MM-DD

        const iv = String(interval);
        if (iv === '1') return dateStr;                 // По дням: YYYY-MM-DD
        if (iv === '10' || iv === '60') return dateStr.slice(0, 7); // По месяцам: YYYY-MM
        return dateStr.slice(0, 4);                     // По годам (D1): YYYY
    }

    // Читает только те шарды, которые попадают в диапазон >= fromDate
    async get(baseKey, interval, fromDate = null) {
        const db = await this.openDB();
        const minPeriod = fromDate ? this._getPeriodKey(fromDate, interval) : '';
        const prefix = `${baseKey}_`;

        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readonly');
            const store = tx.objectStore(this.storeName);
            const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
            const req = store.openCursor(range);
            const allCandles = [];

            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (!cursor) {
                    // Сортируем объединённые бары из всех нужных шардов по времени
                    allCandles.sort((a, b) => (a.time > b.time ? 1 : (a.time < b.time ? -1 : 0)));
                    return resolve(allCandles);
                }

                const period = cursor.key.slice(prefix.length);
                if (!minPeriod || period >= minPeriod) {
                    const record = cursor.value;
                    if (record && Array.isArray(record.data)) {
                        allCandles.push(...record.data);
                    }
                }
                cursor.continue();
            };
            req.onerror = () => reject(req.error);
        });
    }

    // Группирует свечи по шардам и перезаписывает ТОЛЬКО затронутые периоды
    async set(baseKey, interval, candles) {
        if (!candles || candles.length === 0) return;

        const groups = new Map();
        for (const bar of candles) {
            const period = this._getPeriodKey(bar.time, interval);
            if (!groups.has(period)) groups.set(period, []);
            groups.get(period).push(bar);
        }

        const db = await this.openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readwrite');
            const store = tx.objectStore(this.storeName);
            const now = Date.now();

            for (const [period, bars] of groups.entries()) {
                const shardKey = `${baseKey}_${period}`;
                store.put({
                    interval: String(interval),
                    period,
                    updatedAt: now,
                    data: bars
                }, shardKey);
            }

            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    // Автоматическая ротация: удаляет устаревшие шарды по TTL (вызывается в фоне)
    async cleanupExpired() {
        const db = await this.openDB();
        const now = Date.now();
        let deletedCount = 0;

        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readwrite');
            const store = tx.objectStore(this.storeName);
            const req = store.openCursor();

            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (!cursor) return;

                const record = cursor.value;
                if (record && record.interval) {
                    const maxDays = this.ttlDays[record.interval];
                    if (maxDays) {
                        // Проверяем возраст самого периода (напр. 2026-11-01) и время последнего обращения
                        const periodDateMs = Date.parse(record.period.padEnd(10, '-01'));
                        const ageDays = (now - periodDateMs) / 86400000;
                        const idleDays = (now - (record.updatedAt || now)) / 86400000;

                        // Удаляем, если сам период старше TTL и к нему не обращались дольше 3 дней
                        if (ageDays > maxDays && idleDays > 3) {
                            cursor.delete();
                            deletedCount++;
                        }
                    }
                }
                cursor.continue();
            };

            tx.oncomplete = () => resolve(deletedCount);
            tx.onerror = () => reject(tx.error);
        });
    }

    async clearAll() {
        const db = await this.openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.storeName, 'readwrite');
            const req = tx.objectStore(this.storeName).clear();
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    }

    merge(oldData, newData) {
        const map = new Map();
        for (const item of oldData) map.set(item.time, item);
        for (const item of newData) map.set(item.time, item);

        return Array.from(map.values()).sort((a, b) =>
            (a.time > b.time) ? 1 : (a.time < b.time ? -1 : 0)
        );
    }
}
