class WatchlistManager {
  constructor(repository, callbacks) {
    this.repo = repository;
    this.onSelect = callbacks.onSelect;
    this.onStatus = callbacks.onStatus;
    this.getCurrentSelection = callbacks.getCurrentSelection;

    this.legacyKey = "moex_chart_watchlist_v1";
    this.storageKey = "moex_chart_watchlists_v2";
    this.quotesMap = {};
    this.listModalMode = "create";

    this.state = this._loadState();

    this.ui = {
      listSelect: document.getElementById("watchlistSelect"),
      newListBtn: document.getElementById("newListBtn"),
      renameListBtn: document.getElementById("renameListBtn"),
      deleteListBtn: document.getElementById("deleteListBtn"),
      refreshBtn: document.getElementById("refreshWatchBtn"),
      body: document.getElementById("watchlistBody"),

      addBtn: document.getElementById("addWatchBtn"),
      modal: document.getElementById("watchModal"),
      modalSource: document.getElementById("modalSourceSelect"),
      modalTicker: document.getElementById("modalTickerInput"),
      modalName: document.getElementById("modalNameInput"),
      closeModalBtn: document.getElementById("closeModalBtn"),
      cancelModalBtn: document.getElementById("cancelModalBtn"),
      saveModalBtn: document.getElementById("saveModalBtn"),

      listModal: document.getElementById("listNameModal"),
      listModalTitle: document.getElementById("listModalTitle"),
      listNameInput: document.getElementById("listNameInput"),
      closeListModalBtn: document.getElementById("closeListModalBtn"),
      cancelListModalBtn: document.getElementById("cancelListModalBtn"),
      saveListModalBtn: document.getElementById("saveListModalBtn"),
      exportBtn: document.getElementById("exportWatchBtn"),
      importBtn: document.getElementById("importWatchBtn"),
      importInput: document.getElementById("importWatchInput"),
      mergeCheck: document.getElementById("mergeWatchCheck"),
    };

    this._bindEvents();
    this.render();
  }

  get activeList() {
    return (
      this.state.lists.find((l) => l.id === this.state.activeId) ||
      this.state.lists
    );
  }

  get items() {
    return this.activeList ? this.activeList.items : [];
  }

  _bindEvents() {
    this.ui.listSelect.addEventListener("change", (e) => {
      this.state.activeId = e.target.value;
      this._saveState();
      this.render();
      this.refreshQuotes();
    });

    this.ui.newListBtn.addEventListener("click", () =>
      this.openListModal("create"),
    );
    this.ui.renameListBtn.addEventListener("click", () =>
      this.openListModal("rename"),
    );
    this.ui.deleteListBtn.addEventListener("click", () =>
      this.deleteActiveList(),
    );
    this.ui.refreshBtn.addEventListener("click", () => this.refreshQuotes());

    this.ui.closeListModalBtn.addEventListener("click", () =>
      this.closeListModal(),
    );
    this.ui.cancelListModalBtn.addEventListener("click", () =>
      this.closeListModal(),
    );
    this.ui.listModal.addEventListener("click", (e) => {
      if (e.target === this.ui.listModal) this.closeListModal();
    });
    this.ui.saveListModalBtn.addEventListener("click", () =>
      this.saveListModal(),
    );
    this.ui.listNameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.saveListModal();
      if (e.key === "Escape") this.closeListModal();
    });

    this.ui.addBtn.addEventListener("click", () => this.openModal());
    this.ui.closeModalBtn.addEventListener("click", () => this.closeModal());
    this.ui.cancelModalBtn.addEventListener("click", () => this.closeModal());
    this.ui.modal.addEventListener("click", (e) => {
      if (e.target === this.ui.modal) this.closeModal();
    });

    this.ui.modalTicker.addEventListener("input", (e) => {
      if (this.repo.isFormula(e.target.value)) {
        this.ui.modalSource.value = "formula";
      }
    });

    this.ui.saveModalBtn.addEventListener("click", () => this.saveFromModal());
    [this.ui.modalTicker, this.ui.modalName].forEach((inp) => {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.saveFromModal();
        if (e.key === "Escape") this.closeModal();
      });
    });

    this.ui.exportBtn.addEventListener("click", () => this.exportWatchlists());
    this.ui.importBtn.addEventListener("click", () =>
      this.ui.importInput.click(),
    );
    this.ui.importInput.addEventListener("change", (e) => {
      this.importWatchlists(e.target.files[0]);
      e.target.value = ""; // Сбрасываем input, чтобы можно было повторно импортировать тот же файл
    });
  }

  _loadState() {
    try {
      const savedV2 = localStorage.getItem(this.storageKey);
      if (savedV2) {
        const parsed = JSON.parse(savedV2);
        if (parsed && Array.isArray(parsed.lists) && parsed.lists.length > 0) {
          return parsed;
        }
      }

      const savedV1 = localStorage.getItem(this.legacyKey);
      if (savedV1) {
        const oldItems = JSON.parse(savedV1);
        if (Array.isArray(oldItems) && oldItems.length > 0) {
          const migrated = {
            activeId: "list_default",
            lists: [{ id: "list_default", name: "Основной", items: oldItems }],
          };
          localStorage.setItem(this.storageKey, JSON.stringify(migrated));
          return migrated;
        }
      }
    } catch (e) {}

    return {
      activeId: "list_main",
      lists: [
        {
          id: "list_main",
          name: "Основной",
          items: [
            { source: "moex_shares", ticker: "SBER", name: "" },
            { source: "moex_shares", ticker: "GAZP", name: "" },
            { source: "moex_shares", ticker: "LKOH", name: "" },
            { source: "moex_shares", ticker: "YDEX", name: "" },
            { source: "moex_index", ticker: "IMOEX", name: "Индекс МосБиржи" },
          ],
        },
        {
          id: "list_formulas",
          name: "Формулы и спреды",
          items: [
            {
              source: "formula",
              ticker: "TATNP/TATN",
              name: "Татнефть Преф/Обычка",
            },
            {
              source: "formula",
              ticker: "SBERP/SBER",
              name: "Сбер Преф/Обычка",
            },
          ],
        },
      ],
    };
  }

  _saveState() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.state));
    } catch (e) {}
  }

  openListModal(mode) {
    this.listModalMode = mode;
    if (mode === "rename") {
      this.ui.listModalTitle.textContent = "Переименовать список";
      this.ui.listNameInput.value = this.activeList.name;
    } else {
      this.ui.listModalTitle.textContent = "Новый список Watchlist";
      this.ui.listNameInput.value = "";
    }

    this.ui.listModal.style.display = "flex";
    this.ui.listNameInput.focus();
    this.ui.listNameInput.select();
  }

  closeListModal() {
    this.ui.listModal.style.display = "none";
  }

  saveListModal() {
    const name = this.ui.listNameInput.value.trim();
    if (!name) {
      this.ui.listNameInput.focus();
      return;
    }

    if (this.listModalMode === "rename") {
      this.activeList.name = name;
      this.onStatus(`Список переименован в «${name}».`);
    } else {
      const newId = "list_" + Date.now();
      this.state.lists.push({ id: newId, name, items: [] });
      this.state.activeId = newId;
      this.onStatus(`Создан новый список «${name}».`);
    }

    this._saveState();
    this.render();
    this.closeListModal();
  }

  deleteActiveList() {
    if (this.state.lists.length <= 1) {
      this.onStatus("Нельзя удалить единственный список Watchlist.");
      return;
    }

    const deletedName = this.activeList.name;
    this.state.lists = this.state.lists.filter(
      (l) => l.id !== this.state.activeId,
    );
    this.state.activeId = this.state.lists.id;

    this._saveState();
    this.render();
    this.refreshQuotes();
    this.onStatus(`Список «${deletedName}» удалён.`);
  }

  openModal() {
    const current = this.getCurrentSelection();
    const ticker = current.ticker.trim().toUpperCase();
    const source = this.repo.resolveProviderKey(current.source, ticker);

    this.ui.modalSource.value = source;
    this.ui.modalTicker.value = ticker;
    this.ui.modalName.value = "";

    this.ui.modal.style.display = "flex";
    this.ui.modalTicker.focus();
    this.ui.modalTicker.select();
  }

  closeModal() {
    this.ui.modal.style.display = "none";
  }

  saveFromModal() {
    const ticker = this.ui.modalTicker.value.trim().toUpperCase();
    if (!ticker) {
      this.ui.modalTicker.focus();
      return;
    }

    const source = this.repo.resolveProviderKey(
      this.ui.modalSource.value,
      ticker,
    );
    const customName = this.ui.modalName.value.trim();
    const list = this.activeList;

    const idx = list.items.findIndex(
      (item) => item.source === source && item.ticker === ticker,
    );
    if (idx !== -1) {
      list.items[idx].name = customName;
      this.onStatus(
        `Обновлено название для ${ticker} в списке «${list.name}».`,
      );
    } else {
      list.items.push({ source, ticker, name: customName });
      this.onStatus(
        `«${customName || ticker}» добавлен в список «${list.name}».`,
      );
    }

    this._saveState();
    this.render();
    this.refreshQuotes();
    this.closeModal();
  }

  remove(source, ticker) {
    const list = this.activeList;
    list.items = list.items.filter(
      (item) => !(item.source === source && item.ticker === ticker),
    );
    this._saveState();
    this.render();
  }

  async refreshQuotes() {
    const grouped = { moex_shares: [], moex_index: [] };
    const formulas = [];
    const formulaProvider = this.repo.providers.formula;

    const addToGroup = (sourceKey, symbol) => {
      if (!grouped[sourceKey]) grouped[sourceKey] = [];
      if (!grouped[sourceKey].includes(symbol)) {
        grouped[sourceKey].push(symbol);
      }
    };

    for (const item of this.items) {
      if (item.source === "formula" || this.repo.isFormula(item.ticker)) {
        formulas.push(item);
        const tokens = formulaProvider.extractTokens(item.ticker);
        for (const rawToken of tokens) {
          const parsed = formulaProvider.parseToken(rawToken);
          for (const sourceKey of parsed.candidateKeys) {
            addToGroup(sourceKey, parsed.symbol);
          }
        }
      } else {
        addToGroup(item.source, item.ticker);
      }
    }

    // 1. Запрашиваем котировки по каждому задействованному провайдеру
    const pricesBySourceAndSymbol = {}; // { 'moex_shares:SBER': 310.5 }
    for (const [sourceKey, symbols] of Object.entries(grouped)) {
      const provider = this.repo.providers[sourceKey];
      if (
        !provider ||
        typeof provider.fetchQuotes !== "function" ||
        symbols.length === 0
      )
        continue;

      try {
        const quotes = await provider.fetchQuotes(symbols);
        for (const [symbol, data] of Object.entries(quotes)) {
          this.quotesMap[`${sourceKey}:${symbol}`] = data;
          if (data && data.price !== null && data.price !== undefined) {
            pricesBySourceAndSymbol[`${sourceKey}:${symbol}`] = Number(
              data.price,
            );
          }
        }
      } catch (e) {}
    }

    // 2. Вычисляем значения формул в Watchlist с учётом префиксов
    for (const item of formulas) {
      const tokens = formulaProvider.extractTokens(item.ticker);
      const valuesObj = {};

      for (const rawToken of tokens) {
        const parsed = formulaProvider.parseToken(rawToken);
        for (const sourceKey of parsed.candidateKeys) {
          const price =
            pricesBySourceAndSymbol[`${sourceKey}:${parsed.symbol}`];
          if (price !== undefined) {
            valuesObj[parsed.rawToken] = price;
            break;
          }
        }
      }

      const val = formulaProvider.evaluateExpression(item.ticker, valuesObj);
      if (val !== null) {
        this.quotesMap[`formula:${item.ticker}`] = {
          price: Number(val.toFixed(4)),
          changePercent: null,
        };
      }
    }

    this.render();
  }

  _formatVolume(vol) {
    if (vol === null || vol === undefined) return "";
    if (vol >= 1e9) return (vol / 1e9).toFixed(2) + "B";
    if (vol >= 1e6) return (vol / 1e6).toFixed(2) + "M";
    if (vol >= 1e3) return (vol / 1e3).toFixed(1) + "K";
    return vol.toLocaleString("ru-RU");
  }

  render() {
    if (this.ui.listSelect) {
      this.ui.listSelect.innerHTML = "";
      for (const list of this.state.lists) {
        const opt = document.createElement("option");
        opt.value = list.id;
        opt.textContent = `${list.name} (${list.items.length})`;
        if (list.id === this.state.activeId) opt.selected = true;
        this.ui.listSelect.appendChild(opt);
      }
    }

    const container = this.ui.body;
    if (!container) return;

    const current = this.getCurrentSelection();
    const currentTicker = current.ticker.trim().toUpperCase();
    const currentSource = this.repo.resolveProviderKey(
      current.source,
      currentTicker,
    );

    container.innerHTML = "";

    if (this.items.length === 0) {
      container.innerHTML = `<div style="padding: 20px 12px; text-align: center; color: #5d606b; font-size: 13px;">Список пуст.<br>Нажмите <b>＋</b> в верхней панели, чтобы добавить тикер или формулу.</div>`;
      return;
    }

    for (const item of this.items) {
      const row = document.createElement("div");
      const isActive =
        item.source === currentSource && item.ticker === currentTicker;
      row.className = "watch-row" + (isActive ? " active" : "");

      const quote = this.quotesMap[`${item.source}:${item.ticker}`];
      const priceText =
        quote && quote.price !== null && quote.price !== undefined
          ? quote.price
          : "—";

      let changeText = "";
      let colorClass = "flat";
      if (
        quote &&
        quote.changePercent !== null &&
        quote.changePercent !== undefined
      ) {
        const val = Number(quote.changePercent);
        const sign = val > 0 ? "+" : "";
        changeText = `${sign}${val.toFixed(2)}%`;
        colorClass = val > 0 ? "up" : val < 0 ? "down" : "flat";
      }

      let badge = "";
      if (item.source === "moex_index")
        badge = '<span class="watch-badge">IDX</span>';
      if (item.source === "formula")
        badge = '<span class="watch-badge" style="color:#64b5f6;">ƒx</span>';
      if (item.source === "file")
        badge = '<span class="watch-badge" style="color:#81c784;">FILE</span>';

      const hasRange =
        quote &&
        quote.low !== null &&
        quote.low !== undefined &&
        quote.high !== null &&
        quote.high !== undefined;

      const metaParts = [];
      if (
        quote &&
        quote.low !== null &&
        quote.low !== undefined &&
        quote.high !== null &&
        quote.high !== undefined
      ) {
        metaParts.push(`L:${quote.low} H:${quote.high}`);
      }
      if (
        quote &&
        quote.volume !== null &&
        quote.volume !== undefined &&
        quote.volume > 0
      ) {
        metaParts.push(`V:${this._formatVolume(quote.volume)}`);
      }

      const rangeText =
        metaParts.length > 0
          ? `<div class="watch-range" title="Мин/Макс и объём торгов в шт. за день">${metaParts.join(" · ")}</div>`
          : "";

      const titleText = item.name ? item.name : item.ticker;
      const subText = item.name
        ? `<div class="watch-sub" title="${item.ticker}">${item.ticker}</div>`
        : "";

      row.innerHTML = `
                <div class="watch-left">
                    <div class="watch-ticker">${titleText} ${badge}</div>
                    ${subText}
                    ${rangeText}
                </div>
                <div class="watch-right">
                    <div class="watch-quotes">
                        <div class="watch-price">${priceText}</div>
                        <div class="watch-change ${colorClass}">${changeText}</div>
                    </div>
                    <span class="watch-del" title="Удалить">×</span>
                </div>
            `;

      row.addEventListener("click", (e) => {
        if (e.target.classList.contains("watch-del")) return;
        this.onSelect(item.source, item.ticker);
      });

      row.querySelector(".watch-del").addEventListener("click", (e) => {
        e.stopPropagation();
        this.remove(item.source, item.ticker);
      });

      container.appendChild(row);
    }
  }

  exportWatchlists() {
    const dataStr = JSON.stringify(this.state, null, 2);
    const blob = new Blob([dataStr], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `moex_watchlists_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();

    URL.revokeObjectURL(url);
    this.onStatus(
      `Экспортировано списков Watchlist: ${this.state.lists.length}.`,
    );
  }

  async importWatchlists(file) {
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);

      if (
        !parsed ||
        !Array.isArray(parsed.lists) ||
        parsed.lists.length === 0
      ) {
        throw new Error("Неверный формат файла Watchlist.");
      }

      const isValid = parsed.lists.every(
        (list) => list.id && list.name && Array.isArray(list.items),
      );
      if (!isValid) {
        throw new Error("Повреждена структура списков в файле.");
      }

      const shouldMerge = this.ui.mergeCheck
        ? this.ui.mergeCheck.checked
        : true;

      if (shouldMerge) {
        let addedLists = 0;
        let addedItems = 0;

        for (const incList of parsed.lists) {
          const incName = incList.name.trim();
          // Ищем совпадение по названию списка (без учёта регистра)
          const existingList = this.state.lists.find(
            (l) => l.name.trim().toLowerCase() === incName.toLowerCase(),
          );

          if (existingList) {
            for (const incItem of incList.items) {
              if (!incItem.source || !incItem.ticker) continue;
              const tickerUpper = incItem.ticker.trim().toUpperCase();
              const existingItem = existingList.items.find(
                (it) =>
                  it.source === incItem.source && it.ticker === tickerUpper,
              );

              if (!existingItem) {
                existingList.items.push({
                  source: incItem.source,
                  ticker: tickerUpper,
                  name: incItem.name || "",
                });
                addedItems++;
              } else if (incItem.name && !existingItem.name) {
                existingItem.name = incItem.name;
              }
            }
          } else {
            const cleanItems = incList.items
              .filter((it) => it.source && it.ticker)
              .map((it) => ({
                source: it.source,
                ticker: it.ticker.trim().toUpperCase(),
                name: it.name || "",
              }));

            this.state.lists.push({
              id:
                "list_" +
                Date.now() +
                "_" +
                Math.random().toString(36).slice(2, 6),
              name: incName,
              items: cleanItems,
            });
            addedLists++;
            addedItems += cleanItems.length;
          }
        }

        this.onStatus(
          `Объединение завершено: +${addedLists} списков, +${addedItems} инструментов.`,
        );
      } else {
        const hasActive = parsed.lists.some((l) => l.id === parsed.activeId);
        if (!hasActive) {
          parsed.activeId = parsed.lists.id;
        }
        this.state = parsed;
        this.onStatus(
          `Списки заменены из файла (всего списков: ${this.state.lists.length}).`,
        );
      }

      this._saveState();
      this.render();
      this.refreshQuotes();
    } catch (err) {
      this.onStatus(`Ошибка импорта: ${err.message}`);
    }
  }

  addItem(source, ticker, customName = "") {
    const list = this.activeList;
    const cleanTicker = ticker.trim().toUpperCase();
    const idx = list.items.findIndex(
      (it) => it.source === source && it.ticker === cleanTicker,
    );

    if (idx !== -1) {
      if (customName) list.items[idx].name = customName;
    } else {
      list.items.push({ source, ticker: cleanTicker, name: customName });
    }

    this._saveState();
    this.render();
  }

  getItemName(source, ticker) {
    const cleanTicker = (ticker || "").trim().toUpperCase();
    const found = this.activeList.items.find(
      (it) => it.source === source && it.ticker === cleanTicker,
    );
    return found && found.name ? found.name : "";
  }
}
