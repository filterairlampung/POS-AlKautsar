/**
 * ============================================================================
 * POS AL-KAUTSAR BUMINDO v3.0 — MODUL OPERASIONAL RITEL INTI
 * File: js/retail.js
 * ============================================================================
 * Mencakup:
 * - Bootstrap & Ringkasan Beranda (cabang tunggal & mode Gabungan 'all')
 * - Kasir (cari, filter kategori, keranjang, diskon item/total, auto-harga khusus,
 *   mode Ngampas awal, idempotency anti klik ganda)
 * - Daftar Harga Khusus Pelanggan
 * - Arus Kas (Akun_Kas + Kode_COA dinamis) & Tutup Kas Laci
 * - Mutasi Stok Batch (MASUK/KELUAR + konversi satuan ke qtyPcs)
 * - Riwayat Transaksi & Arus Kas + Soft-Delete Void (khusus Manajer/Bos/Admin)
 * - Pengaturan Struk Cabang
 */

window.POS_RETAIL = (function () {
  "use strict";

  // ==========================================================================
  // STATE INTERNAL MODUL RITEL
  // ==========================================================================
  const state = {
    cabang: "korpri",
    isLoadingBootstrap: false,
    produk: [],
    hargaKhusus: [],
    pelanggan: [],
    pengaturan: {},
    appConfig: {},
    selectedKategori: "SEMUA",
    cart: [], // [{ id, nama, kategori, satuan, stok, hargaNormal, harga, qty }]
    activeCheckoutReqId: "",
    checkoutMdrManual: false,
    isSubmittingTrx: false,
    isSubmittingKas: false,
    isSubmittingPindahKas: false,
    pindahKasArah: "KAS_KE_REK_TOKO",
    isSubmittingMutasi: false,
    mutasiBatch: [], // [{ idBarang, namaBarang, qtyPcs, infoSatuan, keterangan }]
    konversiKeluar: [], // [{ idBarang, namaBarang, qty, satuan }]
    konversiMasuk: [], // [{ idBarang, namaBarang, qty, satuan }]
    riwayatTab: "trx",
    riwayatPeriod: "hari_ini", // "hari_ini" | "kemarin" | "semua"
    riwayatTrx: [],
    riwayatKas: [],
    riwayatStok: [],
    ringkasanKolomUang: null,
    // Cache lokal sesi untuk fallback pratinjau jika handler baca riwayat belum dipasang
    localSessionTrx: [],
    localSessionKas: [],
    voidTarget: null, // { type: 'trx' | 'kas', id, label, nominal, tanggal }
    editTarget: null,
    pendingInboxDraft: null, // Draft aktif dari Inbox Smart Paste WA
    masterBarangList: [],
    masterBarangBolehModal: false,
    masterBarangNextId: "",
    masterBarangKategoris: [],
    masterBarangSatuans: [],
    isSubmittingMasterBarang: false
  };

  // ==========================================================================
  // UTILITAS FORMAT, KEAMANAN HTML & ZONA WAKTU WIB
  // ==========================================================================

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatRupiah(angka) {
    const n = Math.round(Number(angka) || 0);
    return "Rp " + n.toLocaleString("id-ID");
  }

  function getTodayWibIso() {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(new Date());
    } catch (e) {
      return new Date().toISOString().slice(0, 10);
    }
  }
  function getYesterdayWibIso() {
    const todayIso = getTodayWibIso();
    const d = new Date(todayIso + "T12:00:00+07:00");
    d.setDate(d.getDate() - 1);
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(d);
  }

  function getNowWibTimeStr() {
    try {
      return new Intl.DateTimeFormat("id-ID", {
        timeZone: "Asia/Jakarta",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      })
        .format(new Date())
        .replace(/\./g, ":");
    } catch (e) {
      return new Date().toTimeString().slice(0, 8);
    }
  }

  function isoToDmy(isoStr) {
    if (!isoStr) return "";
    const parts = String(isoStr).trim().split("-");
    if (parts.length !== 3) return String(isoStr);
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function dmyToIso(dmyStr) {
    if (!dmyStr) return "";
    const s = String(dmyStr).trim();
    const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
      return `${isoMatch[1]}-${isoMatch[2].padStart(2, "0")}-${isoMatch[3].padStart(2, "0")}`;
    }
    const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (!dmyMatch) return "";
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, "0")}-${dmyMatch[1].padStart(2, "0")}`;
  }

  function getPengaturanValue(keys, fallback) {
    const p = state.pengaturan || {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (p[k] !== undefined && p[k] !== null && String(p[k]).trim() !== "") {
        return String(p[k]).trim();
      }
    }
    return fallback;
  }

  function isOperationalBranch() {
    const sess = window.POS_AUTH.getSession();
    return Boolean(sess && (sess.activeCabang === "korpri" || sess.activeCabang === "pringsewu"));
  }

  function ensureOperationalBranch(actionName) {
    if (isOperationalBranch()) return true;
    window.POS_AUTH.showToast(
      `Pilih cabang Korpri atau Pringsewu terlebih dahulu untuk ${actionName}.`,
      "error"
    );
    return false;
  }

  // ==========================================================================
  // 1. LIFECYCLE & BOOTSTRAP DATA
  // ==========================================================================

  async function onContextReady(session) {
    if (!session) return;
    state.cabang = session.activeCabang || "korpri";
    state.cart = [];
    state.editTarget = null;
    state.ringkasanKolomUang = null;
    updateKasirEditBanner();
    state.mutasiBatch = [];
    state.konversiKeluar = [];
    state.konversiMasuk = [];
    state.selectedKategori = "SEMUA";

    initStaticFormControls();
    const kuEl = document.getElementById("riwayat-kolom-uang");
    if (kuEl) {
      kuEl.innerHTML = '<p class="empty-state-text">Memuat ringkasan kas cabang...</p>';
    }
    await loadBootstrap();
  }

  function isRekTokoEnabledForBranch(cabang) {
    const target = cabang !== undefined ? cabang : state.cabang;
    if (window.POS_CONFIG && typeof window.POS_CONFIG.isRekeningTokoEnabled === "function") {
      return window.POS_CONFIG.isRekeningTokoEnabled(target);
    }
    return String(target || "").trim().toLowerCase() === "korpri";
  }

  function syncAkunKasDropdown(selectOrId, cabang, options) {
    const targetBranch = cabang !== undefined ? cabang : state.cabang;
    if (window.POS_CONFIG && typeof window.POS_CONFIG.syncAkunKasSelect === "function") {
      return window.POS_CONFIG.syncAkunKasSelect(selectOrId, targetBranch, options);
    }
    return "";
  }

  function syncBranchCashControls() {
    syncAkunKasDropdown("kas-akun-kas", state.cabang);
    syncAkunKasDropdown("checkout-akun-kas", state.cabang);

    const cardPindah = document.getElementById("card-pindah-kas-internal");
    if (cardPindah) {
      if (isRekTokoEnabledForBranch(state.cabang)) {
        cardPindah.style.display = "";
        setPindahKasArah(state.pindahKasArah || "KAS_KE_REK_TOKO");
      } else {
        cardPindah.style.display = "none";
      }
    }
  }

  function initStaticFormControls() {
    // Sinkronisasi dropdown Akun Kas & kartu Pindah Kas Internal sesuai cabang aktif
    syncBranchCashControls();

    // Isi pilihan COA sesuai kategori default Arus Kas
    populateCoaOptions();

    // Lengkapi opsi satuan mutasi stok (Pcs, Karung, Kardus, Bal, Paket)
    const satuanEl = document.getElementById("mutasi-satuan-mode");
    if (satuanEl) {
      satuanEl.innerHTML = [
        { val: "Pcs", label: "Pcs / Satuan" },
        { val: "Karung", label: "Karung / Sak" },
        { val: "Kardus", label: "Kardus / Dus" },
        { val: "Paket", label: "Paket / Set" }
      ]
        .map((s) => `<option value="${s.val}">${s.label}</option>`)
        .join("");
    }

    // Default penerima mutasi sesuai nama user aktif
    const sess = window.POS_AUTH.getSession();
    const penerimaEl = document.getElementById("mutasi-penerima");
    if (penerimaEl && sess && !penerimaEl.value) {
      penerimaEl.value = sess.namaLengkap || sess.username || "";
    }

    // Default rentang tanggal riwayat: hari ini WIB
    const todayIso = getTodayWibIso();
    const tglMulaiEl = document.getElementById("riwayat-tgl-mulai");
    const tglAkhirEl = document.getElementById("riwayat-tgl-akhir");
    if (tglMulaiEl && !tglMulaiEl.value) tglMulaiEl.value = todayIso;
    if (tglAkhirEl && !tglAkhirEl.value) tglAkhirEl.value = todayIso;
  }

  async function loadBootstrap() {
    const sess = window.POS_AUTH.getSession();
    if (!sess) return;

    state.cabang = sess.activeCabang || "korpri";
    state.isLoadingBootstrap = true;

    const statusEl = document.getElementById("home-branch-status");
    if (statusEl) {
      statusEl.textContent = "Memuat data dari server Google Apps Script...";
    }

    // Mode Gabungan ('all'): panggil Korpri & Pringsewu paralel sesuai kontrak requireBranch: true
    if (state.cabang === "all") {
      const [resKorpri, resPringsewu] = await Promise.all([
        window.POS_API.getBootstrapData("korpri"),
        window.POS_API.getBootstrapData("pringsewu")
      ]);

      state.isLoadingBootstrap = false;

      const prodKorpri = (resKorpri.sukses && resKorpri.data ? resKorpri.data.produk : []).map(
        (p) => Object.assign({ _cabang: "Korpri" }, p)
      );
      const prodPsw = (resPringsewu.sukses && resPringsewu.data ? resPringsewu.data.produk : []).map(
        (p) => Object.assign({ _cabang: "Pringsewu" }, p)
      );

      const pelKorpri = resKorpri.sukses && resKorpri.data ? resKorpri.data.pelanggan : [];
      const pelPsw = resPringsewu.sukses && resPringsewu.data ? resPringsewu.data.pelanggan : [];
      const khsKorpri = resKorpri.sukses && resKorpri.data ? resKorpri.data.hargaKhusus : [];
      const khsPsw = resPringsewu.sukses && resPringsewu.data ? resPringsewu.data.hargaKhusus : [];

      state.produk = [...prodKorpri, ...prodPsw];
      state.pelanggan = [...pelKorpri, ...pelPsw];
      state.hargaKhusus = [...khsKorpri, ...khsPsw];
      state.pengaturan = {};

      if (statusEl) {
        const okCount = (resKorpri.sukses ? 1 : 0) + (resPringsewu.sukses ? 1 : 0);
        statusEl.textContent =
          okCount === 2
            ? "Mode Gabungan aktif — Menampilkan akumulasi Korpri + Pringsewu."
            : "Mode Gabungan aktif — Sebagian data cabang gagal dimuat.";
      }

      renderHomeSummary();
      renderKasirKategoris();
      renderKasirProduk();
      renderHargaKhusus();
      renderMutasiSelect();
      window.dispatchEvent(
        new CustomEvent("pos:produkUpdated", {
          detail: { cabang: state.cabang, count: state.produk.length }
        })
      );
      return;
    }

    // Mode Cabang Operasional ('korpri' atau 'pringsewu')
    const res = await window.POS_API.getBootstrapData(state.cabang);
    state.isLoadingBootstrap = false;

    if (!res.sukses || !res.data) {
      if (statusEl) {
        statusEl.textContent = "Gagal memuat data cabang: " + (res.pesan || "Cek koneksi.");
      }
      window.POS_AUTH.showToast(res.pesan || "Gagal memuat data cabang.", "error");
      return;
    }

    state.produk = Array.isArray(res.data.produk) ? res.data.produk : [];
    state.hargaKhusus = Array.isArray(res.data.hargaKhusus) ? res.data.hargaKhusus : [];
    state.pelanggan = Array.isArray(res.data.pelanggan) ? res.data.pelanggan : [];
    state.pengaturan = res.data.pengaturan || {};
    state.appConfig = res.data.appConfig || {};

    const branchInfo = window.POS_CONFIG.BRANCHES[state.cabang];
    if (statusEl) {
      statusEl.textContent = `${branchInfo ? branchInfo.label : state.cabang.toUpperCase()} — Data sinkron (${getNowWibTimeStr()} WIB).`;
    }

    renderHomeSummary();
    renderKasirKategoris();
    renderKasirProduk();
    updateCartFooter();
    renderPelangganDatalist();
    renderHargaKhusus();
    renderMutasiSelect();
    renderMutasiBatchList();
    renderKonversiLists();
    fillPengaturanForm();
    window.dispatchEvent(
      new CustomEvent("pos:produkUpdated", {
        detail: { cabang: state.cabang, count: state.produk.length }
      })
    );
  }

  function onPageActivated(pageId) {
    if (pageId === "page-kasir") {
      renderKasirProduk();
      updateCartFooter();
    } else if (pageId === "page-harga-khusus") {
      renderHargaKhusus();
    } else if (pageId === "page-arus-kas") {
      syncBranchCashControls();
      populateCoaOptions();
    } else if (pageId === "page-mutasi-stok") {
      renderMutasiSelect();
      onMutasiJenisChange();
      updateMutasiPreview();
      renderMutasiBatchList();
      renderKonversiLists();
    } else if (pageId === "page-riwayat") {
      loadRiwayatOperasional();
    } else if (pageId === "page-pengaturan-struk") {
      fillPengaturanForm();
    } else if (pageId === "page-master-barang") {
      loadMasterBarangManage();
    }
  }

  async function refreshCurrentBranch() {
    if (window.POS_AUTH && typeof window.POS_AUTH.checkForAppUpdate === "function") {
      window.POS_AUTH.checkForAppUpdate();
    }
    const btn = document.getElementById("btn-topbar-refresh");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Memuat...</span>';
    }

    await loadBootstrap();

    const activeSection = document.querySelector(".page-section.active");
    if (activeSection && activeSection.id === "page-riwayat") {
      await loadRiwayatOperasional();
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-rotate"></i> <span>Refresh</span>';
    }
    window.POS_AUTH.showToast("Data cabang berhasil diperbarui.", "success");
  }

  // ==========================================================================
  // 2. BERANDA & ALERT STOK MENIPIS
  // ==========================================================================

  function renderHomeSummary() {
    const stokMenipis = state.produk.filter((p) => Number(p.stok) <= Number(p.batasMinimal || 10));

    const elProd = document.getElementById("home-stat-produk");
    const elTipis = document.getElementById("home-stat-menipis");
    const elPel = document.getElementById("home-stat-pelanggan");
    const elKhs = document.getElementById("home-stat-khusus");

    if (elProd) elProd.textContent = state.produk.length;
    if (elTipis) elTipis.textContent = stokMenipis.length;
    if (elPel) elPel.textContent = state.pelanggan.length;
    if (elKhs) elKhs.textContent = state.hargaKhusus.length;

    const alertBox = document.getElementById("alert-stok-home");
    const alertCount = document.getElementById("alert-stok-count");
    const alertList = document.getElementById("alert-stok-list");

    if (!alertBox || !alertList) return;

    if (stokMenipis.length === 0) {
      alertBox.style.display = "none";
      return;
    }

    alertBox.style.display = "block";
    if (alertCount) alertCount.textContent = stokMenipis.length;

    alertList.innerHTML = stokMenipis
      .sort((a, b) => Number(a.stok) - Number(b.stok))
      .map((item) => {
        const tagCabang = item._cabang ? `[${escapeHtml(item._cabang)}] ` : "";
        const statusStok =
          Number(item.stok) <= 0
            ? `<strong style="color:#dc2626;">HABIS (${item.stok})</strong>`
            : `<strong>Sisa ${item.stok} ${escapeHtml(item.satuan || "Pcs")}</strong>`;
        return `<li>${tagCabang}${escapeHtml(item.nama)} &mdash; ${statusStok} (Min. ${item.batasMinimal || 10})</li>`;
      })
      .join("");
  }

  function toggleAlertStok() {
    const body = document.getElementById("alert-stok-body");
    const chev = document.getElementById("alert-stok-chevron");
    if (!body) return;
    const isCollapsed = body.classList.toggle("collapsed");
    if (chev) {
      chev.className = isCollapsed ? "fas fa-chevron-down" : "fas fa-chevron-up";
    }
  }

  // ==========================================================================
  // 3. KASIR & KERANJANG BELANJA
  // ==========================================================================

  function renderKasirKategoris() {
    const container = document.getElementById("kasir-chip-container");
    if (!container) return;

    const kategoriSet = new Set(["SEMUA"]);
    state.produk.forEach((p) => {
      if (p.kategori) kategoriSet.add(p.kategori);
    });

    container.innerHTML = Array.from(kategoriSet)
      .map((kat) => {
        const active = kat === state.selectedKategori ? "active" : "";
        const label = kat === "SEMUA" ? "Semua Produk" : kat;
        return `<button type="button" class="chip ${active}" onclick="POS_RETAIL.selectKategori('${escapeHtml(kat)}')">${escapeHtml(label)}</button>`;
      })
      .join("");
  }

  function selectKategori(kat) {
    state.selectedKategori = kat;
    renderKasirKategoris();
    renderKasirProduk();
  }

  function renderKasirProduk() {
    const listEl = document.getElementById("kasir-produk-list");
    if (!listEl) return;

    if (!isOperationalBranch()) {
      listEl.innerHTML =
        '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu di atas untuk mulai bertransaksi.</p>';
      return;
    }

    const q = String((document.getElementById("kasir-search") || {}).value || "")
      .trim()
      .toLowerCase();

    const filtered = state.produk.filter((p) => {
      const matchKat = state.selectedKategori === "SEMUA" || p.kategori === state.selectedKategori;
      const matchQ =
        !q ||
        String(p.nama || "").toLowerCase().includes(q) ||
        String(p.id || "").toLowerCase().includes(q);
      return matchKat && matchQ;
    });

    if (filtered.length === 0) {
      listEl.innerHTML = '<p class="empty-state-text">Produk tidak ditemukan.</p>';
      return;
    }

    listEl.innerHTML = filtered
      .map((prod) => {
        const inCart = state.cart.find((c) => c.id === prod.id);
        const qty = inCart ? inCart.qty : 0;
        const stok = Number(prod.stok) || 0;
        const batas = Number(prod.batasMinimal) || 10;

        let stokBadge = `<span style="color:#15803d;">Stok: ${stok} ${escapeHtml(prod.satuan || "Pcs")}</span>`;
        if (stok <= 0) {
          stokBadge = `<span style="color:#dc2626; font-weight:700;">Stok Habis (${stok})</span>`;
        } else if (stok <= batas) {
          stokBadge = `<span style="color:#d97706; font-weight:600;">Stok Tipis: ${stok} ${escapeHtml(prod.satuan || "Pcs")}</span>`;
        }

        const controlHtml =
          qty > 0
            ? `
              <div class="qty-control">
                <button type="button" class="btn-qty" onclick="POS_RETAIL.changeCartQty('${escapeHtml(prod.id)}', -1)">&minus;</button>
                <input
                  type="number"
                  class="qty-input"
                  min="0"
                  value="${qty}"
                  onchange="POS_RETAIL.setCartQty('${escapeHtml(prod.id)}', this.value)"
                >
                <button type="button" class="btn-qty" onclick="POS_RETAIL.changeCartQty('${escapeHtml(prod.id)}', 1)">+</button>
              </div>
            `
            : `<button type="button" class="btn-tambah" onclick="POS_RETAIL.changeCartQty('${escapeHtml(prod.id)}', 1)"><i class="fas fa-plus"></i> Tambah</button>`;

        return `
          <div class="produk-item">
            <div class="produk-info">
              <h4>${escapeHtml(prod.nama)}</h4>
              <div class="produk-meta">${escapeHtml(prod.id)} &bull; ${escapeHtml(prod.kategori || "Umum")} &bull; ${stokBadge}</div>
              <p class="produk-price">${formatRupiah(prod.hargaJual)}</p>
            </div>
            ${controlHtml}
          </div>
        `;
      })
      .join("");
  }

  function changeCartQty(prodId, delta) {
    if (!ensureOperationalBranch("menambah barang ke keranjang")) return;

    const prod = state.produk.find((p) => p.id === prodId);
    if (!prod) return;

    const idx = state.cart.findIndex((c) => c.id === prodId);
    const currentQty = idx !== -1 ? state.cart[idx].qty : 0;
    const nextQty = currentQty + delta;

    setCartQty(prodId, nextQty);
  }

  function setCartQty(prodId, rawVal) {
    const prod = state.produk.find((p) => p.id === prodId);
    if (!prod) return;

    const qty = Math.max(0, parseInt(rawVal, 10) || 0);
    const idx = state.cart.findIndex((c) => c.id === prodId);

    if (qty <= 0) {
      if (idx !== -1) state.cart.splice(idx, 1);
    } else {
      if (qty > Number(prod.stok)) {
        window.POS_AUTH.showToast(
          `Perhatian: Qty ${prod.nama} (${qty}) melebihi stok tercatat (${prod.stok}).`,
          "info"
        );
      }
      if (idx !== -1) {
        state.cart[idx].qty = qty;
      } else {
        state.cart.push({
          id: prod.id,
          nama: prod.nama,
          kategori: prod.kategori,
          satuan: prod.satuan,
          stok: prod.stok,
          hargaNormal: Number(prod.hargaJual) || 0,
          harga: Number(prod.hargaJual) || 0,
          qty: qty
        });
      }
    }

    // Reset idempotency key karena isi keranjang berubah
    state.activeCheckoutReqId = "";
    renderKasirProduk();
    updateCartFooter();
  }

  function clearCart() {
    if (state.cart.length === 0) return;
    if (!window.confirm("Kosongkan semua barang di keranjang?")) return;
    state.cart = [];
    state.activeCheckoutReqId = "";
    renderKasirProduk();
    updateCartFooter();
  }

  function updateCartFooter() {
    const totalQty = state.cart.reduce((acc, item) => acc + item.qty, 0);
    const totalRp = state.cart.reduce((acc, item) => acc + item.qty * item.harga, 0);

    const itemEl = document.getElementById("kasir-total-item");
    const hargaEl = document.getElementById("kasir-total-harga");
    if (itemEl) itemEl.textContent = `${totalQty} item (${state.cart.length} produk)`;
    if (hargaEl) hargaEl.textContent = formatRupiah(totalRp);
  }

  function applyInboxDraft(draft) {
    if (!draft || typeof draft !== "object") return false;
    if (!ensureOperationalBranch("memproses pesanan WA ke kasir")) return false;

    const draftItems = Array.isArray(draft.items) ? draft.items : [];
    const unmatched = Array.isArray(draft.unmatchedItems) ? draft.unmatchedItems : [];
    const nextCart = [];
    const skipped = [];

    draftItems.forEach((it) => {
      const idTarget = String(it.idBarang || it.id || "").trim().toLowerCase();
      const namaTarget = String(it.namaBarang || it.nama || "").trim().toLowerCase();

      const prod = state.produk.find(
        (p) =>
          (idTarget && String(p.id || "").trim().toLowerCase() === idTarget) ||
          (namaTarget && String(p.nama || "").trim().toLowerCase() === namaTarget)
      );

      if (!prod) {
        skipped.push(it.namaBarang || it.idBarang || "Item");
        return;
      }

      const qty = Math.max(1, parseInt(it.qty, 10) || 1);
      const existing = nextCart.find((c) => c.id === prod.id);
      if (existing) {
        existing.qty += qty;
      } else {
        nextCart.push({
          id: prod.id,
          nama: prod.nama,
          kategori: prod.kategori,
          satuan: prod.satuan,
          stok: prod.stok,
          hargaNormal: Number(prod.hargaJual) || 0,
          harga: Number(prod.hargaJual) || 0,
          qty: qty
        });
      }
    });

    state.cart = nextCart;
    state.activeCheckoutReqId = "";
    state.pendingInboxDraft = draft;

    renderKasirProduk();
    updateCartFooter();

    if (nextCart.length === 0) {
      window.POS_AUTH.showToast(
        "Tidak ada item WA yang cocok dengan katalog cabang aktif. Pilih barang secara manual.",
        "error"
      );
      return false;
    }

    const totalUnmatched = skipped.length + unmatched.length;
    const msg =
      totalUnmatched > 0
        ? `${nextCart.length} produk WA masuk keranjang (${totalUnmatched} item belum cocok, cek catatan).`
        : `${nextCart.length} produk WA untuk "${draft.namaPelanggan || "Umum"}" masuk keranjang!`;
    window.POS_AUTH.showToast(msg, "success");
    return true;
  }

  // ==========================================================================
  // 4. MODAL CHECKOUT, AUTO HARGA KHUSUS, DISKON & MODE NGAMPAS
  // ==========================================================================

  function renderPelangganDatalist() {
    const dl = document.getElementById("datalist-pelanggan");
    if (!dl) return;

    const namesSet = new Set();
    state.pelanggan.forEach((p) => {
      if (p.nama) namesSet.add(p.nama);
    });
    state.hargaKhusus.forEach((k) => {
      if (k.pelangganAsli) namesSet.add(k.pelangganAsli);
    });

    dl.innerHTML = Array.from(namesSet)
      .sort()
      .map((nama) => `<option value="${escapeHtml(nama)}"></option>`)
      .join("");
  }

  function updateKasirEditBanner() {
    const banner = document.getElementById("kasir-edit-banner");
    const txt = document.getElementById("kasir-edit-banner-text");
    if (!banner) return;

    if (!state.editTarget) {
      banner.style.display = "none";
      return;
    }

    banner.style.display = "flex";
    if (txt) {
      txt.innerHTML = `<b>Mode Edit Nota ${escapeHtml(state.editTarget.idTrxLama)}</b> (${escapeHtml(state.editTarget.pelanggan)} &bull; ${escapeHtml(state.editTarget.tanggalDmy)}). Ubah barang/qty lalu klik <b>Bayar</b> untuk menyimpan revisi.`;
    }
  }

  async function startEditTransaksi(idTrx) {
    if (!window.POS_AUTH.canVoid()) {
      window.POS_AUTH.showToast("Hanya Manajer, Bos, dan Admin yang dapat mengedit transaksi.", "error");
      return;
    }
    if (!ensureOperationalBranch("mengedit transaksi")) return;

    window.POS_AUTH.showToast("Memuat data nota " + idTrx + " untuk diedit...", "info");
    const res = await window.POS_API.getDetailTransaksi(idTrx);
    if (!res.sukses || !res.data) {
      window.POS_AUTH.showToast(res.pesan || "Gagal memuat detail transaksi.", "error");
      return;
    }

    const d = res.data;
    if (d.isVoid) {
      window.POS_AUTH.showToast("Nota ini sudah di-Void dan tidak bisa diedit.", "error");
      return;
    }

    // Guard Frontend: Peringatan jika nota Hutang sudah pernah ada cicilan/pelunasan
    if (d.hasCicilanPiutang) {
      window.alert(
        `TIDAK DAPAT EDIT OTOMATIS\n\n` +
          `Nota Hutang ${d.idTrx} sudah memiliki pembayaran cicilan/pelunasan sebesar ${formatRupiah(d.totalCicilanPiutang)}.\n\n` +
          `Demi keamanan pembukuan, silakan Void pembayaran cicilan terkait di tab Riwayat Arus Kas terlebih dahulu sebelum mengedit nota ini.`
      );
      return;
    }

    const items = Array.isArray(d.items) ? d.items : [];
    if (items.length === 0) {
      window.POS_AUTH.showToast("Detail barang pada nota ini kosong.", "error");
      return;
    }

    // Isi ulang keranjang kasir dengan item & harga asli nota lama
    state.cart = items.map((it) => {
      const prod = state.produk.find((p) => p.id === it.id);
      return {
        id: it.id,
        nama: it.nama || (prod ? prod.nama : it.id),
        kategori: prod ? prod.kategori : "Umum",
        satuan: prod ? prod.satuan : "Pcs",
        stok: prod ? prod.stok : 0,
        hargaNormal: prod ? Number(prod.hargaJual) || Number(it.harga) : Number(it.harga),
        harga: Number(it.harga) || 0,
        qty: Math.max(1, Number(it.qty) || 1)
      };
    });

    const isNgampas =
      String(d.tipeTrx || "").toUpperCase() === "NGAMPAS" ||
      String(d.pelanggan || "").toUpperCase().includes("NGAMPAS") ||
      String(d.pelanggan || "").toUpperCase().includes("KANVAS");

    state.editTarget = {
      idTrxLama: d.idTrx,
      tanggalDmy: d.tanggal || "",
      tanggalIso: dmyToIso(d.tanggal),
      pelanggan: d.pelanggan || "Umum",
      pelangganId: d.pelangganId || "",
      metode: d.metode || "Tunai",
      akunKas: d.akunKas || "",
      status: d.status || "Lunas",
      tipeTrx: d.tipeTrx || (isNgampas ? "NGAMPAS" : "RITEL"),
      isNgampas: isNgampas,
      bayar: Number(d.bayar) || 0,
      diskonTotal: Number(d.diskonTotal) || 0
    };
    state.activeCheckoutReqId = "";

    updateKasirEditBanner();
    window.POS_AUTH.navigateTo("page-kasir");
    renderKasirProduk();
    updateCartFooter();
    window.POS_AUTH.showToast(
      `Nota ${d.idTrx} dimuat ke Kasir. Silakan ubah barang/pembayaran lalu klik Bayar.`,
      "success"
    );
  }

  function cancelEditTransaksi() {
    if (!state.editTarget) return;
    if (!window.confirm(`Batalkan edit nota ${state.editTarget.idTrxLama} dan kosongkan keranjang?`)) {
      return;
    }
    state.editTarget = null;
    state.cart = [];
    state.activeCheckoutReqId = "";
    updateKasirEditBanner();
    renderKasirProduk();
    updateCartFooter();
    window.POS_AUTH.showToast("Mode edit transaksi dibatalkan.", "info");
  }

  function openCheckoutModal() {
    if (!ensureOperationalBranch("memproses pembayaran")) return;
    if (state.cart.length === 0) {
      window.POS_AUTH.showToast("Keranjang masih kosong. Pilih barang terlebih dahulu.", "error");
      return;
    }

    // Siapkan 1 clientRequestId unik untuk sesi checkout ini (anti-duplikasi)
    if (!state.activeCheckoutReqId) {
      state.activeCheckoutReqId = window.POS_API.generateClientRequestId("TRX");
    }

    // Reset field checkout ke default aman
    const ngampasCb = document.getElementById("checkout-is-ngampas");
    const pelInput = document.getElementById("checkout-pelanggan");
    const pelIdInput = document.getElementById("checkout-pelanggan-id");
    const diskonEl = document.getElementById("checkout-diskon-total");
    const metodeEl = document.getElementById("checkout-metode");
    const statusEl = document.getElementById("checkout-status");
    const bayarEl = document.getElementById("checkout-bayar");
    const tglEl = document.getElementById("checkout-tanggal-custom");
    const hintEl = document.getElementById("checkout-khusus-hint");

    if (ngampasCb) ngampasCb.checked = false;
    if (pelInput) pelInput.value = "";
    if (pelIdInput) pelIdInput.value = "";
    if (diskonEl) diskonEl.value = 0;
    if (metodeEl) metodeEl.value = "Tunai";
    if (statusEl) statusEl.value = "Lunas";
    if (bayarEl) bayarEl.value = "";
    if (tglEl) tglEl.value = "";
    if (hintEl) hintEl.style.display = "none";

    const editWrap = document.getElementById("checkout-edit-reason-wrap");
    const editInfo = document.getElementById("checkout-edit-info-text");
    const editReasonEl = document.getElementById("checkout-edit-reason");
    const btnSimpan = document.getElementById("btn-simpan-transaksi");

    state.checkoutMdrManual = false;

    if (state.editTarget) {
      // Mode Edit: isi otomatis seluruh metadata nota lama & pertahankan harga item
      const et = state.editTarget;
      if (ngampasCb) ngampasCb.checked = Boolean(et.isNgampas);
      if (pelInput) pelInput.value = et.pelanggan === "Umum" ? "" : et.pelanggan;
      if (pelIdInput) pelIdInput.value = et.pelangganId || "";
      if (diskonEl) diskonEl.value = et.diskonTotal || 0;
      if (metodeEl) metodeEl.value = et.metode || "Tunai";
      onCheckoutMetodeChange();
      if (et.akunKas) {
        syncAkunKasDropdown("checkout-akun-kas", state.cabang, {
          preferredValue: et.akunKas,
          fallbackForRekToko: "Rekening Bunda"
        });
      }
      if (statusEl) statusEl.value = et.status || "Lunas";
      if (bayarEl) bayarEl.value = et.bayar || 0;
      if (tglEl) tglEl.value = et.tanggalIso || "";

      if (editWrap) editWrap.style.display = "block";
      if (editInfo) {
        editInfo.innerHTML = `<b>Mode Edit Nota ${escapeHtml(et.idTrxLama)}:</b> Nota lama akan otomatis di-Void (stok &amp; kas dikembalikan) lalu diterbitkan nota revisi baru.`;
      }
      if (editReasonEl) editReasonEl.value = "";
      if (btnSimpan) {
        btnSimpan.innerHTML = '<i class="fas fa-pen-to-square"></i> Simpan Revisi &amp; Cetak Struk';
      }

      renderCheckoutCartList();
      recalculateCheckout();
    } else {
      if (editWrap) editWrap.style.display = "none";
      if (editReasonEl) editReasonEl.value = "";
      if (btnSimpan) {
        btnSimpan.innerHTML = '<i class="fas fa-check-circle"></i> Simpan &amp; Cetak Struk';
      }

      // Mode Normal: kembalikan harga item ke harga normal sebelum pelanggan dipilih
      state.cart.forEach((item) => {
        item.harga = item.hargaNormal;
      });
      onCheckoutMetodeChange();

      // Jika berasal dari Inbox Smart Paste WA, isi otomatis nama pelanggan & terapkan Harga Khusus
      if (state.pendingInboxDraft && state.pendingInboxDraft.namaPelanggan && pelInput) {
        pelInput.value = state.pendingInboxDraft.namaPelanggan;
        onPelangganInputChange();
      } else {
        renderCheckoutCartList();
        recalculateCheckout();
      }
    }
    const modal = document.getElementById("modal-checkout");
    if (modal) {
      modal.classList.add("open");
      modal.style.display = "flex";
    }
  }

  function closeCheckoutModal() {
    const modal = document.getElementById("modal-checkout");
    if (modal) {
      modal.classList.remove("open");
      modal.style.display = "none";
    }
  }

  /**
   * Ekstrak nama pelanggan untuk pencocokan Harga Khusus (selaras dengan aturan 05_Core_Retail.gs).
   * Contoh Ngampas: "NGAMPAS Supir ke Toko Jaya" -> "Toko Jaya".
   */
  function extractCustomerNameForSpecialPrice(rawName, isNgampas) {
    const clean = String(rawName || "").trim();
    if (!clean) return "";
    const upper = clean.toUpperCase();
    const ngampasMode = isNgampas || upper.includes("NGAMPAS") || upper.includes("KANVAS");
    if (ngampasMode) {
      const parts = clean.split(/\s+ke\s+/i);
      return parts.length > 1 && parts[1].trim() !== "" ? parts[1].trim() : "";
    }
    return clean;
  }

  function onNgampasToggle() {
    const cb = document.getElementById("checkout-is-ngampas");
    const pelInput = document.getElementById("checkout-pelanggan");
    const statusEl = document.getElementById("checkout-status");
    const bayarEl = document.getElementById("checkout-bayar");
    const isNgampas = Boolean(cb && cb.checked);

    if (isNgampas) {
      if (statusEl) statusEl.value = "Hutang";
      if (bayarEl) bayarEl.value = 0;
      if (pelInput) {
        const curr = pelInput.value.trim();
        if (!curr) {
          pelInput.value = "NGAMPAS ";
        } else if (!curr.toUpperCase().includes("NGAMPAS")) {
          pelInput.value = `NGAMPAS ke ${curr}`;
        }
      }
    } else {
      if (statusEl) statusEl.value = "Lunas";
      if (pelInput && pelInput.value.trim().toUpperCase() === "NGAMPAS") {
        pelInput.value = "";
      }
    }

    onPelangganInputChange();
  }

  function onPelangganInputChange() {
    const pelInput = document.getElementById("checkout-pelanggan");
    const pelIdInput = document.getElementById("checkout-pelanggan-id");
    const ngampasCb = document.getElementById("checkout-is-ngampas");
    const hintEl = document.getElementById("checkout-khusus-hint");

    const rawName = pelInput ? pelInput.value.trim() : "";
    const isNgampas = Boolean(ngampasCb && ngampasCb.checked);
    const targetName = extractCustomerNameForSpecialPrice(rawName, isNgampas);
    const targetLower = targetName.toLowerCase();

    // Cari pelangganId jika cocok dengan master PELANGGAN
    const foundPel = state.pelanggan.find(
      (p) => String(p.nama || "").toLowerCase().trim() === targetLower
    );
    if (pelIdInput) pelIdInput.value = foundPel ? foundPel.pelangganId : "";

    // Terapkan auto-harga khusus jika tersedia
    let matchedCount = 0;
    state.cart.forEach((item) => {
      if (targetLower && targetLower !== "umum") {
        const sp = state.hargaKhusus.find(
          (k) => k.pelanggan === targetLower && k.idBarang === item.id
        );
        if (sp && Number(sp.harga) > 0) {
          item.harga = Number(sp.harga);
          matchedCount++;
          return;
        }
      }
      item.harga = item.hargaNormal;
    });

    if (hintEl) {
      if (matchedCount > 0) {
        hintEl.textContent = `Harga khusus diterapkan otomatis untuk ${matchedCount} item milik "${targetName}".`;
        hintEl.style.display = "block";
      } else {
        hintEl.style.display = "none";
      }
    }

    renderCheckoutCartList();
    recalculateCheckout();
  }

  function renderCheckoutCartList() {
    const listEl = document.getElementById("checkout-cart-list");
    if (!listEl) return;

    listEl.innerHTML = state.cart
      .map((item, idx) => {
        const sub = item.qty * item.harga;
        const isEdited = item.harga !== item.hargaNormal;
        const priceInfo = isEdited
          ? `<del style="color:#94a3b8; font-size:11px;">${formatRupiah(item.hargaNormal)}</del> <strong style="color:#0f766e;">${formatRupiah(item.harga)}</strong>`
          : `${formatRupiah(item.harga)}`;

        return `
          <div class="cart-item">
            <div>
              <strong>${escapeHtml(item.nama)}</strong>
              <div style="font-size:12px; color:#475569;">${item.qty} x ${priceInfo}</div>
              <span class="icon-diskon-item" onclick="POS_RETAIL.editCartItemPrice(${idx})">
                <i class="fas fa-tag"></i> Ubah Harga / Diskon Item
              </span>
            </div>
            <div style="text-align:right; font-weight:700; white-space:nowrap;">
              ${formatRupiah(sub)}
            </div>
          </div>
        `;
      })
      .join("");
  }

  function editCartItemPrice(index) {
    const item = state.cart[index];
    if (!item) return;

    const input = window.prompt(
      `Ubah harga satuan untuk "${item.nama}"\nHarga Normal: ${formatRupiah(item.hargaNormal)}`,
      String(item.harga)
    );
    if (input === null) return;

    const newPrice = Math.max(0, parseInt(String(input).replace(/[^\d]/g, ""), 10) || 0);
    if (newPrice <= 0) {
      window.POS_AUTH.showToast("Harga satuan harus lebih dari Rp 0.", "error");
      return;
    }

    item.harga = newPrice;
    renderCheckoutCartList();
    recalculateCheckout();
    updateCartFooter();
  }

  function onCheckoutMetodeChange() {
    const metode = (document.getElementById("checkout-metode") || {}).value || "Tunai";
    const akunEl = document.getElementById("checkout-akun-kas");
    if (!akunEl) return;

    const targetAkun =
      metode === "Tunai"
        ? "Kas Laci"
        : isRekTokoEnabledForBranch(state.cabang)
        ? "Rekening Toko"
        : "Rekening Bunda";
    syncAkunKasDropdown(akunEl, state.cabang, {
      preferredValue: targetAkun,
      fallbackForRekToko: "Rekening Bunda"
    });
    state.checkoutMdrManual = false; updateCheckoutMdrPreview(false);
  }

  function getQrisMdrConfig() {
    const rawPersen = getPengaturanValue(["QRIS_MDR_PERSEN"], "");
    const rawGratis = getPengaturanValue(["QRIS_MDR_GRATIS_MAKS"], "");
    const defaultPersen = state.cabang === "pringsewu" ? 0.7 : 0.3;
    const persen = rawPersen !== "" ? Math.max(0, parseFloat(String(rawPersen).replace(",", ".")) || 0) : defaultPersen;
    const gratisMaks = rawGratis !== "" ? Math.max(0, Math.round(Number(String(rawGratis).replace(/[^\d]/g, "")) || 0)) : 500000;
    return { persen, gratisMaks };
  }

  function calcQrisMdrAuto(nominal) {
    const nom = Math.max(0, Math.round(Number(nominal) || 0));
    const cfg = getQrisMdrConfig();
    const mdr = nom > cfg.gratisMaks && cfg.persen > 0 ? Math.round((nom * cfg.persen) / 100) : 0;
    return { mdr, persen: cfg.persen, gratisMaks: cfg.gratisMaks };
  }

  function updateCheckoutMdrPreview(keepManual = false) {
    const box = document.getElementById("checkout-mdr-box");
    const inp = document.getElementById("checkout-mdr-nominal");
    const ruleEl = document.getElementById("checkout-mdr-rule");
    const nettoEl = document.getElementById("checkout-mdr-netto");
    if (!box || !inp) return;

    const metode = (document.getElementById("checkout-metode") || {}).value || "Tunai";
    if (metode !== "QRIS") {
      box.style.display = "none";
      inp.value = 0;
      state.checkoutMdrManual = false;
      return;
    }

    box.style.display = "flex";
    const { totalAkhir } = getCheckoutTotals();
    const status = (document.getElementById("checkout-status") || {}).value || "Lunas";
    const bayarVal = Math.max(0, parseInt((document.getElementById("checkout-bayar") || {}).value, 10) || 0);
    const basisNominal = status === "Hutang" ? bayarVal : totalAkhir;

    const calc = calcQrisMdrAuto(basisNominal);
    if (ruleEl) {
      ruleEl.textContent =
        calc.gratisMaks > 0
          ? `${calc.persen}% di atas ${formatRupiah(calc.gratisMaks)}`
          : `${calc.persen}% semua nominal`;
    }

    if (!keepManual && !state.checkoutMdrManual) {
      inp.value = calc.mdr;
    }

    const mdrVal = Math.max(0, Math.min(basisNominal, Math.round(Number(inp.value) || 0)));
    if (nettoEl) {
      nettoEl.textContent = `Dana bersih masuk rekening: ${formatRupiah(Math.max(0, basisNominal - mdrVal))}`;
    }
  }

  function onCheckoutMdrManualInput() {
    state.checkoutMdrManual = true;
    updateCheckoutMdrPreview(true);
  }

  function getCheckoutTotals() {
    const subtotal = state.cart.reduce((acc, item) => acc + item.qty * item.harga, 0);
    const diskonTotal = Math.max(
      0,
      parseInt((document.getElementById("checkout-diskon-total") || {}).value, 10) || 0
    );
    const totalAkhir = Math.max(0, subtotal - diskonTotal);
    return { subtotal, diskonTotal, totalAkhir };
  }

  function setUangPas() {
    const { totalAkhir } = getCheckoutTotals();
    const bayarEl = document.getElementById("checkout-bayar");
    if (bayarEl) bayarEl.value = totalAkhir;
    recalculateCheckout();
  }

  function recalculateCheckout() {
    const { totalAkhir } = getCheckoutTotals();
    const status = (document.getElementById("checkout-status") || {}).value || "Lunas";
    const bayarVal = Math.max(
      0,
      parseInt((document.getElementById("checkout-bayar") || {}).value, 10) || 0
    );

    const totalEl = document.getElementById("checkout-total-akhir");
    if (totalEl) totalEl.textContent = formatRupiah(totalAkhir);

    const boxEl = document.getElementById("checkout-kembalian-box");
    const textEl = document.getElementById("checkout-kembalian-text");
    if (!boxEl || !textEl) return;

    if (status === "Hutang") {
      const sisa = Math.max(0, totalAkhir - bayarVal);
      boxEl.style.display = "block";
      textEl.textContent = `Sisa Piutang / Hutang: ${formatRupiah(sisa)}`;
    } else {
      const kembali = bayarVal - totalAkhir;
      boxEl.style.display = "block";
      if (kembali >= 0) {
        textEl.textContent = `Kembalian: ${formatRupiah(kembali)}`;
      } else {
        textEl.textContent = `Kurang Bayar: ${formatRupiah(Math.abs(kembali))}`;
      }
    }
    updateCheckoutMdrPreview(state.checkoutMdrManual);
  }

  async function submitTransaksi() {
    if (state.isSubmittingTrx) return;
    if (!ensureOperationalBranch("menyimpan transaksi")) return;
    if (state.cart.length === 0) return;

    const { subtotal, diskonTotal, totalAkhir } = getCheckoutTotals();
    const isNgampas = Boolean((document.getElementById("checkout-is-ngampas") || {}).checked);
    const pelangganRaw =
      String((document.getElementById("checkout-pelanggan") || {}).value || "").trim() || "Umum";
    const pelangganId = String((document.getElementById("checkout-pelanggan-id") || {}).value || "").trim();
    const metode = (document.getElementById("checkout-metode") || {}).value || "Tunai";
    const akunKas = (document.getElementById("checkout-akun-kas") || {}).value || "Kas Laci";
    const status = (document.getElementById("checkout-status") || {}).value || "Lunas";
    const bayar = Math.max(
      0,
      parseInt((document.getElementById("checkout-bayar") || {}).value, 10) || 0
    );
    const tanggalCustomIso = (document.getElementById("checkout-tanggal-custom") || {}).value || "";

    if (status === "Lunas" && bayar < totalAkhir) {
      window.POS_AUTH.showToast(
        "Nominal dibayar kurang dari total belanja. Gunakan status 'Hutang / DP' jika belum lunas.",
        "error"
      );
      return;
    }

    const isEditMode = Boolean(state.editTarget && state.editTarget.idTrxLama);
    const editReason = String((document.getElementById("checkout-edit-reason") || {}).value || "").trim();
    if (isEditMode && editReason.length < 3) {
      window.POS_AUTH.showToast("Alasan edit/revisi nota wajib diisi (minimal 3 karakter).", "error");
      return;
    }
    const sess = window.POS_AUTH.getSession();
    const btn = document.getElementById("btn-simpan-transaksi");
    state.isSubmittingTrx = true;

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan Transaksi...';
    }

    const keranjangPayload = state.cart.map((item) => ({
      id: item.id,
      nama: item.nama,
      qty: item.qty,
      harga: item.harga,
      hargaNormal: item.hargaNormal,
      subtotal: item.qty * item.harga
    }));

    const payload = {
      keranjang: keranjangPayload,
      pelanggan: pelangganRaw,
      pelangganId: pelangganId,
      kasir: sess ? sess.namaLengkap || sess.username : "Kasir",
      metode: metode,
      mdrQris: metode === "QRIS" ? Math.max(0, Math.round(Number((document.getElementById("checkout-mdr-nominal") || {}).value) || 0)) : 0,
      akunKas: akunKas,
      status: status,
      tipeTrx: isNgampas ? "NGAMPAS" : "RITEL",
      totalBelanja: totalAkhir,
      diskonTotal: diskonTotal,
      bayar: bayar,
      tanggalCustom: tanggalCustomIso ? isoToDmy(tanggalCustomIso) : ""
    };

    const reqId =
      state.activeCheckoutReqId ||
      window.POS_API.generateClientRequestId(isEditMode ? "EDT" : "TRX");

    const res = isEditMode
      ? await window.POS_API.editTransaksi(
          Object.assign({}, payload, {
            idTrxLama: state.editTarget.idTrxLama,
            reason: editReason
          }),
          reqId
        )
      : await window.POS_API.simpanTransaksi(payload, reqId);

    state.isSubmittingTrx = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = isEditMode
        ? '<i class="fas fa-pen-to-square"></i> Simpan Revisi &amp; Cetak Struk'
        : '<i class="fas fa-check-circle"></i> Simpan &amp; Cetak Struk';
    }

    if (!res.sukses || !res.data) {
      window.POS_AUTH.showToast(res.pesan || "Gagal menyimpan transaksi.", "error");
      return;
    }

    // Optimistic update stok lokal hanya untuk transaksi baru (untuk edit, tunggu sinkronisasi loadBootstrap)
    if (!isEditMode) {
      keranjangPayload.forEach((kItem) => {
        const prod = state.produk.find((p) => p.id === kItem.id);
        if (prod) prod.stok = Number(prod.stok) - kItem.qty;
      });
    }

    // Cari nomor WA pelanggan jika ada untuk tombol Share WA di struk
    const matchedPel = state.pelanggan.find(
      (p) =>
        (pelangganId && p.pelangganId === pelangganId) ||
        String(p.nama || "").toLowerCase().trim() === pelangganRaw.toLowerCase()
    );

    const receiptData = {
      idTrx: res.data.idTrx,
      tanggal: res.data.tanggal || isoToDmy(getTodayWibIso()),
      waktu: res.data.waktu || getNowWibTimeStr(),
      kasir: payload.kasir,
      pelanggan: pelangganRaw,
      noWa: matchedPel ? matchedPel.noWa : "",
      metode: metode,
      akunKas: res.data.akunKas || akunKas,
      status: status,
      tipeTrx: payload.tipeTrx,
      items: keranjangPayload,
      subtotal: subtotal,
      diskonTotal: diskonTotal,
      totalBelanja: totalAkhir,
      bayar: bayar,
      kembalian:
        status === "Hutang" ? 0 : Math.max(0, bayar - totalAkhir),
      sisaHutang:
        status === "Hutang" ? Math.max(0, totalAkhir - bayar) : 0,
      pengaturan: getReceiptStoreConfig()
    };

    // Simpan ke log lokal sesi (untuk pratinjau cepat riwayat)
    state.localSessionTrx.unshift(
      Object.assign({ isVoid: false, cabang: state.cabang }, receiptData)
    );

    // Jika transaksi berasal dari Inbox Smart Paste WA, tandai SELESAI & tautkan ID Transaksi
    if (state.pendingInboxDraft && state.pendingInboxDraft.inboxId && window.POS_API.updateInboxPesanan) {
      const linkedInboxId = state.pendingInboxDraft.inboxId;
      state.pendingInboxDraft = null;
      window.POS_API.updateInboxPesanan({
        inboxId: linkedInboxId,
        status: "SELESAI",
        linkedRefId: res.data.idTrx
      }).catch(() => {});
    }
    // Bersihkan keranjang, mode edit & tutup modal
    const editedOldId = isEditMode ? state.editTarget.idTrxLama : "";
    state.editTarget = null;
    updateKasirEditBanner();
    state.cart = [];
    state.activeCheckoutReqId = "";
    closeCheckoutModal();
    renderKasirProduk();
    updateCartFooter();
    renderHomeSummary();

    window.POS_AUTH.showToast(
      editedOldId
        ? `Nota ${editedOldId} berhasil direvisi menjadi ${res.data.idTrx}!`
        : `Transaksi ${res.data.idTrx} berhasil disimpan!`,
      "success"
    );

    // Buka halaman Cetak Struk Hibrida
    if (window.POS_RECEIPT && typeof window.POS_RECEIPT.openReceipt === "function") {
      window.POS_RECEIPT.openReceipt(receiptData);
    }

    // Refresh bootstrap di latar belakang untuk menyinkronkan Harga Khusus baru
    loadBootstrap().catch(() => {});
  }

  function getReceiptStoreConfig() {
    const branchInfo = window.POS_CONFIG.BRANCHES[state.cabang];
    const defaultNama = branchInfo
      ? `AL-KAUTSAR FILTER AIR (${branchInfo.shortLabel.toUpperCase()})`
      : "AL-KAUTSAR FILTER AIR BUMINDO";

    return {
      namaToko: getPengaturanValue(["NAMA_TOKO", "namaToko", "Nama Toko"], defaultNama),
      alamatToko: getPengaturanValue(["ALAMAT_TOKO", "alamatToko", "Alamat"], "Lampung, Indonesia"),
      telpToko: getPengaturanValue(["NO_TELP", "telpToko", "Telepon", "No WA"], ""),
      footerStruk: getPengaturanValue(
        ["FOOTER_STRUK", "footerStruk", "Catatan Footer", "Footer"],
        "Terima kasih atas kepercayaan Anda."
      )
    };
  }

  // ==========================================================================
  // 5. HALAMAN HARGA KHUSUS PELANGGAN
  // ==========================================================================

  function renderHargaKhusus() {
    const container = document.getElementById("khusus-list-container");
    if (!container) return;

    const q = String((document.getElementById("khusus-search") || {}).value || "")
      .trim()
      .toLowerCase();

    const filtered = state.hargaKhusus.filter((item) => {
      if (!q) return true;
      return (
        String(item.pelangganAsli || "").toLowerCase().includes(q) ||
        String(item.namaBarang || "").toLowerCase().includes(q) ||
        String(item.idBarang || "").toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      container.innerHTML =
        '<p class="empty-state-text">Belum ada data harga khusus yang cocok.</p>';
      return;
    }

    // Kelompokkan per pelanggan agar mudah dibaca
    const grouped = {};
    filtered.forEach((it) => {
      const key = it.pelangganAsli || "Pelanggan";
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(it);
    });

    container.innerHTML = Object.keys(grouped)
      .sort()
      .map((pelNama) => {
        const rows = grouped[pelNama]
          .map(
            (r) => `
              <tr>
                <td>
                  <strong>${escapeHtml(r.namaBarang)}</strong>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(r.idBarang)}</div>
                </td>
                <td style="text-align:right; color:#64748b;">${formatRupiah(r.hargaNormal)}</td>
                <td style="text-align:right; font-weight:700; color:#0f766e;">${formatRupiah(r.harga)}</td>
              </tr>
            `
          )
          .join("");

        return `
          <div class="khusus-group-card">
            <div class="khusus-group-header">
              <span><i class="fas fa-user-tag"></i> ${escapeHtml(pelNama)}</span>
              <span class="badge stok">${grouped[pelNama].length} item</span>
            </div>
            <div style="overflow-x:auto;">
              <table>
                <thead>
                  <tr>
                    <th>Barang</th>
                    <th style="text-align:right;">Harga Normal</th>
                    <th style="text-align:right;">Harga Khusus</th>
                  </tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </div>
        `;
      })
      .join("");
  }

  // ==========================================================================
  // 6. ARUS KAS (AKUN KAS + COA) & TUTUP KAS LACI
  // ==========================================================================

  function populateCoaOptions() {
    const katEl = document.getElementById("kas-kategori");
    const coaEl = document.getElementById("kas-kode-coa");
    if (!katEl || !coaEl) return;

    const kat = katEl.value || "Pengeluaran";
    const list =
      (window.POS_CONFIG && window.POS_CONFIG.COA_OPTIONS && window.POS_CONFIG.COA_OPTIONS[kat]) ||
      [];

    coaEl.innerHTML = list
      .map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.label)}</option>`)
      .join("");
  }
async function loadKolomUangArusKas() {
    const container = document.getElementById("arus-kas-kolom-uang");
    const sess = window.POS_AUTH.getSession();
    const activeRole = sess ? sess.activeRole : "";

    if (!isOperationalBranch()) {
      if (container) {
        container.innerHTML =
          '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu untuk melihat Kolom Uang.</p>';
      }
      return;
    }

    const todayIso = getTodayWibIso();
    const tglMulaiEl = document.getElementById("arus-kas-tgl-mulai");
    const tglAkhirEl = document.getElementById("arus-kas-tgl-akhir");

    if (tglMulaiEl && !tglMulaiEl.value) tglMulaiEl.value = todayIso;
    if (tglAkhirEl && !tglAkhirEl.value) tglAkhirEl.value = todayIso;

    const tglMulaiIso = tglMulaiEl ? tglMulaiEl.value : todayIso;
    const tglAkhirIso = tglAkhirEl ? tglAkhirEl.value : tglMulaiIso;

    if (container) {
      container.innerHTML =
        '<p class="empty-state-text"><i class="fas fa-spinner fa-spin"></i> Menghitung posisi kas &amp; pergerakan periode...</p>';
    }

    const res = await window.POS_API.getRiwayatOperasional({
      tglMulai: isoToDmy(tglMulaiIso),
      tglAkhir: isoToDmy(tglAkhirIso),
      limit: 10
    });

    if (!res.sukses || !res.data || !res.data.ringkasanKolomUang) {
      if (container) {
        container.innerHTML = `<p class="empty-state-text">${escapeHtml(
          (res && res.pesan) || "Ringkasan Kolom Uang belum tersedia dari server."
        )}</p>`;
      }
      return;
    }

    state.ringkasanKolomUang = res.data.ringkasanKolomUang;
    renderKolomUangArusKas(
      state.ringkasanKolomUang,
      state.cabang,
      activeRole,
      "arus-kas-kolom-uang"
    );
  }

  function renderKolomUangArusKas(ringkasan, cabangAktif, activeRole, targetId) {
    const container =
      (targetId ? document.getElementById(targetId) : null) ||
      document.getElementById("riwayat-kolom-uang") ||
      document.getElementById("arus-kas-kolom-uang");
    if (!container) return; // Aman sebelum HTML Mini-Patch B dipasang

    if (!ringkasan || !ringkasan.posisiKasToko || !ringkasan.pergerakanPeriode) {
      container.innerHTML =
        '<p class="empty-state-text">Data Kolom Uang belum tersedia.</p>';
      return;
    }

    const cb = String(cabangAktif || state.cabang || "").toLowerCase();
    const posisi = ringkasan.posisiKasToko;
    const gerak = ringkasan.pergerakanPeriode;
    const bunda = gerak.uangKeBunda || {};
    const mutasi = gerak.mutasiCabang || {};
    const periode = ringkasan.periode || {};

    const periodeLabel =
      periode.tglMulai && periode.tglAkhir && periode.tglMulai !== periode.tglAkhir
        ? `${escapeHtml(periode.tglMulai)} s/d ${escapeHtml(periode.tglAkhir)}`
        : escapeHtml(periode.tglMulai || isoToDmy(getTodayWibIso()));

    // RBAC & Isolasi Cabang untuk Saldo Rekening Toko:
    // - Sembunyikan jika null/undefined (Karyawan/Supir)
    // - Hanya tampilkan di cabang yang mengaktifkan Rekening Toko (Korpri); sembunyikan total di Pringsewu
    const hasRekTokoVal =
      posisi.saldoRekeningToko !== null && posisi.saldoRekeningToko !== undefined;
    const rekTokoNum = Number(posisi.saldoRekeningToko) || 0;
    const tampilRekToko = hasRekTokoVal && isRekTokoEnabledForBranch(cb);

    const kartuRekTokoHtml = tampilRekToko
      ? `
        <div class="ku-card ku-card-bank">
          <div class="ku-card-label"><i class="fas fa-building-columns"></i> Saldo Rekening Toko</div>
          <div class="ku-card-value">${escapeHtml(formatRupiah(rekTokoNum))}</div>
          <div class="ku-card-sub">Saldo berjalan (akumulasi buku)</div>
        </div>
      `
      : "";

    const showMutasiStrip = (Number(mutasi.masuk) || 0) > 0 || (Number(mutasi.keluar) || 0) > 0;
    const mutasiNetto = Number(mutasi.netto) || 0;
    const mutasiStripHtml = showMutasiStrip
      ? `
        <div class="ku-mutasi-strip">
          <div class="ku-mutasi-title">
            <i class="fas fa-right-left"></i> Info Mutasi Cabang (199-MUTASI_CABANG)
          </div>
          <div class="ku-mutasi-metrics">
            <span>Masuk: <strong>${escapeHtml(formatRupiah(mutasi.masuk))}</strong></span>
            <span>Keluar: <strong>${escapeHtml(formatRupiah(mutasi.keluar))}</strong></span>
            <span>Netto: <strong>${mutasiNetto < 0 ? "-" : ""}${escapeHtml(formatRupiah(Math.abs(mutasiNetto)))}</strong></span>
          </div>
        </div>
      `
      : "";

    container.innerHTML = `
      <div class="ku-group">
        <div class="ku-group-header">
          <h4><i class="fas fa-vault"></i> Posisi Kas Toko (Saldo Berjalan)</h4>
          <span class="ku-badge-role">${escapeHtml(cb.toUpperCase())} &bull; ${escapeHtml(activeRole || "-")}</span>
        </div>
        <div class="ku-grid ku-grid-posisi">
          <div class="ku-card ku-card-laci">
            <div class="ku-card-label"><i class="fas fa-cash-register"></i> Sisa Kas Laci</div>
            <div class="ku-card-value">${escapeHtml(formatRupiah(posisi.sisaKasLaci))}</div>
            <div class="ku-card-sub">Uang tunai tanggung jawab toko saat ini</div>
          </div>
          ${kartuRekTokoHtml}
        </div>
      </div>

      <div class="ku-group">
        <div class="ku-group-header">
          <h4><i class="fas fa-chart-line"></i> Pergerakan Periode (${periodeLabel})</h4>
        </div>
        <div class="ku-grid ku-grid-periode">
          <div class="ku-card ku-card-in">
            <div class="ku-card-label">Penjualan Total</div>
            <div class="ku-card-value">${escapeHtml(formatRupiah(gerak.penjualanTotal))}</div>
            <div class="ku-card-sub">
              Tunai: ${escapeHtml(formatRupiah(gerak.penjualanTunai))} &bull; Non-Tunai: ${escapeHtml(formatRupiah(gerak.penjualanNonTunai))}
            </div>
          </div>
          <div class="ku-card ku-card-other">
            <div class="ku-card-label">Pemasukan Lain</div>
            <div class="ku-card-value">${escapeHtml(formatRupiah(gerak.pemasukanLain))}</div>
            <div class="ku-card-sub">Pelunasan Piutang &amp; Pemasukan Lain</div>
          </div>
          <div class="ku-card ku-card-out">
            <div class="ku-card-label">Pengeluaran Toko</div>
            <div class="ku-card-value">${escapeHtml(formatRupiah(gerak.pengeluaranTotal))}</div>
            <div class="ku-card-sub">Stok, Proyek, Operasional &amp; Gaji</div>
          </div>
          <div class="ku-card ku-card-bunda">
            <div class="ku-card-label">Uang ke Bunda</div>
            <div class="ku-card-value">${escapeHtml(formatRupiah(bunda.totalKeBunda))}</div>
            <div class="ku-card-sub">
              Setoran: ${escapeHtml(formatRupiah(bunda.setoranToko))} &bull; TF Pelanggan: ${escapeHtml(formatRupiah(bunda.transferLangsungPelanggan))}
            </div>
          </div>
        </div>
        ${mutasiStripHtml}
      </div>
    `;
  }
  async function submitArusKas(event) {
    event.preventDefault();
    if (state.isSubmittingKas) return;
    if (!ensureOperationalBranch("mencatat arus kas")) return;

    const kategori = (document.getElementById("kas-kategori") || {}).value || "Pengeluaran";
    const akunKas = (document.getElementById("kas-akun-kas") || {}).value || "Kas Laci";
    const kodeCoa = (document.getElementById("kas-kode-coa") || {}).value || "";
    const jenis = String((document.getElementById("kas-jenis") || {}).value || "").trim();
    const nominal = Math.max(
      0,
      parseInt((document.getElementById("kas-nominal") || {}).value, 10) || 0
    );
    const tanggalIso = (document.getElementById("kas-tanggal") || {}).value || "";
    const keterangan = String((document.getElementById("kas-keterangan") || {}).value || "").trim();

    if (nominal <= 0 || !jenis || !keterangan) {
      window.POS_AUTH.showToast("Lengkapi jenis, nominal (> 0), dan keterangan arus kas.", "error");
      return;
    }

    const btn = document.getElementById("btn-simpan-kas");
    state.isSubmittingKas = true;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';
    }

    const payload = {
      kategori,
      akunKas,
      kodeCoa,
      jenis,
      nominal,
      keterangan,
      tanggalCustom: tanggalIso ? isoToDmy(tanggalIso) : ""
    };

    const res = await window.POS_API.simpanArusKas(
      payload,
      window.POS_API.generateClientRequestId("KAS")
    );

    state.isSubmittingKas = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-floppy-disk"></i> Simpan Arus Kas';
    }

    if (!res.sukses || !res.data) {
      window.POS_AUTH.showToast(res.pesan || "Gagal menyimpan arus kas.", "error");
      return;
    }

    state.localSessionKas.unshift({
      idKas: res.data.idKas,
      tanggal: res.data.tanggal || isoToDmy(getTodayWibIso()),
      kategori,
      jenis,
      keterangan,
      nominal,
      akunKas: res.data.akunKas || akunKas,
      kodeCoa: res.data.kodeCoa || kodeCoa,
      isVoid: false,
      cabang: state.cabang
    });

    const form = document.getElementById("form-arus-kas");
    if (form) form.reset();
    syncBranchCashControls();
    populateCoaOptions();

    window.POS_AUTH.showToast(res.pesan || "Arus kas berhasil dicatat.", "success");
    loadRiwayatOperasional();
  }

  function setPindahKasArah(arah) {
    const norm =
      String(arah || "").trim().toUpperCase() === "REK_TOKO_KE_KAS"
        ? "REK_TOKO_KE_KAS"
        : "KAS_KE_REK_TOKO";
    state.pindahKasArah = norm;

    const hiddenEl = document.getElementById("pindah-kas-arah");
    if (hiddenEl) hiddenEl.value = norm;

    const btnSetor = document.getElementById("btn-pindah-arah-setor");
    const btnTarik = document.getElementById("btn-pindah-arah-tarik");
    if (btnSetor) btnSetor.classList.toggle("active", norm === "KAS_KE_REK_TOKO");
    if (btnTarik) btnTarik.classList.toggle("active", norm === "REK_TOKO_KE_KAS");

    const infoText = document.getElementById("pindah-kas-info-text");
    const lblNominal = document.getElementById("label-pindah-kas-nominal");
    const inpNominal = document.getElementById("pindah-kas-nominal");
    const lblKet = document.getElementById("label-pindah-kas-keterangan");
    const inpKet = document.getElementById("pindah-kas-keterangan");
    const btnSubmit = document.getElementById("btn-pindah-kas");

    if (norm === "REK_TOKO_KE_KAS") {
      if (infoText) {
        infoText.innerHTML =
          "Memindahkan uang dari <b>Rekening Toko</b> ke <b>Kas Laci</b> (Tarik / Isi Laci). Saldo kas otomatis seimbang &amp; <b>tidak dihitung</b> sebagai Omzet, Pengeluaran, maupun Setoran Bunda.";
      }
      if (lblNominal) lblNominal.textContent = "Nominal Tarik / Isi ke Kas Laci (Rp)";
      if (inpNominal) inpNominal.placeholder = "Contoh: 500000";
      if (lblKet) lblKet.textContent = "Keterangan / Nama Penarik Dana (Opsional)";
      if (inpKet) inpKet.placeholder = "Contoh: Tarik tunai ATM untuk tambah uang kembalian laci";
      if (btnSubmit && !state.isSubmittingPindahKas) {
        btnSubmit.innerHTML = '<i class="fas fa-money-bill-transfer"></i> Tarik / Isi ke Kas Laci';
      }
    } else {
      if (infoText) {
        infoText.innerHTML =
          "Memindahkan uang dari <b>Kas Laci</b> ke <b>Rekening Toko</b> (Setor Tunai). Saldo kas otomatis seimbang &amp; <b>tidak dihitung</b> sebagai Omzet, Pengeluaran, maupun Setoran Bunda.";
      }
      if (lblNominal) lblNominal.textContent = "Nominal Setor ke Rekening Toko (Rp)";
      if (inpNominal) inpNominal.placeholder = "Contoh: 1500000";
      if (lblKet) lblKet.textContent = "Keterangan / Nama Penyetor (Opsional)";
      if (inpKet) inpKet.placeholder = "Contoh: Setor tunai ke ATM/Bank oleh Rega";
      if (btnSubmit && !state.isSubmittingPindahKas) {
        btnSubmit.innerHTML = '<i class="fas fa-paper-plane"></i> Pindahkan ke Rekening Toko';
      }
    }
  }

  async function submitPindahKasInternal(event) {
    event.preventDefault();
    if (state.isSubmittingPindahKas) return;
    if (!ensureOperationalBranch("memindahkan kas internal")) return;
    if (!isRekTokoEnabledForBranch(state.cabang)) {
      window.POS_AUTH.showToast(
        "Fitur Pindah Kas Internal hanya tersedia untuk Cabang Korpri.",
        "error"
      );
      return;
    }

    const arahInput = (document.getElementById("pindah-kas-arah") || {}).value || state.pindahKasArah;
    const arah =
      String(arahInput || "").trim().toUpperCase() === "REK_TOKO_KE_KAS"
        ? "REK_TOKO_KE_KAS"
        : "KAS_KE_REK_TOKO";
    const isTarikKeKas = arah === "REK_TOKO_KE_KAS";
    const akunDari = isTarikKeKas ? "Rekening Toko" : "Kas Laci";
    const akunKe = isTarikKeKas ? "Kas Laci" : "Rekening Toko";
    const arahRingkas = isTarikKeKas
      ? "Rekening Toko -> Kas Laci (Tarik / Isi Laci)"
      : "Kas Laci -> Rekening Toko (Setor Tunai)";

    const nominal = Math.max(
      0,
      parseInt((document.getElementById("pindah-kas-nominal") || {}).value, 10) || 0
    );
    const tanggalIso = (document.getElementById("pindah-kas-tanggal") || {}).value || "";
    const keterangan = String((document.getElementById("pindah-kas-keterangan") || {}).value || "").trim();

    if (nominal <= 0) {
      window.POS_AUTH.showToast("Nominal pindah kas harus lebih dari Rp 0.", "error");
      return;
    }

    const tglLabel = tanggalIso ? isoToDmy(tanggalIso) : "Hari Ini (WIB)";
    const konfirm = window.confirm(
      `Konfirmasi Pindah Kas Internal (${state.cabang.toUpperCase()}):\n\n` +
        `Arah: ${arahRingkas}\n` +
        `Dari: ${akunDari}\n` +
        `Ke: ${akunKe}\n` +
        `Nominal: ${formatRupiah(nominal)}\n` +
        `Tanggal: ${tglLabel}\n\n` +
        `Lanjutkan pencatatan?`
    );
    if (!konfirm) return;

    const btn = document.getElementById("btn-pindah-kas");
    state.isSubmittingPindahKas = true;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memproses...';
    }

    const res = await window.POS_API.pindahKasInternal(
      {
        arah,
        nominal,
        keterangan,
        tanggalCustom: tanggalIso ? isoToDmy(tanggalIso) : ""
      },
      window.POS_API.generateClientRequestId("PKI")
    );

    state.isSubmittingPindahKas = false;
    if (btn) {
      btn.disabled = false;
    }
    setPindahKasArah(arah);

    if (!res.sukses || !res.data) {
      window.POS_AUTH.showToast(res.pesan || "Gagal memproses pindah kas internal.", "error");
      return;
    }

    const form = document.getElementById("form-pindah-kas");
    if (form) form.reset();
    setPindahKasArah("KAS_KE_REK_TOKO");

    window.POS_AUTH.showToast(
      res.pesan || `Pindah kas internal (${arahRingkas}) sebesar ${formatRupiah(nominal)} berhasil dicatat!`,
      "success"
    );
    await loadRiwayatOperasional();
  }

  async function submitTutupKas(event) {
    event.preventDefault();
    if (!ensureOperationalBranch("melakukan tutup kas")) return;

    const tglIso = (document.getElementById("tutup-kas-tanggal") || {}).value || "";
    const tglLabel = tglIso ? isoToDmy(tglIso) : "Hari Ini (WIB)";

    const konfirm = window.confirm(
      `Proses Tutup Kas Laci cabang ${state.cabang.toUpperCase()} untuk tanggal ${tglLabel}?\nSisa kas laci akan dipindahkan otomatis ke saldo hari berikutnya.`
    );
    if (!konfirm) return;

    const btn = document.getElementById("btn-tutup-kas");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memproses Tutup Kas...';
    }

    const res = await window.POS_API.tutupKas(tglIso ? isoToDmy(tglIso) : "");

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-lock"></i> Proses Tutup Kas Laci';
    }

    if (!res.sukses) {
      window.POS_AUTH.showToast(res.pesan || "Gagal melakukan tutup kas.", "error");
      return;
    }

    const tglInput = document.getElementById("tutup-kas-tanggal");
    if (tglInput) tglInput.value = "";
    window.POS_AUTH.showToast(res.pesan || "Tutup Kas berhasil diproses!", "success");
    
  }

  // ==========================================================================
  // 7. MUTASI STOK BATCH & MODE RAKIT / KONVERSI STOK
  // ==========================================================================

  function roundQty2(val) {
    return Math.round((Number(val) || 0) * 100) / 100;
  }

  function ensureKonversiCombobox() {
    if (!window.POS_COMBOBOX || typeof window.POS_COMBOBOX.enhance !== "function") return;
    window.POS_COMBOBOX.enhance("mutasi-barang-select", {
      placeholder: "Ketik cari nama / kode barang..."
    });
    window.POS_COMBOBOX.enhance("konversi-keluar-select", {
      placeholder: "Ketik cari bahan yang dipakai..."
    });
    window.POS_COMBOBOX.enhance("konversi-masuk-select", {
      placeholder: "Ketik cari barang hasil jadi..."
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureKonversiCombobox);
  } else {
    setTimeout(ensureKonversiCombobox, 0);
  }

  function renderMutasiSelect() {
    const sel = document.getElementById("mutasi-barang-select");
    const selKeluar = document.getElementById("konversi-keluar-select");
    const selMasuk = document.getElementById("konversi-masuk-select");

    if (state.produk.length === 0) {
      const emptyOpt = '<option value="">-- Belum ada data barang --</option>';
      if (sel) sel.innerHTML = emptyOpt;
      if (selKeluar) selKeluar.innerHTML = emptyOpt;
      if (selMasuk) selMasuk.innerHTML = emptyOpt;
      ensureKonversiCombobox();
      updateKonversiSelectInfo("KELUAR");
      updateKonversiSelectInfo("MASUK");
      return;
    }

    const prevStd = sel ? sel.value : "";
    const prevKeluar = selKeluar ? selKeluar.value : "";
    const prevMasuk = selMasuk ? selMasuk.value : "";

    const optionsHtml = state.produk
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nama)} (Stok: ${p.stok} ${escapeHtml(p.satuan || "Pcs")})</option>`
      )
      .join("");

    if (sel) {
      sel.innerHTML = optionsHtml;
      if (prevStd && state.produk.some((p) => p.id === prevStd)) {
        sel.value = prevStd;
      }
    }

    if (selKeluar) {
      selKeluar.innerHTML =
        '<option value="">-- Pilih bahan yang dipakai --</option>' + optionsHtml;
      selKeluar.value =
        prevKeluar && state.produk.some((p) => p.id === prevKeluar) ? prevKeluar : "";
    }

    if (selMasuk) {
      selMasuk.innerHTML =
        '<option value="">-- Pilih barang hasil jadi --</option>' + optionsHtml;
      selMasuk.value =
        prevMasuk && state.produk.some((p) => p.id === prevMasuk) ? prevMasuk : "";
    }

    ensureKonversiCombobox();
    if (window.POS_COMBOBOX && typeof window.POS_COMBOBOX.refresh === "function") {
      window.POS_COMBOBOX.refresh("mutasi-barang-select");
      window.POS_COMBOBOX.refresh("konversi-keluar-select");
      window.POS_COMBOBOX.refresh("konversi-masuk-select");
    }

    updateKonversiSelectInfo("KELUAR");
    updateKonversiSelectInfo("MASUK");
    renderKonversiLists();
  }

  function onMutasiJenisChange() {
    const jenis = (document.getElementById("mutasi-jenis") || {}).value || "MASUK";
    const isKeluar = jenis === "KELUAR";
    const isKonversi = jenis === "KONVERSI";

    const standarSec = document.getElementById("mutasi-standar-section");
    const konversiSec = document.getElementById("mutasi-konversi-section");
    const reqSpan = document.getElementById("mutasi-ket-req");
    const warnBanner = document.getElementById("mutasi-keluar-warning");
    const btnSimpan = document.getElementById("btn-simpan-mutasi");
    const ketInput = document.getElementById("mutasi-ket-global");

    if (isKonversi) {
      if (konversiSec) konversiSec.style.display = "block";
      if (standarSec) standarSec.style.display = "none";
      if (warnBanner) warnBanner.style.display = "none";
      if (reqSpan) reqSpan.style.display = "inline";
      if (btnSimpan && !state.isSubmittingMutasi) {
        btnSimpan.textContent = "🔄 Simpan Rakit / Konversi Stok";
      }
      if (ketInput) {
        ketInput.placeholder = "Contoh: Rakit 10 Galon Kran / Susun 5 Tutup Biru";
      }
      ensureKonversiCombobox();
      updateKonversiSelectInfo("KELUAR");
      updateKonversiSelectInfo("MASUK");
      renderKonversiLists();
    } else {
      if (konversiSec) konversiSec.style.display = "none";
      if (standarSec) standarSec.style.display = "block";
      if (warnBanner) warnBanner.style.display = isKeluar ? "flex" : "none";
      if (reqSpan) reqSpan.style.display = isKeluar ? "inline" : "none";
      if (btnSimpan && !state.isSubmittingMutasi) {
        btnSimpan.innerHTML =
          '<i class="fas fa-check-circle"></i> Simpan Semua Stok Masuk / Keluar';
      }
      if (ketInput) {
        ketInput.placeholder = "Contoh: Kiriman Supplier / Barang Rusak";
      }
    }
  }

  function updateKonversiSelectInfo(tipe) {
    const isKeluar = String(tipe || "").toUpperCase() === "KELUAR";
    const sel = document.getElementById(
      isKeluar ? "konversi-keluar-select" : "konversi-masuk-select"
    );
    const qtyEl = document.getElementById(
      isKeluar ? "konversi-keluar-qty" : "konversi-masuk-qty"
    );
    const infoEl = document.getElementById(
      isKeluar ? "konversi-keluar-stok-info" : "konversi-masuk-stok-info"
    );
    if (!infoEl) return;

    const idBrg = sel ? sel.value : "";
    const prod = state.produk.find((p) => p.id === idBrg);
    if (!prod) {
      infoEl.classList.remove("is-warn");
      infoEl.textContent = isKeluar
        ? "Pilih bahan untuk melihat sisa stok tersedia."
        : "Pilih barang hasil untuk melihat stok saat ini.";
      return;
    }

    const satuan = prod.satuan || "Pcs";
    const stokSaatIni = roundQty2(prod.stok);
    const listSame = isKeluar ? state.konversiKeluar : state.konversiMasuk;
    const existing = listSame.find((x) => x.idBarang === prod.id);
    const sudahDiList = existing ? roundQty2(existing.qty) : 0;
    const inputQty = Math.max(0, roundQty2(qtyEl ? qtyEl.value : 0));
    const totalSim = roundQty2(sudahDiList + inputQty);

    if (isKeluar) {
      const sisaSetelah = roundQty2(stokSaatIni - totalSim);
      const kurang = totalSim > stokSaatIni || stokSaatIni <= 0;
      infoEl.classList.toggle("is-warn", kurang);
      if (kurang) {
        infoEl.textContent = `⚠️ Stok tersedia: ${stokSaatIni} ${satuan} (tidak cukup untuk keluar ${totalSim} ${satuan}).`;
      } else {
        infoEl.textContent = `Stok tersedia: ${stokSaatIni} ${satuan} → Sisa setelah dipakai: ${sisaSetelah} ${satuan}`;
      }
    } else {
      const akhirSetelah = roundQty2(stokSaatIni + totalSim);
      infoEl.classList.remove("is-warn");
      infoEl.textContent = `Stok saat ini: ${stokSaatIni} ${satuan} → Menjadi: ${akhirSetelah} ${satuan}`;
    }
  }

  function addKonversiItem(tipe) {
    if (!ensureOperationalBranch("menambah item rakit / konversi stok")) return;

    const isKeluar = String(tipe || "").toUpperCase() === "KELUAR";
    const sel = document.getElementById(
      isKeluar ? "konversi-keluar-select" : "konversi-masuk-select"
    );
    const qtyEl = document.getElementById(
      isKeluar ? "konversi-keluar-qty" : "konversi-masuk-qty"
    );

    const idBrg = sel ? String(sel.value || "").trim() : "";
    const prod = state.produk.find((p) => p.id === idBrg);
    if (!prod) {
      window.POS_AUTH.showToast(
        isKeluar
          ? "Pilih bahan yang dipakai terlebih dahulu."
          : "Pilih barang hasil jadi terlebih dahulu.",
        "warning"
      );
      return;
    }

    const qtyAdd = roundQty2(qtyEl ? qtyEl.value : 0);
    if (!qtyAdd || qtyAdd <= 0) {
      window.POS_AUTH.showToast("Jumlah barang harus lebih dari 0.", "warning");
      return;
    }

    const oppositeList = isKeluar ? state.konversiMasuk : state.konversiKeluar;
    if (oppositeList.some((x) => x.idBarang === prod.id)) {
      window.POS_AUTH.showToast(
        `Barang "${prod.nama}" sudah ada di daftar ${isKeluar ? "Hasil Jadi (+)" : "Bahan Dipakai (-)"}. Barang yang sama tidak boleh keluar sekaligus masuk.`,
        "warning"
      );
      return;
    }

    const targetList = isKeluar ? state.konversiKeluar : state.konversiMasuk;
    const existing = targetList.find((x) => x.idBarang === prod.id);
    const newTotalQty = roundQty2((existing ? existing.qty : 0) + qtyAdd);
    const satuan = prod.satuan || "Pcs";
    const stokSaatIni = roundQty2(prod.stok);

    if (isKeluar && newTotalQty > stokSaatIni) {
      window.POS_AUTH.showToast(
        `Stok "${prod.nama}" tidak cukup! Sisa stok tersedia: ${stokSaatIni} ${satuan} (diminta: ${newTotalQty} ${satuan}).`,
        "warning"
      );
      updateKonversiSelectInfo("KELUAR");
      return;
    }

    if (existing) {
      existing.qty = newTotalQty;
      existing.namaBarang = prod.nama;
      existing.satuan = satuan;
    } else {
      targetList.push({
        idBarang: prod.id,
        namaBarang: prod.nama,
        qty: newTotalQty,
        satuan
      });
    }

    if (qtyEl) qtyEl.value = 1;
    if (sel) sel.value = "";
    updateKonversiSelectInfo(isKeluar ? "KELUAR" : "MASUK");
    renderKonversiLists();
  }

  function removeKonversiItem(tipe, index) {
    const isKeluar = String(tipe || "").toUpperCase() === "KELUAR";
    const targetList = isKeluar ? state.konversiKeluar : state.konversiMasuk;
    if (index >= 0 && index < targetList.length) {
      targetList.splice(index, 1);
    }
    renderKonversiLists();
    updateKonversiSelectInfo(isKeluar ? "KELUAR" : "MASUK");
  }

  function renderKonversiLists() {
    const boxKeluar = document.getElementById("konversi-keluar-list");
    const boxMasuk = document.getElementById("konversi-masuk-list");

    if (boxKeluar) {
      if (state.konversiKeluar.length === 0) {
        boxKeluar.innerHTML =
          '<p class="empty-konversi-text">Belum ada bahan dipakai yang ditambahkan.</p>';
      } else {
        boxKeluar.innerHTML = state.konversiKeluar
          .map((it, idx) => {
            const prod = state.produk.find((p) => p.id === it.idBarang);
            const satuan = (prod && prod.satuan) || it.satuan || "Pcs";
            const stokAwal = roundQty2(prod ? prod.stok : 0);
            const qty = roundQty2(it.qty);
            const stokAkhir = roundQty2(stokAwal - qty);
            const isKurang = stokAwal < qty;

            return `
              <div class="konversi-item-row${isKurang ? " is-insufficient" : ""}">
                <div class="konversi-item-main">
                  <div class="konversi-item-name">${escapeHtml(it.namaBarang)}</div>
                  <div class="konversi-item-sim">
                    ${escapeHtml(it.idBarang)} &bull; Stok: <b>${stokAwal.toLocaleString("id-ID")} -&gt; ${stokAkhir.toLocaleString("id-ID")}</b> ${escapeHtml(satuan)}
                  </div>
                  ${
                    isKurang
                      ? `<div class="konversi-item-warn"><i class="fas fa-triangle-exclamation"></i> Stok kurang! Tersedia hanya ${stokAwal.toLocaleString("id-ID")} ${escapeHtml(satuan)}</div>`
                      : ""
                  }
                </div>
                <div class="konversi-item-right">
                  <span class="konversi-qty-pill pill-keluar">-${qty.toLocaleString("id-ID")} ${escapeHtml(satuan)}</span>
                  <button
                    type="button"
                    class="btn-aksi btn-void"
                    title="Hapus baris"
                    onclick="POS_RETAIL.removeKonversiItem('KELUAR', ${idx})"
                  >
                    <i class="fas fa-trash"></i>
                  </button>
                </div>
              </div>
            `;
          })
          .join("");
      }
    }

    if (boxMasuk) {
      if (state.konversiMasuk.length === 0) {
        boxMasuk.innerHTML =
          '<p class="empty-konversi-text">Belum ada barang hasil jadi yang ditambahkan.</p>';
      } else {
        boxMasuk.innerHTML = state.konversiMasuk
          .map((it, idx) => {
            const prod = state.produk.find((p) => p.id === it.idBarang);
            const satuan = (prod && prod.satuan) || it.satuan || "Pcs";
            const stokAwal = roundQty2(prod ? prod.stok : 0);
            const qty = roundQty2(it.qty);
            const stokAkhir = roundQty2(stokAwal + qty);

            return `
              <div class="konversi-item-row">
                <div class="konversi-item-main">
                  <div class="konversi-item-name">${escapeHtml(it.namaBarang)}</div>
                  <div class="konversi-item-sim">
                    ${escapeHtml(it.idBarang)} &bull; Stok: <b>${stokAwal.toLocaleString("id-ID")} -&gt; ${stokAkhir.toLocaleString("id-ID")}</b> ${escapeHtml(satuan)}
                  </div>
                </div>
                <div class="konversi-item-right">
                  <span class="konversi-qty-pill pill-masuk">+${qty.toLocaleString("id-ID")} ${escapeHtml(satuan)}</span>
                  <button
                    type="button"
                    class="btn-aksi btn-void"
                    title="Hapus baris"
                    onclick="POS_RETAIL.removeKonversiItem('MASUK', ${idx})"
                  >
                    <i class="fas fa-trash"></i>
                  </button>
                </div>
              </div>
            `;
          })
          .join("");
      }
    }
  }

  function updateMutasiPreview() {
    const mode = (document.getElementById("mutasi-satuan-mode") || {}).value || "Pcs";
    const qty = Math.max(1, parseInt((document.getElementById("mutasi-qty-input") || {}).value, 10) || 1);
    const konvWrap = document.getElementById("mutasi-konversi-wrap");
    const isiInput = document.getElementById("mutasi-isi-per-satuan");
    const previewEl = document.getElementById("mutasi-preview-pcs");

    const butuhKonversi = mode !== "Pcs";
    if (konvWrap) konvWrap.style.display = butuhKonversi ? "block" : "none";

    const isi = butuhKonversi ? Math.max(1, parseInt(isiInput ? isiInput.value : "1", 10) || 1) : 1;
    const totalPcs = qty * isi;

    if (previewEl) previewEl.textContent = totalPcs;
    return { mode, qty, isi, totalPcs };
  }

  function addMutasiItem() {
    if (!ensureOperationalBranch("menambah mutasi stok")) return;

    const sel = document.getElementById("mutasi-barang-select");
    const idBrg = sel ? sel.value : "";
    const prod = state.produk.find((p) => p.id === idBrg);
    if (!prod) {
      window.POS_AUTH.showToast("Pilih barang yang valid terlebih dahulu.", "error");
      return;
    }

    const { mode, qty, isi, totalPcs } = updateMutasiPreview();
    const infoSatuan = mode === "Pcs" ? `${qty} Pcs` : `${qty} ${mode} (@${isi} Pcs)`;

    state.mutasiBatch.push({
      idBarang: prod.id,
      namaBarang: prod.nama,
      qtyPcs: totalPcs,
      infoSatuan: infoSatuan,
      keterangan: ""
    });

    const qtyInput = document.getElementById("mutasi-qty-input");
    if (qtyInput) qtyInput.value = 1;
    updateMutasiPreview();
    renderMutasiBatchList();
  }

  function removeMutasiItem(index) {
    state.mutasiBatch.splice(index, 1);
    renderMutasiBatchList();
  }

  function renderMutasiBatchList() {
    const box = document.getElementById("mutasi-batch-list");
    if (!box) return;

    if (state.mutasiBatch.length === 0) {
      box.innerHTML = '<p class="empty-mutasi-text">Belum ada barang di daftar mutasi.</p>';
      return;
    }

    const rows = state.mutasiBatch
      .map(
        (it, idx) => `
          <tr>
            <td>
              <strong>${escapeHtml(it.namaBarang)}</strong>
              <div style="font-size:11px; color:#64748b;">${escapeHtml(it.idBarang)} &bull; ${escapeHtml(it.infoSatuan)}</div>
            </td>
            <td style="text-align:right; font-weight:700;">${it.qtyPcs} Pcs</td>
            <td style="text-align:center;">
              <button type="button" class="btn-aksi btn-void" onclick="POS_RETAIL.removeMutasiItem(${idx})">
                <i class="fas fa-trash"></i>
              </button>
            </td>
          </tr>
        `
      )
      .join("");

    box.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Barang</th>
            <th style="text-align:right;">Total Pcs</th>
            <th style="text-align:center;">Hapus</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  async function submitKonversiStok() {
    if (state.isSubmittingMutasi) return;
    if (!ensureOperationalBranch("menyimpan rakit / konversi stok")) return;

    if (state.konversiKeluar.length === 0) {
      window.POS_AUTH.showToast(
        "Tambahkan minimal 1 barang pada blok Bahan Dipakai / Keluar (-).",
        "error"
      );
      return;
    }
    if (state.konversiMasuk.length === 0) {
      window.POS_AUTH.showToast(
        "Tambahkan minimal 1 barang pada blok Hasil Jadi / Masuk (+).",
        "error"
      );
      return;
    }

    const tanggalIso = (document.getElementById("mutasi-tanggal") || {}).value || "";
    const penerima = String((document.getElementById("mutasi-penerima") || {}).value || "").trim();
    const keteranganGlobal = String(
      (document.getElementById("mutasi-ket-global") || {}).value || ""
    ).trim();

    if (!keteranganGlobal) {
      window.POS_AUTH.showToast(
        "Keterangan umum wajib diisi untuk Rakit / Konversi Stok.",
        "error"
      );
      const ketEl = document.getElementById("mutasi-ket-global");
      if (ketEl) ketEl.focus();
      return;
    }

    const keluarIds = new Set(state.konversiKeluar.map((x) => x.idBarang));
    const overlapItem = state.konversiMasuk.find((x) => keluarIds.has(x.idBarang));
    if (overlapItem) {
      window.POS_AUTH.showToast(
        `Barang "${overlapItem.namaBarang}" tidak boleh berada di Bahan Keluar sekaligus Hasil Masuk.`,
        "error"
      );
      return;
    }

    for (let i = 0; i < state.konversiKeluar.length; i++) {
      const it = state.konversiKeluar[i];
      const prod = state.produk.find((p) => p.id === it.idBarang);
      const stokTersedia = roundQty2(prod ? prod.stok : 0);
      const satuan = (prod && prod.satuan) || it.satuan || "Pcs";
      if (!prod || roundQty2(it.qty) > stokTersedia) {
        renderKonversiLists();
        window.POS_AUTH.showToast(
          `Stok "${it.namaBarang}" tidak mencukupi (tersedia: ${stokTersedia} ${satuan}, dibutuhkan: ${it.qty} ${satuan}).`,
          "error"
        );
        return;
      }
    }

    const btn = document.getElementById("btn-simpan-mutasi");
    state.isSubmittingMutasi = true;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan Rakit / Konversi...';
    }

    const payload = {
      tanggalCustom: tanggalIso ? isoToDmy(tanggalIso) : "",
      penerima,
      keterangan: keteranganGlobal,
      keteranganGlobal,
      itemsKeluar: state.konversiKeluar.map((it) => ({
        idBarang: it.idBarang,
        namaBarang: it.namaBarang,
        qty: roundQty2(it.qty)
      })),
      itemsMasuk: state.konversiMasuk.map((it) => ({
        idBarang: it.idBarang,
        namaBarang: it.namaBarang,
        qty: roundQty2(it.qty)
      }))
    };

    let res;
    try {
      res = await window.POS_API.simpanKonversiStok(
        payload,
        window.POS_API.generateClientRequestId("CNV")
      );
    } finally {
      state.isSubmittingMutasi = false;
      if (btn) {
        btn.disabled = false;
      }
      onMutasiJenisChange();
    }

    if (!res || !res.sukses) {
      window.POS_AUTH.showToast(
        (res && res.pesan) || "Gagal menyimpan Rakit / Konversi Stok.",
        "error"
      );
      return;
    }

    if (res.data && Array.isArray(res.data.updatedStocks) && res.data.updatedStocks.length > 0) {
      res.data.updatedStocks.forEach((u) => {
        if (!u || !u.idBarang) return;
        const prod = state.produk.find((p) => p.id === u.idBarang);
        if (prod && u.stokSesudah !== undefined) {
          prod.stok = roundQty2(u.stokSesudah);
        }
      });
    } else {
      state.konversiKeluar.forEach((it) => {
        const prod = state.produk.find((p) => p.id === it.idBarang);
        if (prod) prod.stok = roundQty2(Number(prod.stok) - Number(it.qty));
      });
      state.konversiMasuk.forEach((it) => {
        const prod = state.produk.find((p) => p.id === it.idBarang);
        if (prod) prod.stok = roundQty2(Number(prod.stok) + Number(it.qty));
      });
    }

    state.konversiKeluar = [];
    state.konversiMasuk = [];
    const ketEl = document.getElementById("mutasi-ket-global");
    if (ketEl) ketEl.value = "";

    renderKonversiLists();
    renderMutasiSelect();
    renderKasirProduk();
    renderHomeSummary();

    window.dispatchEvent(
      new CustomEvent("pos:produkUpdated", {
        detail: { cabang: state.cabang, count: state.produk.length }
      })
    );

    window.POS_AUTH.showToast(
      res.pesan || "Rakit / Konversi Stok berhasil disimpan!",
      "success"
    );
  }

  async function submitMutasiStok() {
    const jenisTrx = (document.getElementById("mutasi-jenis") || {}).value || "MASUK";
    if (jenisTrx === "KONVERSI") {
      return submitKonversiStok();
    }

    if (state.isSubmittingMutasi) return;
    if (!ensureOperationalBranch("menyimpan mutasi stok")) return;

    if (state.mutasiBatch.length === 0) {
      window.POS_AUTH.showToast("Tambahkan minimal 1 barang ke daftar batch.", "error");
      return;
    }

    const tanggalIso = (document.getElementById("mutasi-tanggal") || {}).value || "";
    const penerima = String((document.getElementById("mutasi-penerima") || {}).value || "").trim();
    const keteranganGlobal = String(
      (document.getElementById("mutasi-ket-global") || {}).value || ""
    ).trim();

    if (jenisTrx === "KELUAR" && !keteranganGlobal) {
      window.POS_AUTH.showToast("Keterangan umum wajib diisi untuk Barang Keluar.", "error");
      return;
    }

    const btn = document.getElementById("btn-simpan-mutasi");
    state.isSubmittingMutasi = true;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan Mutasi...';
    }

    const payload = {
      jenisTrx,
      tanggalCustom: tanggalIso ? isoToDmy(tanggalIso) : "",
      penerima,
      keteranganGlobal,
      daftarBarang: state.mutasiBatch
    };

    const res = await window.POS_API.simpanMutasiStok(
      payload,
      window.POS_API.generateClientRequestId("STK")
    );

    state.isSubmittingMutasi = false;
    if (btn) {
      btn.disabled = false;
    }
    onMutasiJenisChange();

    if (!res.sukses) {
      window.POS_AUTH.showToast(res.pesan || "Gagal menyimpan mutasi stok.", "error");
      return;
    }

    // Optimistic update stok lokal
    const pengali = jenisTrx === "KELUAR" ? -1 : 1;
    state.mutasiBatch.forEach((it) => {
      const prod = state.produk.find((p) => p.id === it.idBarang);
      if (prod) prod.stok = Number(prod.stok) + it.qtyPcs * pengali;
    });

    state.mutasiBatch = [];
    const ketEl = document.getElementById("mutasi-ket-global");
    if (ketEl) ketEl.value = "";
    renderMutasiBatchList();
    renderMutasiSelect();
    renderKasirProduk();
    renderHomeSummary();

    window.POS_AUTH.showToast(res.pesan || "Mutasi stok berhasil disimpan!", "success");
  }

  // ==========================================================================
  // 8. RIWAYAT TRANSAKSI & ARUS KAS + SOFT-DELETE VOID
  // ==========================================================================

  function switchRiwayatTab(tab) {
    state.riwayatTab = tab === "kas" || tab === "stok" ? tab : "trx";

    const btnTrx = document.getElementById("tab-btn-trx");
    const btnKas = document.getElementById("tab-btn-kas");
    const btnStok = document.getElementById("tab-btn-stok");
    const paneTrx = document.getElementById("tab-riwayat-trx");
    const paneKas = document.getElementById("tab-riwayat-kas");
    const paneStok = document.getElementById("tab-riwayat-stok");

    if (btnTrx) btnTrx.classList.toggle("active", state.riwayatTab === "trx");
    if (btnKas) btnKas.classList.toggle("active", state.riwayatTab === "kas");
    if (btnStok) btnStok.classList.toggle("active", state.riwayatTab === "stok");
    if (paneTrx) paneTrx.classList.toggle("active", state.riwayatTab === "trx");
    if (paneKas) paneKas.classList.toggle("active", state.riwayatTab === "kas");
    if (paneStok) paneStok.classList.toggle("active", state.riwayatTab === "stok");
  }
  function isKaryawanRole() {
    const sess = window.POS_AUTH.getSession();
    return Boolean(sess && sess.activeRole === "Karyawan");
  }

  function applyRiwayatRoleRestrictions() {
    const isKaryawan = isKaryawanRole();
    const tabsWrap = document.querySelector(".riwayat-period-tabs");
    const btnSemua = document.getElementById("riwayat-period-semua");
    const dateWrap = document.getElementById("riwayat-date-range-wrap");

    if (btnSemua) btnSemua.style.display = isKaryawan ? "none" : "";
    if (tabsWrap) tabsWrap.classList.toggle("two-cols", isKaryawan);

    if (isKaryawan) {
      if (dateWrap) dateWrap.style.display = "none";
      if (state.riwayatPeriod === "semua") {
        state.riwayatPeriod = "hari_ini";
        const today = getTodayWibIso();
        const tglMulaiEl = document.getElementById("riwayat-tgl-mulai");
        const tglAkhirEl = document.getElementById("riwayat-tgl-akhir");
        if (tglMulaiEl) tglMulaiEl.value = today;
        if (tglAkhirEl) tglAkhirEl.value = today;
      }
    }
  }
  function setRiwayatPeriod(mode) {
    if (isKaryawanRole() && mode === "semua") {
      mode = "hari_ini";
    }
    applyRiwayatRoleRestrictions();
    state.riwayatPeriod = mode || "hari_ini";

    ["hari_ini", "kemarin", "semua"].forEach((m) => {
      const btn = document.getElementById("riwayat-period-" + m);
      if (btn) btn.classList.toggle("active", m === state.riwayatPeriod);
    });

    const dateWrap = document.getElementById("riwayat-date-range-wrap");
    const tglMulaiEl = document.getElementById("riwayat-tgl-mulai");
    const tglAkhirEl = document.getElementById("riwayat-tgl-akhir");
    const btnTutup = document.getElementById("btn-tutup-kas-riwayat");

    if (state.riwayatPeriod === "hari_ini") {
      const today = getTodayWibIso();
      if (tglMulaiEl) tglMulaiEl.value = today;
      if (tglAkhirEl) tglAkhirEl.value = today;
      if (dateWrap) dateWrap.style.display = "none";
      if (btnTutup) btnTutup.innerHTML = '<i class="fas fa-cash-register"></i> Tutup Kas Manual';
    } else if (state.riwayatPeriod === "kemarin") {
      const yest = getYesterdayWibIso();
      if (tglMulaiEl) tglMulaiEl.value = yest;
      if (tglAkhirEl) tglAkhirEl.value = yest;
      if (dateWrap) dateWrap.style.display = "none";
      if (btnTutup) btnTutup.innerHTML = '<i class="fas fa-cash-register"></i> Tutup Kas Kemarin';
    } else {
      if (tglMulaiEl) tglMulaiEl.value = "";
      if (tglAkhirEl) tglAkhirEl.value = "";
      if (dateWrap) dateWrap.style.display = "flex";
      if (btnTutup) btnTutup.innerHTML = '<i class="fas fa-cash-register"></i> Tutup Kas Tgl Ini';
    }

    loadRiwayatOperasional();
  }

  async function loadRiwayatOperasional() {
    applyRiwayatRoleRestrictions();
    const noticeEl = document.getElementById("riwayat-backend-notice");
    const trxBox = document.getElementById("riwayat-trx-container");
    const kasBox = document.getElementById("riwayat-kas-container");
    const stokBox = document.getElementById("riwayat-stok-container");
    const kuBox = document.getElementById("riwayat-kolom-uang");

    if (!isOperationalBranch()) {
      if (kuBox) kuBox.innerHTML = '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu untuk melihat ringkasan kas.</p>';
      if (trxBox) trxBox.innerHTML = '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu untuk melihat riwayat.</p>';
      if (kasBox) kasBox.innerHTML = '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu untuk melihat riwayat.</p>';
      if (stokBox) stokBox.innerHTML = '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu untuk melihat riwayat.</p>';
      return;
    }

    if (noticeEl) noticeEl.style.display = "none";
    if (kuBox) kuBox.innerHTML = '<p class="empty-state-text"><i class="fas fa-spinner fa-spin"></i> Menghitung posisi kas &amp; rekap...</p>';
    if (trxBox) trxBox.innerHTML = '<p class="empty-state-text">Memuat riwayat transaksi...</p>';
    if (kasBox) kasBox.innerHTML = '<p class="empty-state-text">Memuat riwayat arus kas...</p>';
    if (stokBox) stokBox.innerHTML = '<p class="empty-state-text">Memuat riwayat mutasi stok...</p>';

    const tglMulai = (document.getElementById("riwayat-tgl-mulai") || {}).value || "";
    const tglAkhir = (document.getElementById("riwayat-tgl-akhir") || {}).value || "";
    const isAllDates = state.riwayatPeriod === "semua" && !tglMulai && !tglAkhir;

    const res = await window.POS_API.getRiwayatOperasional({
      tglMulai: tglMulai ? isoToDmy(tglMulai) : "",
      tglAkhir: tglAkhir ? isoToDmy(tglAkhir) : "",
      allDates: isAllDates
    });

    if (!res.sukses) {
      if (res.code === "UNKNOWN_ACTION" || res.code === "MODULE_NOT_INSTALLED") {
        if (noticeEl) {
          noticeEl.innerHTML =
            '<i class="fas fa-wrench"></i> Endpoint <code>getRiwayatOperasional</code> belum dipasang di backend.';
          noticeEl.style.display = "block";
        }
        state.riwayatTrx = state.localSessionTrx.filter((x) => x.cabang === state.cabang);
        state.riwayatKas = state.localSessionKas.filter((x) => x.cabang === state.cabang);
        state.riwayatStok = [];
        renderRiwayatTables();
        return;
      }

      window.POS_AUTH.showToast(res.pesan || "Gagal memuat riwayat operasional.", "error");
      if (kuBox) kuBox.innerHTML = `<p class="empty-state-text">${escapeHtml(res.pesan || "Gagal memuat ringkasan.")}</p>`;
      if (trxBox) trxBox.innerHTML = `<p class="empty-state-text">${escapeHtml(res.pesan || "Gagal memuat data.")}</p>`;
      if (kasBox) kasBox.innerHTML = `<p class="empty-state-text">${escapeHtml(res.pesan || "Gagal memuat data.")}</p>`;
      if (stokBox) stokBox.innerHTML = `<p class="empty-state-text">${escapeHtml(res.pesan || "Gagal memuat data.")}</p>`;
      return;
    }

    const data = res.data || {};
    state.riwayatTrx = Array.isArray(data.transaksi) ? data.transaksi : [];
    state.riwayatKas = Array.isArray(data.arusKas) ? data.arusKas : [];
    state.riwayatStok = Array.isArray(data.mutasiStok) ? data.mutasiStok : [];

    if (data.ringkasanKolomUang) {
      state.ringkasanKolomUang = data.ringkasanKolomUang;
      const sess = window.POS_AUTH.getSession();
      renderKolomUangArusKas(
        state.ringkasanKolomUang,
        state.cabang,
        sess ? sess.activeRole : "",
        "riwayat-kolom-uang"
      );
    }
    renderRiwayatTables();
  }

  async function tutupKasFromRiwayat() {
    if (!ensureOperationalBranch("melakukan tutup kas")) return;

    const tglMulai = (document.getElementById("riwayat-tgl-mulai") || {}).value || "";
    const tglTargetIso = tglMulai || getTodayWibIso();
    const tglLabel = isoToDmy(tglTargetIso);

    const konfirm = window.confirm(
      `Proses Tutup Kas Laci cabang ${state.cabang.toUpperCase()} untuk tanggal ${tglLabel}?\nSisa kas laci akan dipindahkan otomatis ke saldo hari berikutnya.`
    );
    if (!konfirm) return;

    const btn = document.getElementById("btn-tutup-kas-riwayat");
    const prevHtml = btn ? btn.innerHTML : "";
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memproses...';
    }

    const res = await window.POS_API.tutupKas(tglLabel);

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = prevHtml;
    }

    if (!res.sukses) {
      window.POS_AUTH.showToast(res.pesan || "Gagal melakukan tutup kas.", "error");
      return;
    }

    window.POS_AUTH.showToast(res.pesan || "Tutup Kas berhasil diproses!", "success");
    await loadRiwayatOperasional();
  }

  async function generateLaporanKasirPdf(shareToWa) {
    if (!ensureOperationalBranch("membuat laporan kasir")) return;

    const rk = state.ringkasanKolomUang;
    if (!rk || !rk.posisiKasToko || !rk.pergerakanPeriode) {
      window.POS_AUTH.showToast("Data ringkasan belum siap. Muat ulang halaman dulu.", "error");
      return;
    }

    const storeCfg = getReceiptStoreConfig();
    const periode = rk.periode || {};
    const tglMulaiStr = periode.tglMulai || isoToDmy(getTodayWibIso());
    const tglAkhirStr = periode.tglAkhir || tglMulaiStr;
    const tglLabel = tglMulaiStr === tglAkhirStr ? tglMulaiStr : `${tglMulaiStr} s/d ${tglAkhirStr}`;
    const fileDateSlug = String(tglMulaiStr).replace(/\//g, "-").replace(/[^0-9A-Za-z_-]/g, "");
    const fileName = `Laporan_Kasir_${state.cabang.toUpperCase()}_${fileDateSlug || "Rekap"}.pdf`;

    const gerak = rk.pergerakanPeriode;
    const posisi = rk.posisiKasToko;
    const bunda = gerak.uangKeBunda || {};
    const totalPemasukan = (Number(gerak.penjualanTotal) || 0) + (Number(gerak.pemasukanLain) || 0);
    const totalPengeluaran = Number(gerak.pengeluaranTotal) || 0;
    const totalKeBunda = Number(bunda.totalKeBunda) || 0;
    const sisaLaci = Number(posisi.sisaKasLaci) || 0;

    // Susun teks ringkasan WhatsApp
    const waLines = [
      `*LAPORAN KASIR HARIAN — ${storeCfg.namaToko}*`,
      `Cabang: ${state.cabang.toUpperCase()}`,
      `Tanggal: ${tglLabel}`,
      ``,
      `• Total Pemasukan: ${formatRupiah(totalPemasukan)}`,
      `  (Tunai: ${formatRupiah(gerak.penjualanTunai)} | Non-Tunai: ${formatRupiah(gerak.penjualanNonTunai)})`,
      `• Pengeluaran Toko: ${formatRupiah(totalPengeluaran)}`,
      `• Uang ke Bunda: ${formatRupiah(totalKeBunda)}`,
      `  (Setoran: ${formatRupiah(bunda.setoranToko)} | TF Langsung: ${formatRupiah(bunda.transferLangsungPelanggan)})`,
      `• *Sisa Uang Laci: ${formatRupiah(sisaLaci)}*`
    ];
    if (
      isRekTokoEnabledForBranch(state.cabang) &&
      posisi.saldoRekeningToko !== null &&
      posisi.saldoRekeningToko !== undefined
    ) {
      waLines.push(`• Saldo Rekening Toko: ${formatRupiah(posisi.saldoRekeningToko)}`);
    }
    const waText = waLines.join("\n");

    // Cek ketersediaan jsPDF
    if (!window.jspdf || !window.jspdf.jsPDF) {
      if (shareToWa) {
        window.open("https://wa.me/?text=" + encodeURIComponent(waText), "_blank");
        window.POS_AUTH.showToast("Library PDF belum termuat, membuka rekap teks di WhatsApp.", "info");
      } else {
        window.POS_AUTH.showToast("Library PDF belum termuat. Cek koneksi internet lalu refresh.", "error");
      }
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });

    // Header Laporan (Gaya Laporan_Kasir v2.0)
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text(String(storeCfg.namaToko || "AL-KAUTSAR FILTER AIR").toUpperCase(), 14, 15);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text(`Laporan Kasir Harian | Cabang: ${state.cabang.toUpperCase()} | Tanggal: ${tglLabel}`, 14, 21);

    // 4 Kartu KPI Warna di Atas PDF
    const cards = [
      { title: "TOTAL PEMASUKAN", val: formatRupiah(totalPemasukan), bg: [16, 185, 129] },
      { title: "PENGELUARAN", val: formatRupiah(totalPengeluaran), bg: [239, 68, 68] },
      { title: "UANG KE BUNDA", val: formatRupiah(totalKeBunda), bg: [245, 158, 11] },
      { title: "SISA UANG LACI", val: formatRupiah(sisaLaci), bg: [14, 165, 233] }
    ];
    const startX = 14;
    const cardW = 43.5;
    const gap = 3;
    cards.forEach((c, idx) => {
      const x = startX + idx * (cardW + gap);
      doc.setFillColor(c.bg[0], c.bg[1], c.bg[2]);
      doc.roundedRect(x, 26, cardW, 17, 2, 2, "F");
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.text(c.title, x + 3, 32);
      doc.setFontSize(10.5);
      doc.text(c.val, x + 3, 39.5);
    });

    // Gabungkan Baris Arus Kas Manual (non-penjualan kasir) + Baris Penjualan
    const tableRows = [];
    const activeKas = state.riwayatKas.filter((k) => !isRowVoided(k));
    activeKas.forEach((k) => {
      // Hindari duplikasi baris penjualan kasir yang sudah tampil di tabel transaksi
      if (String(k.kodeCoa || "").toUpperCase() === "401-PENJUALAN" && String(k.refId || "").startsWith("TRX")) {
        return;
      }
      // Tampilkan Pindah Kas Internal 1 baris saja di PDF (sisi Kas Laci -> Rekening Toko) agar tidak terlihat ganda
      if (
        String(k.kodeCoa || "").toUpperCase() === "101-PINDAH_KAS" &&
        String(k.kategori || "").toLowerCase() === "pemasukan"
      ) {
        return;
      }
      const isMasuk = String(k.kategori || "").toLowerCase() === "pemasukan" || String(k.kategori || "").toLowerCase() === "saldo awal";
      const nom = k.nominal !== undefined ? k.nominal : isMasuk ? k.kasMasuk : k.kasKeluar;
      tableRows.push([
        k.tanggal || "-",
        k.idKas || "-",
        `Arus Kas (${k.kategori || "-"})`,
        "-",
        `${k.jenis || ""} - ${k.keterangan || ""}`.trim(),
        formatRupiah(nom),
        k.akunKas || "Kas Laci"
      ]);
    });

    const activeTrx = state.riwayatTrx.filter((t) => !isRowVoided(t));
    activeTrx.forEach((t) => {
      const itemLines =
        Array.isArray(t.items) && t.items.length > 0
          ? t.items.map((it) => `• ${it.nama} (${it.qty} x ${formatRupiah(it.harga)})`).join("\n")
          : "-";
      tableRows.push([
        `${t.tanggal || "-"}\n${t.waktu || ""}`.trim(),
        t.idTrx || "-",
        "Penjualan",
        itemLines,
        `Pelanggan: ${t.pelanggan || "Umum"}\n(${t.metode || "Tunai"} - ${t.akunKas || "-"})`,
        formatRupiah(t.totalBelanja),
        t.status || "Lunas"
      ]);
    });

    if (typeof doc.autoTable === "function") {
      doc.autoTable({
        startY: 47,
        head: [["Tgl/Waktu", "ID", "Jenis", "Nama Barang", "Keterangan", "Nominal", "Status"]],
        body: tableRows.length > 0 ? tableRows : [["-", "-", "Belum ada data pada periode ini", "-", "-", "Rp 0", "-"]],
        styles: { fontSize: 8, cellPadding: 2.2, valign: "top", textColor: [30, 41, 59] },
        headStyles: { fillColor: [51, 65, 85], textColor: [255, 255, 255], fontStyle: "bold" },
        columnStyles: {
          0: { cellWidth: 22 },
          1: { cellWidth: 27 },
          2: { cellWidth: 22 },
          3: { cellWidth: 43 },
          4: { cellWidth: 34 },
          5: { cellWidth: 20, halign: "right", fontStyle: "bold" },
          6: { cellWidth: 16 }
        },
        margin: { left: 14, right: 14 }
      });
    }

    if (!shareToWa) {
      doc.save(fileName);
      window.POS_AUTH.showToast(`PDF ${fileName} berhasil diunduh.`, "success");
      return;
    }

    // Mode Lapor Bos: Share PDF langsung ke WhatsApp di HP (Android/iOS), fallback download + wa.me di Desktop
    try {
      const pdfBlob = doc.output("blob");
      const pdfFile = new File([pdfBlob], fileName, { type: "application/pdf" });
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        await navigator.share({
          files: [pdfFile],
          title: `Laporan Kasir ${tglLabel}`,
          text: waText
        });
        return;
      }
    } catch (err) {
      if (err && err.name === "AbortError") return; // User batal share
    }

    // Fallback Desktop / Browser yang tidak mendukung Web Share File
    doc.save(fileName);
    window.open("https://wa.me/?text=" + encodeURIComponent(waText), "_blank");
    window.POS_AUTH.showToast(
      `PDF ${fileName} otomatis diunduh — silakan lampirkan ke chat WhatsApp yang baru terbuka.`,
      "success"
    );
  }

  function isRowVoided(row) {
    if (!row) return false;
    const v =
      row.isVoid !== undefined
        ? row.isVoid
        : row.is_void !== undefined
        ? row.is_void
        : row.Is_Void;
    if (v === true) return true;
    const vs = String(v ?? "").trim().toLowerCase();
    if (vs === "true" || vs === "1" || vs === "ya") return true;

    const sv =
      row.statusVoid !== undefined
        ? row.statusVoid
        : row.status_void !== undefined
        ? row.status_void
        : row.Status_Void;
    return String(sv ?? "").trim().toUpperCase() === "VOID";
  }

  function renderRiwayatTables() {
    const q = String((document.getElementById("riwayat-search") || {}).value || "")
      .trim()
      .toLowerCase();
    const bolehVoid = window.POS_AUTH.canVoid();

    // 1. TABEL TRANSAKSI (OTOMATIS SEMBUNYIKAN Is_Void = TRUE)
    const trxBox = document.getElementById("riwayat-trx-container");
    if (trxBox) {
      const activeTrx = state.riwayatTrx.filter((t) => {
        if (isRowVoided(t)) return false;
        if (!q) return true;
        return (
          String(t.idTrx || "").toLowerCase().includes(q) ||
          String(t.pelanggan || "").toLowerCase().includes(q) ||
          String(t.kasir || "").toLowerCase().includes(q)
        );
      });

      if (activeTrx.length === 0) {
        trxBox.innerHTML = '<p class="empty-state-text">Tidak ada transaksi aktif pada filter ini.</p>';
      } else {
        const rowsHtml = activeTrx
          .map((t) => {
            const badgeCls = String(t.status || "").toLowerCase() === "hutang" ? "hutang" : "lunas";
            const editBtn = bolehVoid
              ? `<button type="button" class="btn-aksi" style="background:#fef3c7; color:#92400e; border-color:#fcd34d;" onclick="POS_RETAIL.startEditTransaksi('${escapeHtml(t.idTrx)}')">
                   <i class="fas fa-pen"></i> Edit
                 </button>`
              : "";
            const voidBtn = bolehVoid
              ? `<button type="button" class="btn-aksi btn-void" onclick="POS_RETAIL.openVoidModal('trx', '${escapeHtml(t.idTrx)}')">
                   <i class="fas fa-ban"></i> Void
                 </button>`
              : "";

            return `
              <tr>
                <td>
                  <strong>${escapeHtml(t.idTrx)}</strong>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(t.tanggal)} ${escapeHtml(t.waktu || "")}</div>
                </td>
                <td>
                  ${escapeHtml(t.pelanggan || "Umum")}
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(t.metode || "Tunai")} &bull; ${escapeHtml(t.akunKas || "-")}</div>
                </td>
                <td><span class="badge ${badgeCls}">${escapeHtml(t.status || "Lunas")}</span></td>
                <td style="text-align:right; font-weight:700;">${formatRupiah(t.totalBelanja)}</td>
                  <td style="white-space:nowrap;">
                  <button type="button" class="btn-aksi" onclick="POS_RETAIL.reprintFromRiwayat('${escapeHtml(t.idTrx)}')">
                    <i class="fas fa-print"></i> Struk
                  </button>
                  ${editBtn}
                  ${voidBtn}
                </td>
              </tr>
            `;
          })
          .join("");

        trxBox.innerHTML = `
          <table>
            <thead>
              <tr>
                <th>ID &amp; Tanggal</th>
                <th>Pelanggan</th>
                <th>Status</th>
                <th style="text-align:right;">Total</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `;
      }
    }

    // 2. TABEL ARUS KAS (OTOMATIS SEMBUNYIKAN Is_Void = TRUE)
    const kasBox = document.getElementById("riwayat-kas-container");
    if (kasBox) {
      const activeKas = state.riwayatKas.filter((k) => {
        if (isRowVoided(k)) return false;
        if (!q) return true;
        return (
          String(k.idKas || "").toLowerCase().includes(q) ||
          String(k.jenis || "").toLowerCase().includes(q) ||
          String(k.keterangan || "").toLowerCase().includes(q) ||
          String(k.akunKas || "").toLowerCase().includes(q)
        );
      });

      if (activeKas.length === 0) {
        kasBox.innerHTML = '<p class="empty-state-text">Tidak ada data arus kas aktif pada filter ini.</p>';
      } else {
        const rowsHtml = activeKas
          .map((k) => {
            const katLower = String(k.kategori || "").toLowerCase();
            const isMasuk = katLower === "pemasukan" || katLower === "saldo awal";
            const nominal = k.nominal !== undefined ? k.nominal : isMasuk ? k.kasMasuk : k.kasKeluar;
            const voidBtn = bolehVoid
              ? `<button type="button" class="btn-aksi btn-void" onclick="POS_RETAIL.openVoidModal('kas', '${escapeHtml(k.idKas)}')">
                   <i class="fas fa-ban"></i> Void
                 </button>`
              : "-";

            return `
              <tr>
                <td>
                  <strong>${escapeHtml(k.idKas)}</strong>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(k.tanggal)}</div>
                </td>
                <td>
                  <span class="badge ${isMasuk ? "pemasukan" : "pengeluaran"}">${escapeHtml(k.kategori)}</span>
                  <div style="font-size:12px; font-weight:600; margin-top:2px;">${escapeHtml(k.jenis || "-")}</div>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(k.keterangan || "")}</div>
                </td>
                <td>
                  <div>${escapeHtml(k.akunKas || "Kas Laci")}</div>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(k.kodeCoa || "-")}</div>
                </td>
                <td style="text-align:right; font-weight:700; color:${isMasuk ? "#15803d" : "#b91c1c"};">
                  ${isMasuk ? "+" : "-"} ${formatRupiah(nominal)}
                </td>
                <td>${voidBtn}</td>
              </tr>
            `;
          })
          .join("");

        kasBox.innerHTML = `
          <table>
            <thead>
              <tr>
                <th>ID &amp; Tanggal</th>
                <th>Kategori &amp; Keterangan</th>
                <th>Akun Kas / COA</th>
                <th style="text-align:right;">Nominal</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `;
      }
    }
    // 3. TABEL RIWAYAT MUTASI STOK (BARANG MASUK / KELUAR)
    const stokBox = document.getElementById("riwayat-stok-container");
    if (stokBox) {
      const activeStok = state.riwayatStok.filter((m) => {
        if (isRowVoided(m)) return false;
        if (!q) return true;
        return (
          String(m.idRestock || "").toLowerCase().includes(q) ||
          String(m.idBarang || "").toLowerCase().includes(q) ||
          String(m.namaBarang || "").toLowerCase().includes(q) ||
          String(m.penerima || "").toLowerCase().includes(q) ||
          String(m.keterangan || "").toLowerCase().includes(q) ||
          String(m.refId || "").toLowerCase().includes(q) ||
          String(m.arah || "").toLowerCase().includes(q)
        );
      });

      if (activeStok.length === 0) {
        stokBox.innerHTML =
          '<p class="empty-state-text">Tidak ada riwayat mutasi stok pada filter ini.</p>';
      } else {
        const rowsHtml = activeStok
          .map((m) => {
            const isKeluar = String(m.arah || "").toUpperCase() === "KELUAR";
            const ketRaw = String(m.keterangan || "");
            const ketUpper = ketRaw.toUpperCase();
            const isKonvKeluar =
              ketUpper.includes("[KONVERSI KELUAR]") || (Boolean(m.isKonversi) && isKeluar);
            const isKonvMasuk =
              ketUpper.includes("[KONVERSI MASUK]") || (Boolean(m.isKonversi) && !isKeluar);
            const isKonv = isKonvKeluar || isKonvMasuk;

            let refGroup = String(m.refId || m.Ref_ID || "").trim();
            if (!refGroup && isKonv) {
              const idMatch = String(m.idRestock || "").match(/^(?:OUT|IN)-(CNV-[A-Z0-9-]+)-\d+$/i);
              if (idMatch) refGroup = idMatch[1];
            }

            let arahBadgeHtml = `<span class="badge ${isKeluar ? "pengeluaran" : "pemasukan"}">${isKeluar ? "KELUAR" : "MASUK"}</span>`;
            if (isKonvKeluar) {
              arahBadgeHtml = '<span class="badge rakit-keluar">RAKIT KELUAR</span>';
            } else if (isKonvMasuk) {
              arahBadgeHtml = '<span class="badge rakit-masuk">RAKIT MASUK</span>';
            }

            const refBadgeHtml =
              isKonv && refGroup
                ? ` <span class="badge rakit-ref" title="Grup Rakitan / Konversi"><i class="fas fa-link"></i> ${escapeHtml(refGroup)}</span>`
                : "";

            return `
              <tr>
                <td>
                  <strong>${escapeHtml(m.idRestock)}</strong>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(m.tanggal)}</div>
                </td>
                <td>
                  <strong>${escapeHtml(m.namaBarang || "-")}</strong>
                  <div style="font-size:11px; color:#64748b;">${escapeHtml(m.idBarang || "-")} &bull; PJ: ${escapeHtml(m.penerima || "-")}</div>
                </td>
                <td>
                  <div style="display:flex; flex-wrap:wrap; align-items:center; gap:4px;">${arahBadgeHtml}${refBadgeHtml}</div>
                  <div style="font-size:11px; color:#64748b; margin-top:3px;">${escapeHtml(m.keterangan || "-")}</div>
                </td>
                <td style="text-align:right; font-weight:700; color:${isKeluar ? "#b91c1c" : "#15803d"}; white-space:nowrap;">
                  ${isKeluar ? "-" : "+"} ${Number(m.qty || 0).toLocaleString("id-ID")} Pcs
                </td>
              </tr>
            `;
          })
          .join("");

        stokBox.innerHTML = `
          <table>
            <thead>
              <tr>
                <th>ID &amp; Tanggal</th>
                <th>Barang &amp; PJ</th>
                <th>Arah &amp; Keterangan</th>
                <th style="text-align:right;">Qty</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        `;
      }
    }
  }

  async function reprintFromRiwayat(idTrx) {
    // Cek dulu apakah item sudah ada di riwayat/sesi lokal
    const localFound = state.riwayatTrx.find((t) => t.idTrx === idTrx);
    if (localFound && Array.isArray(localFound.items) && localFound.items.length > 0) {
      window.POS_RECEIPT.openReceipt(
        Object.assign({ pengaturan: getReceiptStoreConfig() }, localFound)
      );
      return;
    }

    window.POS_AUTH.showToast("Mengambil rincian struk dari server...", "info");
    const res = await window.POS_API.getDetailTransaksi(idTrx);
    if (!res.sukses || !res.data) {
      window.POS_AUTH.showToast(
        res.pesan || "Detail item belum tersedia dari server.",
        "error"
      );
      return;
    }

    window.POS_RECEIPT.openReceipt(
      Object.assign({ pengaturan: getReceiptStoreConfig() }, res.data)
    );
  }

  function openVoidModal(type, id) {
    if (!window.POS_AUTH.canVoid()) {
      window.POS_AUTH.showToast("Hanya Manajer, Bos, dan Admin yang dapat melakukan Void.", "error");
      return;
    }

    let infoHtml = "";
    if (type === "trx") {
      const trx = state.riwayatTrx.find((t) => t.idTrx === id);
      if (!trx) return;
      state.voidTarget = { type: "trx", id };
      infoHtml = `
        <strong>ID Transaksi:</strong> ${escapeHtml(trx.idTrx)}<br>
        <strong>Tanggal:</strong> ${escapeHtml(trx.tanggal)}<br>
        <strong>Pelanggan:</strong> ${escapeHtml(trx.pelanggan || "Umum")}<br>
        <strong>Total:</strong> ${formatRupiah(trx.totalBelanja)}
      `;
    } else {
      const kas = state.riwayatKas.find((k) => k.idKas === id);
      if (!kas) return;
      state.voidTarget = { type: "kas", id };
      const nom = kas.nominal !== undefined ? kas.nominal : kas.kasMasuk || kas.kasKeluar || 0;
      infoHtml = `
        <strong>ID Arus Kas:</strong> ${escapeHtml(kas.idKas)}<br>
        <strong>Tanggal:</strong> ${escapeHtml(kas.tanggal)}<br>
        <strong>Jenis:</strong> ${escapeHtml(kas.kategori)} &mdash; ${escapeHtml(kas.jenis)}<br>
        <strong>Nominal:</strong> ${formatRupiah(nom)}
      `;
    }

    const infoEl = document.getElementById("void-target-info");
    const reasonEl = document.getElementById("void-reason-input");
    if (infoEl) infoEl.innerHTML = infoHtml;
    if (reasonEl) reasonEl.value = "";

    const modal = document.getElementById("modal-void");
    if (modal) {
      modal.classList.add("open");
      modal.style.display = "flex";
    }
  }

  function closeVoidModal() {
    state.voidTarget = null;
    const modal = document.getElementById("modal-void");
    if (modal) {
      modal.classList.remove("open");
      modal.style.display = "none";
    }
  }

  async function confirmVoid() {
    if (!state.voidTarget) return;

    const reasonEl = document.getElementById("void-reason-input");
    const reason = String(reasonEl ? reasonEl.value : "").trim();
    if (reason.length < 3) {
      window.POS_AUTH.showToast("Alasan Void wajib diisi (minimal 3 karakter).", "error");
      return;
    }

    const btn = document.getElementById("btn-confirm-void");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Memproses Void...';
    }

    let res;
    if (state.voidTarget.type === "trx") {
      res = await window.POS_API.voidTransaksi({ idTrx: state.voidTarget.id, reason });
    } else {
      res = await window.POS_API.voidArusKas({ idKas: state.voidTarget.id, reason });
    }

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-trash-can"></i> Ya, Proses Void Sekarang';
    }

    if (!res.sukses) {
      window.POS_AUTH.showToast(res.pesan || "Gagal memproses Void.", "error");
      return;
    }

    // Tandai void di state lokal juga agar langsung hilang dari tabel
    if (state.voidTarget.type === "trx") {
      state.riwayatTrx.forEach((t) => {
        if (t.idTrx === state.voidTarget.id) t.isVoid = true;
      });
      state.localSessionTrx.forEach((t) => {
        if (t.idTrx === state.voidTarget.id) t.isVoid = true;
      });
    } else {
      const voidedIds =
        res.data && Array.isArray(res.data.voidedIds)
          ? res.data.voidedIds
          : [state.voidTarget.id];
      state.riwayatKas.forEach((k) => {
        if (voidedIds.includes(k.idKas)) k.isVoid = true;
      });
      state.localSessionKas.forEach((k) => {
        if (voidedIds.includes(k.idKas)) k.isVoid = true;
      });
    }

    closeVoidModal();
    renderRiwayatTables();
    window.POS_AUTH.showToast(res.pesan || "Data berhasil di-void secara bersih.", "success");

    // Sinkronisasi ulang stok & rekap terbaru dari server
    loadBootstrap().catch(() => {});
    loadRiwayatOperasional().catch(() => {});
  }

  // ==========================================================================
  // 9. PENGATURAN STRUK CABANG
  // ==========================================================================

  function fillPengaturanForm() {
    const cfg = getReceiptStoreConfig();
    const namaEl = document.getElementById("set-nama-toko");
    const alamatEl = document.getElementById("set-alamat-toko");
    const telpEl = document.getElementById("set-telp-toko");
    const footerEl = document.getElementById("set-footer-struk");

    if (namaEl) namaEl.value = cfg.namaToko;
    if (alamatEl) alamatEl.value = cfg.alamatToko;
    if (telpEl) telpEl.value = cfg.telpToko;
    if (footerEl) footerEl.value = cfg.footerStruk;
  }

  async function submitPengaturanStruk(event) {
    event.preventDefault();
    if (!ensureOperationalBranch("menyimpan pengaturan struk")) return;

    const namaToko = String((document.getElementById("set-nama-toko") || {}).value || "").trim();
    const alamatToko = String((document.getElementById("set-alamat-toko") || {}).value || "").trim();
    const telpToko = String((document.getElementById("set-telp-toko") || {}).value || "").trim();
    const footerStruk = String((document.getElementById("set-footer-struk") || {}).value || "").trim();

    if (!namaToko) {
      window.POS_AUTH.showToast("Nama toko di struk wajib diisi.", "error");
      return;
    }

    const btn = document.getElementById("btn-simpan-pengaturan");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';
    }

    const payload = {
      NAMA_TOKO: namaToko,
      ALAMAT_TOKO: alamatToko,
      NO_TELP: telpToko,
      FOOTER_STRUK: footerStruk
    };

    const res = await window.POS_API.simpanPengaturanToko(payload);

    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-floppy-disk"></i> Simpan Pengaturan Struk';
    }

    // Perbarui state lokal agar langsung dipakai cetak struk sesi ini
    Object.assign(state.pengaturan, payload);

    if (!res.sukses) {
      if (res.code === "UNKNOWN_ACTION" || res.code === "MODULE_NOT_INSTALLED") {
        window.POS_AUTH.showToast(
          "Diterapkan sementara di sesi ini. Pasang handler simpanPengaturanToko di backend untuk menyimpan permanen.",
          "info"
        );
        return;
      }
      window.POS_AUTH.showToast(res.pesan || "Gagal menyimpan pengaturan struk.", "error");
      return;
    }

    window.POS_AUTH.showToast("Pengaturan struk cabang berhasil disimpan.", "success");
  }

  // ==========================================================================
  // 10. KELOLA MASTER BARANG (MANAJER, BOS, ADMIN)
  // ==========================================================================

  function isBosOrAdminRole() {
    const sess = window.POS_AUTH.getSession();
    return Boolean(sess && (sess.activeRole === "Admin" || sess.activeRole === "Bos"));
  }

  async function loadMasterBarangManage() {
    const container = document.getElementById("master-barang-list");
    if (!isOperationalBranch()) {
      if (container) {
        container.innerHTML =
          '<p class="empty-state-text">Pilih cabang Korpri atau Pringsewu untuk mengelola Master Barang.</p>';
      }
      return;
    }

    if (container) {
      container.innerHTML =
        '<p class="empty-state-text"><i class="fas fa-spinner fa-spin"></i> Memuat Master Barang...</p>';
    }

    const res = await window.POS_API.getMasterBarangManage();
    if (!res.sukses || !res.data) {
      if (container) {
        container.innerHTML = `<p class="empty-state-text">${escapeHtml(
          res.pesan || "Gagal memuat Master Barang."
        )}</p>`;
      }
      return;
    }

    state.masterBarangList = Array.isArray(res.data.items) ? res.data.items : [];
    state.masterBarangBolehModal = Boolean(res.data.bolehLihatModal) && isBosOrAdminRole();
    state.masterBarangNextId = res.data.suggestedNextId || "";
    state.masterBarangKategoris = Array.isArray(res.data.kategoriList) ? res.data.kategoriList : [];
    state.masterBarangSatuans = Array.isArray(res.data.satuanList) ? res.data.satuanList : ["Pcs"];

    // Tampilkan opsi filter "Modal Rp 0" hanya untuk Bos & Admin
    const optModalNol = document.getElementById("mb-opt-modal-nol");
    if (optModalNol) {
      optModalNol.style.display = state.masterBarangBolehModal ? "" : "none";
    }
    const statusFilterEl = document.getElementById("mb-filter-status");
    if (!state.masterBarangBolehModal && statusFilterEl && statusFilterEl.value === "MODAL_NOL") {
      statusFilterEl.value = "AKTIF";
    }

    // Isi dropdown filter kategori & datalist form
    const katFilter = document.getElementById("mb-filter-kategori");
    if (katFilter) {
      const prevVal = katFilter.value;
      katFilter.innerHTML =
        '<option value="">Semua Kategori</option>' +
        state.masterBarangKategoris
          .map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)}</option>`)
          .join("");
      katFilter.value = prevVal;
    }

    const dlKat = document.getElementById("datalist-kategori-barang");
    if (dlKat) {
      dlKat.innerHTML = state.masterBarangKategoris
        .map((k) => `<option value="${escapeHtml(k)}"></option>`)
        .join("");
    }

    const dlSat = document.getElementById("datalist-satuan-barang");
    if (dlSat) {
      dlSat.innerHTML = state.masterBarangSatuans
        .map((s) => `<option value="${escapeHtml(s)}"></option>`)
        .join("");
    }

    renderMasterBarangList();
  }

  function renderMasterBarangList() {
    const container = document.getElementById("master-barang-list");
    if (!container) return;

    const q = String((document.getElementById("mb-search") || {}).value || "")
      .trim()
      .toLowerCase();
    const filterKat = String((document.getElementById("mb-filter-kategori") || {}).value || "");
    const filterStatus = String((document.getElementById("mb-filter-status") || {}).value || "AKTIF");
    const showModalCol = state.masterBarangBolehModal;

    const filtered = state.masterBarangList.filter((it) => {
      if (filterStatus === "AKTIF" && !it.statusAktif) return false;
      if (filterStatus === "NONAKTIF" && it.statusAktif) return false;
      if (filterStatus === "MODAL_NOL" && (!it.statusAktif || Number(it.hargaModal || 0) > 0)) {
        return false;
      }
      if (filterKat && it.kategori !== filterKat) return false;
      if (q) {
        const hay = `${it.id} ${it.nama} ${it.kategori}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = '<p class="empty-state-text">Tidak ada barang yang cocok dengan filter.</p>';
      return;
    }

    const rowsHtml = filtered
      .map((it) => {
        const statusBadge = it.statusAktif
          ? '<span class="badge lunas">Aktif</span>'
          : '<span class="badge hutang">Nonaktif</span>';

        const modalWarn =
          showModalCol && Number(it.hargaModal || 0) <= 0
            ? ' <span class="badge hutang" style="font-size:10px;">Modal Rp 0</span>'
            : "";

        const modalTd = showModalCol
          ? `<td style="text-align:right; color:#475569;">${formatRupiah(it.hargaModal || 0)}</td>`
          : "";

        const stokColor =
          Number(it.stok) <= 0 ? "#dc2626" : Number(it.stok) <= Number(it.stokMinimum || 10) ? "#d97706" : "#15803d";

        return `
          <tr>
            <td>
              <strong>${escapeHtml(it.nama)}</strong>${modalWarn}
              <div style="font-size:11px; color:#64748b;">${escapeHtml(it.id)} &bull; ${escapeHtml(it.kategori || "Umum")} &bull; ${statusBadge}</div>
            </td>
            ${modalTd}
            <td style="text-align:right; font-weight:700;">${formatRupiah(it.hargaJual)}</td>
            <td style="text-align:right; font-weight:700; color:${stokColor};">
              ${it.stok} ${escapeHtml(it.satuan || "Pcs")}
              <div style="font-size:10px; color:#94a3b8;">Min. ${it.stokMinimum || 10}</div>
            </td>
            <td style="text-align:center; white-space:nowrap;">
              <button type="button" class="btn-aksi" onclick="POS_RETAIL.openMasterBarangModal('${escapeHtml(it.id)}')">
                <i class="fas fa-pen"></i> Edit
              </button>
            </td>
          </tr>
        `;
      })
      .join("");

    container.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Barang</th>
            ${showModalCol ? '<th style="text-align:right;">Harga Modal</th>' : ""}
            <th style="text-align:right;">Harga Jual</th>
            <th style="text-align:right;">Stok</th>
            <th style="text-align:center;">Aksi</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
  }

  function openMasterBarangModal(idBarang) {
    if (!ensureOperationalBranch("mengelola Master Barang")) return;

    const isEdit = Boolean(idBarang);
    const item = isEdit ? state.masterBarangList.find((x) => x.id === idBarang) : null;
    if (isEdit && !item) return;

    const showModal = state.masterBarangBolehModal && isBosOrAdminRole();
    const cabangLainLabel = state.cabang === "korpri" ? "Pringsewu" : "Korpri";

    document.getElementById("mb-mode").value = isEdit ? "edit" : "create";
    document.getElementById("mb-modal-title").innerHTML = isEdit
      ? `<i class="fas fa-pen"></i> Edit Barang (${escapeHtml(item.id)})`
      : '<i class="fas fa-plus"></i> Tambah Barang Baru';

    const idEl = document.getElementById("mb-id");
    idEl.value = isEdit ? item.id : state.masterBarangNextId || "";
    idEl.readOnly = isEdit;
    idEl.style.backgroundColor = isEdit ? "#f1f5f9" : "";

    document.getElementById("mb-nama").value = isEdit ? item.nama : "";
    document.getElementById("mb-kategori").value = isEdit ? item.kategori : "";
    document.getElementById("mb-satuan").value = isEdit ? item.satuan : "Pcs";
    document.getElementById("mb-harga-jual").value = isEdit ? item.hargaJual : 0;
    document.getElementById("mb-stok-min").value = isEdit ? item.stokMinimum : 10;

    // Field Harga Modal: hanya tampil untuk Bos & Admin
    const modalWrap = document.getElementById("mb-field-modal-wrap");
    const modalInput = document.getElementById("mb-harga-modal");
    if (modalWrap && modalInput) {
      modalWrap.style.display = showModal ? "" : "none";
      modalInput.disabled = !showModal;
      modalInput.value = showModal ? (isEdit ? Number(item.hargaModal || 0) : 0) : "";
    }

    // Field Stok Awal vs Info Stok Read-Only
    const stokAwalWrap = document.getElementById("mb-field-stok-awal-wrap");
    const stokEditInfo = document.getElementById("mb-edit-stok-info");
    if (stokAwalWrap) stokAwalWrap.style.display = isEdit ? "none" : "";
    if (!isEdit) document.getElementById("mb-stok-awal").value = 0;
    if (stokEditInfo) {
      stokEditInfo.style.display = isEdit ? "flex" : "none";
      if (isEdit) {
        document.getElementById("mb-edit-stok-val").textContent = `${item.stok} ${item.satuan || "Pcs"}`;
      }
    }

    // Checkbox Sinkron Cabang Satunya (tampil hanya saat Tambah Baru)
    const syncWrap = document.getElementById("mb-field-sync-cabang-wrap");
    const syncCb = document.getElementById("mb-sync-cabang-lain");
    const syncLbl = document.getElementById("mb-sync-cabang-label");
    if (syncWrap) syncWrap.style.display = isEdit ? "none" : "";
    if (syncCb) syncCb.checked = true;
    if (syncLbl) syncLbl.textContent = `Sekalian daftarkan ke cabang ${cabangLainLabel} (Stok Awal 0)`;

    // Tombol Nonaktifkan / Aktifkan Kembali (hanya saat Edit)
    const toggleBtn = document.getElementById("btn-mb-toggle-aktif");
    if (toggleBtn) {
      toggleBtn.style.display = isEdit ? "inline-flex" : "none";
      if (isEdit) {
        toggleBtn.innerHTML = item.statusAktif
          ? '<i class="fas fa-ban"></i> Nonaktifkan'
          : '<i class="fas fa-rotate-left"></i> Aktifkan Kembali';
      }
    }

    const modal = document.getElementById("modal-master-barang");
    if (modal) {
      modal.classList.add("open");
      modal.style.display = "flex";
    }
  }

  function closeMasterBarangModal() {
    const modal = document.getElementById("modal-master-barang");
    if (modal) {
      modal.classList.remove("open");
      modal.style.display = "none";
    }
  }

  function goToMutasiFromMaster() {
    const idBrg = String((document.getElementById("mb-id") || {}).value || "").trim();
    closeMasterBarangModal();
    window.POS_AUTH.navigateTo("page-mutasi-stok");
    setTimeout(() => {
      const sel = document.getElementById("mutasi-barang-select");
      if (sel && idBrg) sel.value = idBrg;
    }, 100);
  }

  async function submitMasterBarangForm(event) {
    event.preventDefault();
    if (state.isSubmittingMasterBarang) return;
    if (!ensureOperationalBranch("menyimpan Master Barang")) return;

    const mode = (document.getElementById("mb-mode") || {}).value || "create";
    const idBarang = String((document.getElementById("mb-id") || {}).value || "").trim().toUpperCase();
    const namaBarang = String((document.getElementById("mb-nama") || {}).value || "").trim();
    const kategori = String((document.getElementById("mb-kategori") || {}).value || "Umum").trim();
    const satuan = String((document.getElementById("mb-satuan") || {}).value || "Pcs").trim();
    const hargaJual = Math.max(0, parseInt((document.getElementById("mb-harga-jual") || {}).value, 10) || 0);
    const stokMinimum = Math.max(0, parseInt((document.getElementById("mb-stok-min") || {}).value, 10) || 0);

    const payload = { idBarang, namaBarang, kategori, satuan, hargaJual, stokMinimum };

    if (state.masterBarangBolehModal && isBosOrAdminRole()) {
      payload.hargaModal = Math.max(
        0,
        parseInt((document.getElementById("mb-harga-modal") || {}).value, 10) || 0
      );
    }

    if (mode === "create") {
      payload.stokAwal = Math.max(0, parseInt((document.getElementById("mb-stok-awal") || {}).value, 10) || 0);
      payload.daftarkanCabangLain = Boolean((document.getElementById("mb-sync-cabang-lain") || {}).checked);
    }

    const btn = document.getElementById("btn-mb-simpan");
    state.isSubmittingMasterBarang = true;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Menyimpan...';
    }

    const res =
      mode === "create"
        ? await window.POS_API.tambahMasterBarang(payload)
        : await window.POS_API.updateMasterBarang(payload);

    state.isSubmittingMasterBarang = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-floppy-disk"></i> Simpan Barang';
    }

    if (!res.sukses) {
      window.POS_AUTH.showToast(res.pesan || "Gagal menyimpan Master Barang.", "error");
      return;
    }

    closeMasterBarangModal();
    window.POS_AUTH.showToast(res.pesan || "Master Barang berhasil disimpan!", "success");

    await Promise.all([loadMasterBarangManage(), loadBootstrap()]);
  }

  async function toggleStatusMasterBarang() {
    const idBarang = String((document.getElementById("mb-id") || {}).value || "").trim();
    const item = state.masterBarangList.find((x) => x.id === idBarang);
    if (!item) return;

    const nextAktif = !item.statusAktif;
    const aksiLabel = nextAktif ? "mengaktifkan kembali" : "menonaktifkan";
    if (!window.confirm(`Yakin ingin ${aksiLabel} barang "${item.nama}" (${item.id})?`)) return;

    const res = await window.POS_API.updateMasterBarang({
      idBarang: item.id,
      statusAktif: nextAktif,
      reason: nextAktif ? "Aktifkan kembali barang" : "Nonaktifkan barang dari katalog kasir"
    });

    if (!res.sukses) {
      window.POS_AUTH.showToast(res.pesan || "Gagal mengubah status barang.", "error");
      return;
    }

    closeMasterBarangModal();
    window.POS_AUTH.showToast(res.pesan || "Status barang diperbarui.", "success");
    await Promise.all([loadMasterBarangManage(), loadBootstrap()]);
  }

  // ==========================================================================
  // EKSPOR API PUBLIK POS_RETAIL (TERMASUK ALIAS LIFECYCLE)
  // ==========================================================================
  return {
    // Lifecycle
    onContextReady,
    onPageActivated,
    onPageEnter: onPageActivated,
    loadBootstrap,
    refreshCurrentBranch,
    refreshCurrentPage: refreshCurrentBranch,
    getReceiptStoreConfig,

    // Home
    toggleAlertStok,

    // Kasir & Checkout
    selectKategori,
    renderKasirProduk,
    changeCartQty,
    setCartQty,
    clearCart,
    applyInboxDraft,
    openCheckoutModal,
    closeCheckoutModal,
    onNgampasToggle,
    onPelangganInputChange,
    editCartItemPrice,
    onCheckoutMetodeChange,
    setUangPas,
    recalculateCheckout,
    submitTransaksi,
    getQrisMdrConfig,
    calcQrisMdrAuto,
    onCheckoutMdrManualInput,

    // Harga Khusus
    renderHargaKhusus,

    // Arus Kas & Tutup Kas
    populateCoaOptions,
    loadKolomUangArusKas,
    renderKolomUangArusKas,
    submitArusKas,
    setPindahKasArah,
    submitPindahKasInternal,
    submitTutupKas,

    // Mutasi Stok & Rakit / Konversi
    onMutasiJenisChange,
    updateMutasiPreview,
    addMutasiItem,
    removeMutasiItem,
    submitMutasiStok,
    updateKonversiSelectInfo,
    addKonversiItem,
    removeKonversiItem,
    renderKonversiLists,
    submitKonversiStok,

    // Riwayat & Soft-Delete Void
    switchRiwayatTab,
    loadRiwayatOperasional,
    renderRiwayatTables,
    reprintFromRiwayat,
    startEditTransaksi,
    cancelEditTransaksi,
    openVoidModal,
    closeVoidModal,
    confirmVoid,
    setRiwayatPeriod,
    tutupKasFromRiwayat,
    generateLaporanKasirPdf,

    // Pengaturan Struk
    submitPengaturanStruk,

    // Kelola Master Barang
    loadMasterBarangManage,
    renderMasterBarangList,
    openMasterBarangModal,
    closeMasterBarangModal,
    goToMutasiFromMaster,
    submitMasterBarangForm,
    toggleStatusMasterBarang
  };
})();