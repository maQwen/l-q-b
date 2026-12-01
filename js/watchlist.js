class WatchlistManager {
    constructor(repository, callbacks) {
        this.repo = repository;
        this.onSelect = callbacks.onSelect; // (source, ticker) => void
        this.onStatus = callbacks.onStatus; // (text) => void
        this.getCurrentSelection = callbacks.getCurrentSelection; // () => { source, ticker }

        this.storageKey = 'moex_chart_watchlist_v1';
        this.items = this._load();
        this.quotesMap = {};

        this.ui = {
            addBtn: document.getElementById('addWatchBtn'),
            refreshBtn: document.getElementById('refreshWatchBtn'),
            body: document.getElementById('watchlistBody'),
            modal: document.getElementById('watchModal'),
            modalSource: document.getElementById('modalSourceSelect'),
            modalTicker: document.getElementById('modalTickerInput'),
            modalName: document.getElementById('modalNameInput'),
            closeModalBtn: document.getElementById('closeModalBtn'),
            cancelModalBtn: document.getElementById('cancelModalBtn'),
            saveModalBtn: document.getElementById('saveModalBtn')
        };

        this._bindEvents();
        this.render();
    }

    _bindEvents() {
        this.ui.addBtn.addEventListener('click', () => this.openModal());
        this.ui.refreshBtn.addEventListener('click', () => this.refreshQuotes());

        this.ui.closeModalBtn.addEventListener('click', () => this.closeModal());
        this.ui.cancelModalBtn.addEventListener('click', () => this.closeModal());
        this.ui.modal.addEventListener('click', (e) => {
            if (e.target === this.ui.modal) this.closeModal();
        });

        this.ui.modalTicker.addEventListener('input', (e) => {
            if (this.repo.isFormula(e.target.value)) {
                this.ui.modalSource.value = 'formula';
            }
        });

        this.ui.saveModalBtn.addEventListener('click', () => this.saveFromModal());
        [this.ui.modalTicker, this.ui.modalName].forEach(inp => {
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') this.saveFromModal();
                if (e.key === 'Escape') this.closeModal();
            });
        });
    }

    _load() {
        try {
            const saved = localStorage.getItem(this.storageKey);
            if (saved) return JSON.parse(saved);
        } catch (e) {}

        return [
            { source: 'moex_shares', ticker: 'SBER', name: '' },
            { source: 'moex_shares', ticker: 'GAZP', name: '' },
            { source: 'moex_shares', ticker: 'LKOH', name: '' },
            { source: 'moex_shares', ticker: 'YDEX', name: '' },
            { source: 'moex_index',  ticker: 'IMOEX', name: 'Индекс МосБиржи' },
            { source: 'formula',     ticker: 'TATNP/TATN', name: 'Татнефть Преф/Обычка' }
        ];
    }

    _save() {
        try {
            localStorage.setItem(this.storageKey, JSON.stringify(this.items));
        } catch (e) {}
    }

    openModal() {
        const current = this.getCurrentSelection();
        const ticker = current.ticker.trim().toUpperCase();
        const source = this.repo.resolveProviderKey(current.source, ticker);

        this.ui.modalSource.value = source;
        this.ui.modalTicker.value = ticker;
        this.ui.modalName.value = '';

        this.ui.modal.style.display = 'flex';
        this.ui.modalTicker.focus();
        this.ui.modalTicker.select();
    }

    closeModal() {
        this.ui.modal.style.display = 'none';
    }

    saveFromModal() {
        const ticker = this.ui.modalTicker.value.trim().toUpperCase();
        if (!ticker) {
            this.ui.modalTicker.focus();
            return;
        }

        const source = this.repo.resolveProviderKey(this.ui.modalSource.value, ticker);
        const customName = this.ui.modalName.value.trim();

        const idx = this.items.findIndex(item => item.source === source && item.ticker === ticker);
        if (idx !== -1) {
            this.items[idx].name = customName;
            this.onStatus(`Обновлено название для ${ticker}.`);
        } else {
            this.items.push({ source, ticker, name: customName });
            this.onStatus(`Инструмент «${customName || ticker}» добавлен в Watchlist.`);
        }

        this._save();
        this.render();
        this.refreshQuotes();
        this.closeModal();
    }

    remove(source, ticker) {
        this.items = this.items.filter(item => !(item.source === source && item.ticker === ticker));
        this._save();
        this.render();
    }

    async refreshQuotes() {
        const grouped = { moex_shares: [], moex_index: [] };
        const formulas = [];

        for (const item of this.items) {
            if (item.source === 'formula' || this.repo.isFormula(item.ticker)) {
                formulas.push(item);
                const subTickers = this.repo.providers.formula.extractTickers(item.ticker);
                for (const t of subTickers) {
                    if (!grouped.moex_shares.includes(t)) grouped.moex_shares.push(t);
                    if (!grouped.moex_index.includes(t)) grouped.moex_index.push(t);
                }
            } else if (grouped[item.source]) {
                if (!grouped[item.source].includes(item.ticker)) {
                    grouped[item.source].push(item.ticker);
                }
            }
        }

        const flatPrices = {};
        for (const [sourceKey, tickers] of Object.entries(grouped)) {
            const provider = this.repo.providers[sourceKey];
            if (!provider || tickers.length === 0) continue;

            try {
                const quotes = await provider.fetchQuotes(tickers);
                for (const [ticker, data] of Object.entries(quotes)) {
                    this.quotesMap[`${sourceKey}:${ticker}`] = data;
                    if (data && data.price !== null && data.price !== undefined) {
                        flatPrices[ticker] = Number(data.price);
                    }
                }
            } catch (e) {}
        }

        for (const item of formulas) {
            const val = this.repo.providers.formula.evaluateExpression(item.ticker, flatPrices);
            if (val !== null) {
                this.quotesMap[`formula:${item.ticker}`] = {
                    price: Number(val.toFixed(4)),
                    changePercent: null
                };
            }
        }

        this.render();
    }

    render() {
        const container = this.ui.body;
        if (!container) return;

        const current = this.getCurrentSelection();
        const currentTicker = current.ticker.trim().toUpperCase();
        const currentSource = this.repo.resolveProviderKey(current.source, currentTicker);

        container.innerHTML = '';

        for (const item of this.items) {
            const row = document.createElement('div');
            const isActive = (item.source === currentSource && item.ticker === currentTicker);
            row.className = 'watch-row' + (isActive ? ' active' : '');

            const quote = this.quotesMap[`${item.source}:${item.ticker}`];
            const priceText = (quote && quote.price !== null && quote.price !== undefined) ? quote.price : '—';

            let changeText = '';
            let colorClass = 'flat';
            if (quote && quote.changePercent !== null && quote.changePercent !== undefined) {
                const val = Number(quote.changePercent);
                const sign = val > 0 ? '+' : '';
                changeText = `${sign}${val.toFixed(2)}%`;
                colorClass = val > 0 ? 'up' : (val < 0 ? 'down' : 'flat');
            }

            let badge = '';
            if (item.source === 'moex_index') badge = '<span class="watch-badge">IDX</span>';
            if (item.source === 'formula') badge = '<span class="watch-badge" style="color:#64b5f6;">ƒx</span>';

            const titleText = item.name ? item.name : item.ticker;
            const subText = item.name ? `<div class="watch-sub" title="${item.ticker}">${item.ticker}</div>` : '';

            row.innerHTML = `
                <div class="watch-left">
                    <div class="watch-ticker">${titleText} ${badge}</div>
                    ${subText}
                </div>
                <div class="watch-right">
                    <div class="watch-quotes">
                        <div class="watch-price">${priceText}</div>
                        <div class="watch-change ${colorClass}">${changeText}</div>
                    </div>
                    <span class="watch-del" title="Удалить">×</span>
                </div>
            `;

            row.addEventListener('click', (e) => {
                if (e.target.classList.contains('watch-del')) return;
                this.onSelect(item.source, item.ticker);
            });

            row.querySelector('.watch-del').addEventListener('click', (e) => {
                e.stopPropagation();
                this.remove(item.source, item.ticker);
            });

            container.appendChild(row);
        }
    }
}
