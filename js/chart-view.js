class ChartView {
    constructor(containerId) {
        this.container = document.getElementById(containerId);
        if (typeof LightweightCharts === 'undefined') {
            throw new Error('Библиотека LightweightCharts не загружена.');
        }

        this.container.style.position = 'relative';
        this.lastBar = null;
        this.chartType = 'candles'; // 'candles' или 'line'
        this.barsMap = new Map();   // Храним полные данные баров для легенды в режиме линии

        this.chart = LightweightCharts.createChart(this.container, {
            layout: {
                background: { color: '#1e222d' },
                textColor: '#d1d4dc',
            },
            grid: {
                vertLines: { color: '#2b2b43' },
                horzLines: { color: '#2b2b43' },
            },
            localization: {
                locale: 'ru-RU',
                // Формат времени в чёрной плашке под перекрестием при наведении мыши
                timeFormatter: (time) => {
                    if (typeof time === 'string') return time; // Для дневных свечей (YYYY-MM-DD)
                    const d = new Date(time * 1000);
                    return d.toLocaleString('ru-RU', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                    });
                }
            },
            timeScale: {
                timeVisible: true,
                secondsVisible: false,
                // Формат подписей делений на нижней оси времени в местном часовом поясе
                tickMarkFormatter: (time, tickMarkType) => {
                    if (typeof time === 'string') return time;
                    const d = new Date(time * 1000);
                    // Если деление отмечает начало нового дня/месяца/года — показываем дату, иначе часы:минуты
                    if (tickMarkType <= 2) {
                        return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
                    }
                    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
                }
            },
            crosshair: { mode: 0 }
        });

        const isV5 = (typeof this.chart.addSeries === 'function' && LightweightCharts.CandlestickSeries);

        // 1. Серия японских свечей
        const candleOptions = {
            upColor: '#26a69a',
            downColor: '#ef5350',
            borderVisible: false,
            wickUpColor: '#26a69a',
            wickDownColor: '#ef5350',
        };

        this.candleSeries = isV5
            ? this.chart.addSeries(LightweightCharts.CandlestickSeries, candleOptions)
            : this.chart.addCandlestickSeries(candleOptions);

        // 2. Серия линейного графика (по умолчанию скрыта)
        const lineOptions = {
            color: '#2962ff',
            lineWidth: 2,
            visible: false,
        };

        this.lineSeries = isV5
            ? this.chart.addSeries(LightweightCharts.LineSeries, lineOptions)
            : this.chart.addLineSeries(lineOptions);

        // Настраиваем отступы основной шкалы цен для обеих серий
        this.chart.priceScale('right').applyOptions({
            scaleMargins: {
                top: 0.08,
                bottom: 0.22,
            },
        });

        // 3. Серия гистограммы объёмов
        const volumeOptions = {
            priceFormat: { type: 'volume' },
            priceScaleId: 'volume',
        };

        this.volumeSeries = isV5
            ? this.chart.addSeries(LightweightCharts.HistogramSeries, volumeOptions)
            : this.chart.addHistogramSeries(volumeOptions);

        this.chart.priceScale('volume').applyOptions({
            scaleMargins: {
                top: 0.80,
                bottom: 0,
            },
        });

        this._initLegend();
        this._subscribeCrosshair();

        window.addEventListener('resize', () => {
            this.chart.applyOptions({ width: this.container.clientWidth });
        });

        this.onNeedMoreHistory = null; // Колбэк для контроллера ChartApp
        this._subscribeVisibleRange();
    }

    // Переключение между 'candles' и 'line' без перезагрузки данных
    setChartType(type) {
        this.chartType = type;
        const isCandles = (type === 'candles');

        this.candleSeries.applyOptions({ visible: isCandles });
        this.lineSeries.applyOptions({ visible: !isCandles });
    }

    _initLegend() {
        this.legend = document.createElement('div');
        Object.assign(this.legend.style, {
            position: 'absolute',
            top: '10px',
            left: '14px',
            zIndex: '10',
            fontSize: '13px',
            fontFamily: 'monospace, -apple-system, sans-serif',
            backgroundColor: 'rgba(30, 34, 45, 0.82)',
            padding: '6px 10px',
            borderRadius: '4px',
            pointerEvents: 'none',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            color: '#d1d4dc',
            border: '1px solid rgba(54, 58, 69, 0.7)'
        });
        this.container.appendChild(this.legend);
    }

    _subscribeCrosshair() {
        this.chart.subscribeCrosshairMove((param) => {
            if (!param.point || !param.time) {
                if (this.lastBar) this._updateLegend(this.lastBar);
                return;
            }

            // Берём полный бар по времени из Map — это работает одинаково и для свечей, и для линии
            const bar = this.barsMap.get(param.time);
            if (bar) {
                this._updateLegend(bar);
            }
        });
    }

    _updateLegend(bar) {
        if (!bar) return;

        const isUp = bar.close >= bar.open;
        const color = isUp ? '#26a69a' : '#ef5350';
        const diffPercent = bar.open ? (((bar.close - bar.open) / bar.open) * 100).toFixed(2) : '0.00';
        const sign = isUp ? '+' : '';

        this.legend.innerHTML = `
            <span>O: <b style="color:${color}">${bar.open}</b></span>
            <span>H: <b style="color:${color}">${bar.high}</b></span>
            <span>L: <b style="color:${color}">${bar.low}</b></span>
            <span>C: <b style="color:${color}">${bar.close}</b></span>
            <span style="color:${color}">(${sign}${diffPercent}%)</span>
            <span>Vol: <b style="color:#9598a1">${this._formatVolume(bar.volume)}</b></span>
        `;
    }

    _formatVolume(vol) {
        if (!vol) return '0';
        if (vol >= 1e9) return (vol / 1e9).toFixed(2) + 'B';
        if (vol >= 1e6) return (vol / 1e6).toFixed(2) + 'M';
        if (vol >= 1e3) return (vol / 1e3).toFixed(1) + 'K';
        return vol.toString();
    }

    setData(candles) {
        this.barsMap.clear();
        const lineData = [];
        const volumeData = [];

        for (const bar of candles) {
            this.barsMap.set(bar.time, bar);

            lineData.push({
                time: bar.time,
                value: bar.close
            });

            volumeData.push({
                time: bar.time,
                value: bar.volume || 0,
                color: (bar.close >= bar.open)
                    ? 'rgba(38, 166, 154, 0.45)'
                    : 'rgba(239, 83, 80, 0.45)'
            });
        }

        // Загружаем данные во все серии сразу, чтобы переключение было мгновенным
        this.candleSeries.setData(candles);
        this.lineSeries.setData(lineData);
        this.volumeSeries.setData(volumeData);

        if (candles.length > 0) {
            this.lastBar = candles[candles.length - 1];
            this._updateLegend(this.lastBar);
        }

        this.chart.timeScale().fitContent();
    }

    // Точечное обновление последней свечи (без сброса масштаба графика)
    updateBar(bar) {
        if (!bar) return;

        this.barsMap.set(bar.time, bar);

        this.candleSeries.update(bar);
        this.lineSeries.update({
            time: bar.time,
            value: bar.close
        });
        this.volumeSeries.update({
            time: bar.time,
            value: bar.volume || 0,
            color: (bar.close >= bar.open)
                ? 'rgba(38, 166, 154, 0.45)'
                : 'rgba(239, 83, 80, 0.45)'
        });

        // Если это самая свежая свеча — обновляем lastBar и легенду (если курсор не наведён на историю)
        if (!this.lastBar || bar.time >= this.lastBar.time) {
            this.lastBar = bar;
            this._updateLegend(bar);
        }
    }

    _subscribeVisibleRange() {
        this.chart.timeScale().subscribeVisibleLogicalRangeChange((logicalRange) => {
            if (!logicalRange || this.barsMap.size === 0) return;

            // Если пользователь прокрутил график влево и до края осталось меньше 25 баров
            if (logicalRange.from < 25 && typeof this.onNeedMoreHistory === 'function') {
                this.onNeedMoreHistory();
            }
        });
    }

    // Вставка подгруженной ранней истории в начало графика БЕЗ вызова fitContent() и без скачка экрана
    prependData(allCandles, addedCount) {
        if (!allCandles || allCandles.length === 0) return;

        // Запоминаем текущую позицию видимого окна до вставки
        const currentRange = this.chart.timeScale().getVisibleLogicalRange();

        this.barsMap.clear();
        const lineData = [];
        const volumeData = [];

        for (const bar of allCandles) {
            this.barsMap.set(bar.time, bar);
            lineData.push({ time: bar.time, value: bar.close });
            volumeData.push({
                time: bar.time,
                value: bar.volume || 0,
                color: (bar.close >= bar.open)
                    ? 'rgba(38, 166, 154, 0.45)'
                    : 'rgba(239, 83, 80, 0.45)'
            });
        }

        this.candleSeries.setData(allCandles);
        this.lineSeries.setData(lineData);
        this.volumeSeries.setData(volumeData);

        if (allCandles.length > 0) {
            this.lastBar = allCandles[allCandles.length - 1];
        }

        // Восстанавливаем видимую область со сдвигом на количество добавленных слева свечей
        if (currentRange && addedCount > 0) {
            this.chart.timeScale().setVisibleLogicalRange({
                from: currentRange.from + addedCount,
                to: currentRange.to + addedCount
            });
        }
    }
}
