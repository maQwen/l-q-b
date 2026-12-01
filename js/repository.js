class MarketRepository {
    constructor(cache) {
        this.cache = cache;
        this.providers = {
            moex_shares: new MoexDataProvider('TQBR', 'shares', 'stock'),
            moex_index: new MoexDataProvider('SNDX', 'index', 'stock'),
            file: new FileDataProvider()
        };
        this.providers.formula = new FormulaDataProvider(this.providers, this.cache);
    }

    isFormula(tickerStr) {
        return /[+\-*/()]/.test(tickerStr);
    }

    resolveProviderKey(requestedKey, ticker) {
        return this.isFormula(ticker) ? 'formula' : requestedKey;
    }

    getDefaultDaysBack(interval) {
        const iv = String(interval);
        if (iv === '1') return 3;
        if (iv === '10') return 14;
        if (iv === '60') return 60;
        return 365;
    }

    getHistoryStepDays(interval) {
        const iv = String(interval);
        if (iv === '1') return 5;
        if (iv === '10') return 14;
        if (iv === '60') return 60;
        return 365;
    }

    extractDateStr(timeVal) {
        return (typeof timeVal === 'string')
            ? timeVal
            : new Date(timeVal * 1000).toISOString().slice(0, 10);
    }

    // Загрузка полной истории с умной дозагрузкой хвоста из кэша
    async loadSeries({ sourceKey, ticker, interval }, onStatus = null, signal = null) {
        const providerKey = this.resolveProviderKey(sourceKey, ticker);
        const provider = this.providers[providerKey];
        const cacheKey = `${providerKey}_${ticker}_${interval}`;

        const daysBack = this.getDefaultDaysBack(interval);
        const requestedFromDate = new Date(Date.now() - daysBack * 86400000).toISOString().slice(0, 10);

        const cachedData = await this.cache.get(cacheKey, interval, requestedFromDate);
        let fetchFromDate = requestedFromDate;

        if (cachedData.length > 0) {
            const firstDate = this.extractDateStr(cachedData[0].time);
            const lastDate = this.extractDateStr(cachedData[cachedData.length - 1].time);

            if (firstDate <= requestedFromDate) {
                fetchFromDate = lastDate;
                if (onStatus) onStatus(`Из кэша: ${cachedData.length} свечей. Догрузка с ${fetchFromDate}...`);
            } else {
                if (onStatus) onStatus(`Догрузка истории с ${requestedFromDate}...`);
            }
        } else {
            if (onStatus) onStatus(`Загрузка ${ticker} (${provider.name}) с ${fetchFromDate}...`);
        }

        const newCandles = await provider.fetchCandles(
            { ticker, fromDate: fetchFromDate, interval },
            (count) => { if (onStatus) onStatus(`Загрузка ${ticker}: получено ${count} свечей...`); },
            signal
        );

        const finalData = this.cache.merge(cachedData, newCandles);
        if (finalData.length > 0) {
            await this.cache.set(cacheKey, interval, finalData);
        }

        return { finalData, cachedCount: cachedData.length, cacheKey, providerKey };
    }

    // Быстрая фоновая подгрузка последних 50 свечей
    async fetchRecentTail({ sourceKey, ticker, interval }) {
        const providerKey = this.resolveProviderKey(sourceKey, ticker);
        const provider = this.providers[providerKey];
        const cacheKey = `${providerKey}_${ticker}_${interval}`;

        const todayStr = new Date().toISOString().slice(0, 10);
        const cachedToday = await this.cache.get(cacheKey, interval, todayStr);
        const fromDate = cachedToday.length > 0
            ? this.extractDateStr(cachedToday[cachedToday.length - 1].time)
            : todayStr;

        const freshCandles = await provider.fetchCandles({
            ticker,
            fromDate,
            interval,
            reverse: true,
            limitTotal: 50
        });

        let mergedToday = cachedToday;
        if (freshCandles.length > 0) {
            mergedToday = this.cache.merge(cachedToday, freshCandles);
            await this.cache.set(cacheKey, interval, mergedToday);
        }

        return { mergedToday, freshCandles, cacheKey };
    }

    // Ленивая подгрузка ранней истории влево
    async loadOlderHistory({ sourceKey, ticker, interval, earliestTime, currentCandles }) {
        const providerKey = this.resolveProviderKey(sourceKey, ticker);
        const provider = this.providers[providerKey];
        const cacheKey = `${providerKey}_${ticker}_${interval}`;

        const earliestDateStr = this.extractDateStr(earliestTime);
        const earliestMs = Date.parse(earliestDateStr + 'T00:00:00Z');
        const stepDays = this.getHistoryStepDays(interval);
        const newFromDate = new Date(earliestMs - stepDays * 86400000).toISOString().slice(0, 10);

        const cachedChunk = await this.cache.get(cacheKey, interval, newFromDate);
        let combined = this.cache.merge(cachedChunk, currentCandles);

        if (combined.length === currentCandles.length) {
            const fetchedChunk = await provider.fetchCandles({
                ticker,
                fromDate: newFromDate,
                tillDate: earliestDateStr,
                interval
            });

            if (fetchedChunk.length > 0) {
                await this.cache.set(cacheKey, interval, fetchedChunk);
                combined = this.cache.merge(fetchedChunk, currentCandles);
            }
        }

        return {
            combined,
            addedCount: combined.length - currentCandles.length,
            newFromDate,
            earliestDateStr
        };
    }
}
