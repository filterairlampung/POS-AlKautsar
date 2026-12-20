/**
 * ============================================================================
 * POS AL-KAUTSAR BUMINDO v3.4 — KOMPONEN PENCARIAN KETIK (SEARCHABLE COMBOBOX)
 * File: js/combobox.js
 * ============================================================================
 * Progressive enhancement ringan (Vanilla JS, tanpa library eksternal) untuk
 * mengubah elemen <select> panjang (Master Barang & Direktori Pelanggan) menjadi
 * kotak pencarian ketik yang ramah sentuh di Android, iOS Safari, dan Desktop.
 *
 * Fitur Utama:
 * - Mempertahankan <select> asli di DOM agar seluruh pembacaan `.value`,
 *   `.options[selectedIndex]`, `onchange="..."`, dan `addEventListener('change')`
 *   tetap kompatibel 100% tanpa memecah logika modul lain.
 * - MutationObserver otomatis menyinkronkan ulang daftar saat `sel.innerHTML`
 *   diisi ulang secara asinkron dari API.
 * - Hook setter `.value` & `.selectedIndex` + listener `form.reset()` agar
 *   perubahan nilai via kode JS langsung tercermin di input pencarian.
 * - Penanganan sentuh hibrida (`pointerdown` + `click`): mencegah bug ghost-blur
 *   saat memilih opsi tanpa mematikan momentum-scroll jari di layar HP.
 */

window.POS_COMBOBOX = (function () {
  "use strict";

  const DEFAULT_TARGETS = [
    { id: "mutasi-barang-select", placeholder: "Ketik cari nama / kode barang..." },
    { id: "mulai-barang-select", placeholder: "Ketik cari barang muatan..." },
    { id: "biaya-id-barang", placeholder: "Ketik cari tabung / media / sparepart..." },
    { id: "mutasi-picker-barang", placeholder: "Ketik cari barang stok cabang asal..." },
    { id: "mulai-pelanggan-select", placeholder: "Ketik cari nama pelanggan / kategori..." },
    { id: "damiu-pelanggan-id", placeholder: "Ketik cari pelanggan di direktori..." }
  ];

  const instances = new Map();

  const nativeValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  const nativeIndexDesc = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "selectedIndex"
  );

  function escapeHtml(str) {
    return String(str === null || str === undefined ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function highlightTokens(text, tokens) {
    const raw = String(text || "");
    if (!tokens || tokens.length === 0) return escapeHtml(raw);
    const escapedTokens = tokens
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .filter(Boolean);
    if (escapedTokens.length === 0) return escapeHtml(raw);

    const regex = new RegExp(`(${escapedTokens.join("|")})`, "ig");
    const parts = raw.split(regex);
    return parts
      .map((part, idx) =>
        idx % 2 === 1
          ? `<mark class="pos-cbx-mark">${escapeHtml(part)}</mark>`
          : escapeHtml(part)
      )
      .join("");
  }

  function isPlaceholderOption(opt) {
    if (!opt) return false;
    return String(opt.value || "") === "" && /^--\s*/.test(String(opt.textContent || "").trim());
  }

  function hookSelectProperties(selectEl, onProgrammaticChange) {
    if (selectEl._posCbxHooked) return;
    selectEl._posCbxHooked = true;

    if (nativeValueDesc && nativeValueDesc.get && nativeValueDesc.set) {
      Object.defineProperty(selectEl, "value", {
        configurable: true,
        enumerable: true,
        get() {
          return nativeValueDesc.get.call(this);
        },
        set(val) {
          nativeValueDesc.set.call(this, val);
          onProgrammaticChange();
        }
      });
    }

    if (nativeIndexDesc && nativeIndexDesc.get && nativeIndexDesc.set) {
      Object.defineProperty(selectEl, "selectedIndex", {
        configurable: true,
        enumerable: true,
        get() {
          return nativeIndexDesc.get.call(this);
        },
        set(idx) {
          nativeIndexDesc.set.call(this, idx);
          onProgrammaticChange();
        }
      });
    }
  }

  function enhance(selectOrId, opts = {}) {
    const selectEl =
      typeof selectOrId === "string" ? document.getElementById(selectOrId) : selectOrId;
    if (!selectEl || selectEl.tagName !== "SELECT") return null;

    if (instances.has(selectEl.id) && selectEl._posCbxInstance) {
      selectEl._posCbxInstance.refresh();
      return selectEl._posCbxInstance;
    }

    const placeholder =
      opts.placeholder ||
      selectEl.getAttribute("data-cbx-placeholder") ||
      "Ketik untuk mencari...";

    // Sembunyikan <select> asli secara aksesibel (tetap di DOM)
    selectEl.classList.add("pos-cbx-native-hidden");
    selectEl.tabIndex = -1;
    selectEl.setAttribute("aria-hidden", "true");

    const wrap = document.createElement("div");
    wrap.className = "pos-cbx-wrap";
    wrap.setAttribute("data-for-select", selectEl.id || "");

    wrap.innerHTML = `
      <div class="pos-cbx-control">
        <i class="fas fa-magnifying-glass pos-cbx-search-icon" aria-hidden="true"></i>
        <input
          type="text"
          class="pos-cbx-input"
          placeholder="${escapeHtml(placeholder)}"
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          role="combobox"
          aria-expanded="false"
          aria-autocomplete="list"
        />
        <button type="button" class="pos-cbx-clear" title="Kosongkan pilihan" aria-label="Kosongkan pilihan" style="display:none;">
          <i class="fas fa-times"></i>
        </button>
        <button type="button" class="pos-cbx-toggle" title="Tampilkan daftar" aria-label="Tampilkan daftar" tabindex="-1">
          <i class="fas fa-chevron-down"></i>
        </button>
      </div>
      <div class="pos-cbx-list" role="listbox" style="display:none;"></div>
    `;

    selectEl.insertAdjacentElement("afterend", wrap);

    // Jika <label for="id-select"> diklik, arahkan fokus ke input pencarian
    if (selectEl.id) {
      const assocLabels = document.querySelectorAll(`label[for="${CSS.escape ? CSS.escape(selectEl.id) : selectEl.id}"]`);
      assocLabels.forEach((lbl) => {
        lbl.addEventListener("click", (ev) => {
          ev.preventDefault();
          inputEl.focus();
          openDropdown(true);
        });
      });
    }

    const inputEl = wrap.querySelector(".pos-cbx-input");
    const clearBtn = wrap.querySelector(".pos-cbx-clear");
    const toggleBtn = wrap.querySelector(".pos-cbx-toggle");
    const listEl = wrap.querySelector(".pos-cbx-list");

    let isOpen = false;
    let isFiltering = false;
    let activeHighlightIdx = -1;
    let filteredEntries = [];
    let interactingWithList = false;
    let interactTimer = null;

    function getOptionEntries() {
      const out = [];
      const options = selectEl.options;
      for (let i = 0; i < options.length; i++) {
        const opt = options[i];
        if (opt.disabled) continue;
        const label = String(opt.textContent || "").trim();
        const val = String(opt.value || "");
        const isPh = isPlaceholderOption(opt);
        out.push({
          optIndex: i,
          value: val,
          label,
          searchLower: `${label} ${val}`.toLowerCase(),
          isPlaceholder: isPh
        });
      }
      return out;
    }

    function getSelectedLabel() {
      const idx = selectEl.selectedIndex;
      if (idx < 0 || !selectEl.options[idx]) return "";
      const opt = selectEl.options[idx];
      if (isPlaceholderOption(opt)) return "";
      if (String(opt.value || "") === "" && selectEl.options.length > 1 && idx === 0) {
        // Jika opsi pertama kosong ("-- Pilih ... --"), tampilkan placeholder di input kosong
        return "";
      }
      return String(opt.textContent || "").trim();
    }

    function updateClearButton() {
      const hasText = Boolean(inputEl.value.trim());
      const hasVal = Boolean(selectEl.value);
      clearBtn.style.display = !selectEl.disabled && (hasText || hasVal) ? "inline-flex" : "none";
      inputEl.disabled = Boolean(selectEl.disabled);
      toggleBtn.disabled = Boolean(selectEl.disabled);
    }

    function syncFromSelect() {
      if (isFiltering && document.activeElement === inputEl) {
        updateClearButton();
        return;
      }
      inputEl.value = getSelectedLabel();
      const firstOpt = selectEl.options[0];
      if (firstOpt && isPlaceholderOption(firstOpt) && !opts.placeholder) {
        inputEl.placeholder = String(firstOpt.textContent || "")
          .replace(/^--\s*|\s*--$/g, "")
          .trim();
      }
      updateClearButton();
    }

    function renderList(showAll = false) {
      const allEntries = getOptionEntries();
      const rawQuery = showAll ? "" : String(inputEl.value || "").trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];

      filteredEntries = allEntries.filter((entry) => {
        if (entry.isPlaceholder && tokens.length > 0) return false;
        if (tokens.length === 0) return true;
        return tokens.every((tk) => entry.searchLower.includes(tk));
      });

      if (filteredEntries.length === 0) {
        activeHighlightIdx = -1;
        listEl.innerHTML = `<div class="pos-cbx-empty">Tidak ditemukan hasil untuk "<b>${escapeHtml(inputEl.value.trim())}</b>"</div>`;
        return;
      }

      const currentVal = String(selectEl.value || "");
      if (activeHighlightIdx < 0 || activeHighlightIdx >= filteredEntries.length) {
        const curPos = filteredEntries.findIndex((e) => e.value === currentVal && !e.isPlaceholder);
        activeHighlightIdx = curPos >= 0 ? curPos : 0;
      }

      // Batasi render DOM maksimal 120 item agar tetap instan di HP low-end
      const maxRender = 120;
      const visibleSlice = filteredEntries.slice(0, maxRender);
      const moreCount = filteredEntries.length - visibleSlice.length;

      listEl.innerHTML =
        visibleSlice
          .map((entry, idx) => {
            const isSelected = entry.value === currentVal && (!entry.isPlaceholder || currentVal === "");
            const isActive = idx === activeHighlightIdx;
            const cls = [
              "pos-cbx-item",
              isSelected ? "is-selected" : "",
              isActive ? "is-active" : "",
              entry.isPlaceholder ? "is-placeholder" : ""
            ]
              .filter(Boolean)
              .join(" ");
            return `
              <div class="${cls}" role="option" data-entry-idx="${idx}" aria-selected="${isSelected ? "true" : "false"}">
                ${highlightTokens(entry.label, tokens)}
              </div>
            `;
          })
          .join("") +
        (moreCount > 0
          ? `<div class="pos-cbx-more">+${moreCount} lainnya — ketik lebih spesifik untuk menyaring</div>`
          : "");
    }

    function openDropdown(showAll = false) {
      if (selectEl.disabled) return;
      isOpen = true;
      wrap.classList.add("is-open");
      inputEl.setAttribute("aria-expanded", "true");
      renderList(showAll);
      listEl.style.display = "block";

      const selectedItem = listEl.querySelector(".pos-cbx-item.is-active, .pos-cbx-item.is-selected");
      if (selectedItem && typeof selectedItem.scrollIntoView === "function") {
        selectedItem.scrollIntoView({ block: "nearest" });
      }
    }

    function closeDropdown(restoreText = true) {
      isOpen = false;
      isFiltering = false;
      activeHighlightIdx = -1;
      wrap.classList.remove("is-open");
      inputEl.setAttribute("aria-expanded", "false");
      listEl.style.display = "none";
      if (restoreText) {
        syncFromSelect();
      }
    }

    function commitEntry(entry) {
      if (!entry) return;
      const prevIdx = selectEl.selectedIndex;
      const prevVal = selectEl.value;

      if (nativeIndexDesc && nativeIndexDesc.set) {
        nativeIndexDesc.set.call(selectEl, entry.optIndex);
      } else {
        selectEl.selectedIndex = entry.optIndex;
      }

      isFiltering = false;
      syncFromSelect();
      closeDropdown(false);

      if (selectEl.selectedIndex !== prevIdx || selectEl.value !== prevVal) {
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }

    function clearSelection() {
      const hasEmptyOpt = Array.from(selectEl.options).findIndex((o) => String(o.value || "") === "");
      if (hasEmptyOpt >= 0) {
        if (nativeIndexDesc && nativeIndexDesc.set) {
          nativeIndexDesc.set.call(selectEl, hasEmptyOpt);
        } else {
          selectEl.selectedIndex = hasEmptyOpt;
        }
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
      inputEl.value = "";
      isFiltering = true;
      activeHighlightIdx = 0;
      updateClearButton();
      inputEl.focus();
      openDropdown(true);
    }

    // --- Event Listeners Input ---
    inputEl.addEventListener("focus", () => {
      // Pilih seluruh teks saat fokus agar kasir bisa langsung mengetik kata baru tanpa hapus manual
      if (inputEl.value) {
        try {
          inputEl.select();
        } catch (e) {}
      }
      openDropdown(true);
    });

    inputEl.addEventListener("click", () => {
      if (!isOpen) openDropdown(true);
    });

    inputEl.addEventListener("input", () => {
      isFiltering = true;
      activeHighlightIdx = 0;
      updateClearButton();
      openDropdown(false);
    });

    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (!isOpen) {
          openDropdown(true);
          return;
        }
        if (filteredEntries.length > 0) {
          activeHighlightIdx = (activeHighlightIdx + 1) % Math.min(filteredEntries.length, 120);
          renderList(!isFiltering);
          const activeEl = listEl.querySelector(".pos-cbx-item.is-active");
          if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (!isOpen) {
          openDropdown(true);
          return;
        }
        if (filteredEntries.length > 0) {
          const maxIdx = Math.min(filteredEntries.length, 120);
          activeHighlightIdx = (activeHighlightIdx - 1 + maxIdx) % maxIdx;
          renderList(!isFiltering);
          const activeEl = listEl.querySelector(".pos-cbx-item.is-active");
          if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
        }
      } else if (e.key === "Enter") {
        if (isOpen) {
          e.preventDefault();
          if (filteredEntries.length > 0) {
            const idx = activeHighlightIdx >= 0 ? activeHighlightIdx : 0;
            commitEntry(filteredEntries[idx]);
          } else {
            closeDropdown(true);
          }
        }
      } else if (e.key === "Escape") {
        if (isOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeDropdown(true);
        }
      }
    });

    inputEl.addEventListener("blur", () => {
      setTimeout(() => {
        if (interactingWithList) return;
        if (wrap.contains(document.activeElement)) return;
        closeDropdown(true);
      }, 140);
    });

    // --- Event Listeners Tombol Clear & Toggle ---
    const guardControlPointer = (e) => {
      interactingWithList = true;
      clearTimeout(interactTimer);
      interactTimer = setTimeout(() => {
        interactingWithList = false;
      }, 350);
      if (!e.pointerType || e.pointerType === "mouse") {
        e.preventDefault();
      }
    };

    clearBtn.addEventListener("pointerdown", guardControlPointer);
    clearBtn.addEventListener("click", (e) => {
      e.preventDefault();
      clearSelection();
    });

    toggleBtn.addEventListener("pointerdown", guardControlPointer);
    toggleBtn.addEventListener("click", (e) => {
      e.preventDefault();
      if (isOpen) {
        closeDropdown(true);
      } else {
        inputEl.focus();
        openDropdown(true);
      }
    });

    // --- Event Listeners Daftar Opsi (Ramah Sentuh Android & iOS + Mouse Desktop) ---
    listEl.addEventListener("pointerdown", (e) => {
      interactingWithList = true;
      clearTimeout(interactTimer);
      interactTimer = setTimeout(() => {
        interactingWithList = false;
      }, 450);

      // Pada mouse desktop: cegah blur input; pada layar sentuh: izinkan native scroll jari
      if (!e.pointerType || e.pointerType === "mouse") {
        e.preventDefault();
      }
    });

    listEl.addEventListener("click", (e) => {
      const itemEl = e.target.closest(".pos-cbx-item");
      interactingWithList = false;
      if (!itemEl) return;
      const idx = parseInt(itemEl.getAttribute("data-entry-idx"), 10);
      if (!isNaN(idx) && filteredEntries[idx]) {
        commitEntry(filteredEntries[idx]);
      }
    });

    // Tutup dropdown saat klik di luar komponen
    document.addEventListener("pointerdown", (e) => {
      if (!isOpen) return;
      if (!wrap.contains(e.target) && e.target !== selectEl) {
        closeDropdown(true);
      }
    });

    // Sinkronisasi otomatis saat <select> berubah via DOM / kode JS / form.reset()
    hookSelectProperties(selectEl, () => {
      syncFromSelect();
      if (isOpen) renderList(!isFiltering);
    });

    selectEl.addEventListener("change", () => {
      syncFromSelect();
    });

    if (selectEl.form) {
      selectEl.form.addEventListener("reset", () => {
        setTimeout(() => syncFromSelect(), 0);
      });
    }

    const mutObs = new MutationObserver(() => {
      syncFromSelect();
      if (isOpen) renderList(!isFiltering);
    });
    mutObs.observe(selectEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"]
    });

    syncFromSelect();

    const api = {
      id: selectEl.id,
      selectEl,
      inputEl,
      wrap,
      refresh: () => {
        syncFromSelect();
        if (isOpen) renderList(!isFiltering);
      },
      open: () => openDropdown(true),
      close: () => closeDropdown(true)
    };

    selectEl._posCbxInstance = api;
    if (selectEl.id) instances.set(selectEl.id, api);
    return api;
  }

  function refresh(id) {
    const inst = instances.get(id);
    if (inst) inst.refresh();
  }

  function refreshAll() {
    instances.forEach((inst) => inst.refresh());
  }

  function init() {
    DEFAULT_TARGETS.forEach((t) => {
      const el = document.getElementById(t.id);
      if (el) enhance(el, { placeholder: t.placeholder });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  return {
    TARGET_IDS: DEFAULT_TARGETS.map((t) => t.id),
    init,
    enhance,
    refresh,
    refreshAll
  };
})();
