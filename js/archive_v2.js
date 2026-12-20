/**
 * ============================================================================
 * POS AL-KAUTSAR BUMINDO v3.4 — JEMBATAN ARSIP POS V2.0 (READ-ONLY)
 * File: js/archive_v2.js
 * ============================================================================
 */

window.POS_ARCHIVE_V2 = (function () {
  "use strict";

  const PAGE_SIZE_FIXED = 30;
  const DEFAULT_SALDO_KAS_NOTICE =
    "Saldo kas aktif mengacu pada pembukuan POS v3.0 mulai 1 Desember 2026.";

  const MONTH_NAMES_ID = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember"
  ];

  const state = {
    initialized: false,
    activeTab: "bulanan", // "bulanan" | "kas" | "transaksi"
    lastSessionKey: "",

    // Tab 1: Laporan Bulanan (Bos & Admin)
    bulananCabang: "all",
    bulananBulan: "",
    availableMonths: [],
    bulananLoading: false,
    bulananLoadedOnce: false,

    // Tab 2: Cari Rekap Kas (Bos & Admin)
    kasCabang: "all",
    kasBulan: "",
    kasKeyword: "",
    kasIncludeSetoran: false,
    kasPage: 1,
    kasLoading: false,

    // Tab 3: Riwayat Transaksi & Cek Harga (Manajer, Bos, Admin)
    trxCabang: "korpri",
    trxBulan: "",
    trxMode: "nota", // "nota" | "barang"
    trxKeyword: "",
    trxPage: 1,
    trxLoading: false,

    // Modal Detail Nota
    detailLoading: false,
    currentDetailNota: null,

    // Target Jembatan 1-Klik dari Laporan Bos
    pendingBridgeTarget: null
  };

  function getSession() {
    if (window.POS_AUTH && typeof window.POS_AUTH.getSession === "function") {
      return window.POS_AUTH.getSession();
    }
    try {
      const key =
        (window.POS_CONFIG && window.POS_CONFIG.SESSION_STORAGE_KEY) ||
        "pos_alkautsar_v3_session";
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function showToast(msg, type = "info") {
    if (window.POS_AUTH && typeof window.POS_AUTH.showToast === "function") {
      window.POS_AUTH.showToast(msg, type);
      return;
    }
    if (typeof window.showToast === "function") {
      window.showToast(msg, type);
    }
  }

  function navigateToPage(pageId) {
    if (window.POS_AUTH && typeof window.POS_AUTH.navigateTo === "function") {
      window.POS_AUTH.navigateTo(pageId);
      return;
    }
    document.querySelectorAll(".page-section").forEach((sec) => sec.classList.remove("active"));
    const target = document.getElementById(pageId);
    if (target) target.classList.add("active");
  }

  function escapeHtml(str) {
    return String(str === null || str === undefined ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatRp(num) {
    const n = Math.round(Number(num) || 0);
    const absStr = Math.abs(n).toLocaleString("id-ID");
    return (n < 0 ? "-Rp " : "Rp ") + absStr;
  }

  function formatQty(num) {
    const n = Math.round((Number(num) || 0) * 100) / 100;
    return n.toLocaleString("id-ID", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    });
  }

  function formatBulanLabel(ym) {
    const raw = String(ym || "").trim();
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(raw);
    if (!m) return raw || "-";
    const year = m[1];
    const monthIdx = parseInt(m[2], 10) - 1;
    return `${MONTH_NAMES_ID[monthIdx] || m[2]} ${year}`;
  }

  function cabangLabel(cb) {
    const c = String(cb || "").toLowerCase().trim();
    if (c === "korpri") return "Cabang Korpri";
    if (c === "pringsewu") return "Cabang Pringsewu";
    return "Gabungan (Korpri + Pringsewu)";
  }

  function cabangShortLabel(cb) {
    const c = String(cb || "").toLowerCase().trim();
    if (c === "korpri") return "KORPRI";
    if (c === "pringsewu") return "PRINGSEWU";
    return "GABUNGAN";
  }

  function isValidYm(str) {
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(str || "").trim());
  }

  function normalizeAllowedBranches(session) {
    if (!session) {
      return { operational: ["korpri"], withAll: ["korpri"] };
    }

    let rawList = [];
    if (Array.isArray(session.allowedCabang)) {
      rawList = session.allowedCabang;
    } else if (typeof session.allowedCabang === "string") {
      rawList = session.allowedCabang.split(",");
    }

    const norm = rawList
      .map((c) => String(c || "").toLowerCase().trim())
      .filter(Boolean);

    const hasAll = norm.includes("all");
    const operational = [];

    if (hasAll || norm.includes("korpri")) operational.push("korpri");
    if (hasAll || norm.includes("pringsewu")) operational.push("pringsewu");

    if (operational.length === 0) {
      const active = String(session.activeCabang || "").toLowerCase().trim();
      if (active === "pringsewu") {
        operational.push("pringsewu");
      } else {
        operational.push("korpri");
      }
    }

    const role = String(session.activeRole || "");
    const canSeeAll =
      (role === "Bos" || role === "Admin") &&
      (hasAll || (operational.includes("korpri") && operational.includes("pringsewu")));

    const withAll = operational.slice();
    if (canSeeAll) withAll.push("all");

    return { operational, withAll };
  }

  function getRoleFlags(session) {
    const role = session && session.activeRole ? String(session.activeRole) : "";
    const isBosOrAdmin = role === "Bos" || role === "Admin";
    const isManajer = role === "Manajer";
    const canAccessPage = isBosOrAdmin || isManajer;
    const canSeeProfit = isBosOrAdmin;
    return {
      role,
      isBosOrAdmin,
      isManajer,
      canAccessPage,
      canSeeProfit
    };
  }

  // ==========================================================================
  // SINKRONISASI RBAC & FILTER UI
  // ==========================================================================

  function applyRbacAndSyncUI() {
    const session = getSession();
    const flags = getRoleFlags(session);
    const deniedEl = document.getElementById("av2-access-denied");
    const mainWrap = document.getElementById("av2-main-content");
    const statusBar = document.getElementById("av2-status-bar");

    if (!session || !session.token || !flags.canAccessPage) {
      if (mainWrap) mainWrap.style.display = "none";
      if (deniedEl) {
        deniedEl.style.display = "block";
        deniedEl.innerHTML = !session || !session.token
          ? `<strong>Sesi Tidak Ditemukan:</strong> Silakan login terlebih dahulu untuk membuka Arsip POS v2.0.`
          : `<strong>Akses Ditolak:</strong> Halaman Arsip POS v2.0 hanya dapat diakses oleh peran <b>Manajer</b>, <b>Bos</b>, atau <b>Admin</b> (Peran aktif Anda: <b>${escapeHtml(flags.role || "-")}</b>).`;
      }
      if (statusBar) {
        statusBar.textContent = "Akses dibatasi sesuai hak peran pengguna.";
      }
      closeDetailModal();
      return false;
    }

    if (deniedEl) deniedEl.style.display = "none";
    if (mainWrap) mainWrap.style.display = "block";

    const branches = normalizeAllowedBranches(session);

    // Visibilitas Tab: Manajer HANYA boleh melihat Tab 3 (Riwayat Transaksi & Cek Harga)
    const btnBulanan = document.getElementById("av2-tab-btn-bulanan");
    const btnKas = document.getElementById("av2-tab-btn-kas");
    const btnTrx = document.getElementById("av2-tab-btn-transaksi");

    if (btnBulanan) btnBulanan.style.display = flags.isBosOrAdmin ? "inline-flex" : "none";
    if (btnKas) btnKas.style.display = flags.isBosOrAdmin ? "inline-flex" : "none";
    if (btnTrx) btnTrx.style.display = "inline-flex";

    if (flags.isManajer) {
      state.activeTab = "transaksi";
    } else if (!["bulanan", "kas", "transaksi"].includes(state.activeTab)) {
      state.activeTab = "bulanan";
    }

    // Validasi pilihan cabang terhadap allowedCabang
    if (!branches.withAll.includes(state.bulananCabang)) {
      state.bulananCabang = branches.withAll.includes("all")
        ? "all"
        : branches.withAll[0] || "korpri";
    }
    if (!branches.withAll.includes(state.kasCabang)) {
      state.kasCabang = branches.withAll.includes("all")
        ? "all"
        : branches.withAll[0] || "korpri";
    }
    if (!branches.operational.includes(state.trxCabang)) {
      const activeCb = String(session.activeCabang || "").toLowerCase().trim();
      state.trxCabang = branches.operational.includes(activeCb)
        ? activeCb
        : branches.operational[0] || "korpri";
    }

    // Tampilkan/sembunyikan tombol cabang sesuai hak akses
    document.querySelectorAll(".av2-bulanan-cabang-btn").forEach((btn) => {
      const cb = btn.getAttribute("data-cabang") || "";
      const allowed = branches.withAll.includes(cb);
      btn.style.display = allowed ? "inline-flex" : "none";
      btn.classList.toggle("active", cb === state.bulananCabang);
    });

    document.querySelectorAll(".av2-kas-cabang-btn").forEach((btn) => {
      const cb = btn.getAttribute("data-cabang") || "";
      const allowed = branches.withAll.includes(cb);
      btn.style.display = allowed ? "inline-flex" : "none";
      btn.classList.toggle("active", cb === state.kasCabang);
    });

    document.querySelectorAll(".av2-trx-cabang-btn").forEach((btn) => {
      const cb = btn.getAttribute("data-cabang") || "";
      const allowed = branches.operational.includes(cb);
      btn.style.display = allowed ? "inline-flex" : "none";
      btn.classList.toggle("active", cb === state.trxCabang);
    });

    // Mode cari transaksi
    document.querySelectorAll(".av2-trx-mode-btn").forEach((btn) => {
      const mode = btn.getAttribute("data-mode") || "nota";
      btn.classList.toggle("active", mode === state.trxMode);
    });

    const trxKwInput = document.getElementById("av2-trx-keyword");
    if (trxKwInput) {
      trxKwInput.placeholder =
        state.trxMode === "barang"
          ? "Ketik nama barang untuk cek riwayat harga (misal: Housing 10, Membran RO)..."
          : "Ketik ID nota, nama pelanggan, atau nama kasir...";
    }

    // Sinkronisasi tab & panel aktif
    document.querySelectorAll(".av2-tab-btn").forEach((btn) => {
      const tab = btn.getAttribute("data-av2-tab");
      btn.classList.toggle("active", tab === state.activeTab);
    });

    const panelBulanan = document.getElementById("av2-panel-bulanan");
    const panelKas = document.getElementById("av2-panel-kas");
    const panelTrx = document.getElementById("av2-panel-transaksi");

    if (panelBulanan) {
      panelBulanan.style.display =
        flags.isBosOrAdmin && state.activeTab === "bulanan" ? "block" : "none";
    }
    if (panelKas) {
      panelKas.style.display =
        flags.isBosOrAdmin && state.activeTab === "kas" ? "block" : "none";
    }
    if (panelTrx) {
      panelTrx.style.display = state.activeTab === "transaksi" ? "block" : "none";
    }

    if (statusBar && !state.bulananLoading && !state.kasLoading && !state.trxLoading) {
      statusBar.textContent = flags.isManajer
        ? `Arsip POS v2.0 (Baca-Saja) • ${cabangLabel(state.trxCabang)} • Riwayat Transaksi & Cek Harga`
        : "Arsip historis POS v2.0 (pra-Desember 2026) — Mode Baca-Saja Aman";
    }

    return true;
  }

  // ==========================================================================
  // TAB 1: LAPORAN BULANAN (LAPIS 1 — BOS & ADMIN)
  // ==========================================================================

  function renderBulananMonthSelector() {
    const pillsWrap = document.getElementById("av2-bulanan-month-pills");
    const selectWrap = document.getElementById("av2-bulanan-select-wrap");
    const selectEl = document.getElementById("av2-bulanan-month-select");

    if (!pillsWrap) return;

    const months = Array.isArray(state.availableMonths) ? state.availableMonths : [];
    if (months.length === 0) {
      pillsWrap.innerHTML = `<div class="bos-empty-note">Belum ada daftar bulan tersedia pada rekap arsip v2.0.</div>`;
      if (selectWrap) selectWrap.style.display = "none";
      return;
    }

    const quickMonths = months.slice(0, 8);
    pillsWrap.innerHTML = quickMonths
      .map((ym) => {
        const isActive = ym === state.bulananBulan ? "active" : "";
        return `
          <button type="button" class="av2-month-pill-btn ${isActive}" data-bulan="${escapeHtml(ym)}">
            <i class="fas fa-calendar-day"></i> ${escapeHtml(formatBulanLabel(ym))}
          </button>
        `;
      })
      .join("");

    if (selectWrap && selectEl) {
      selectWrap.style.display = months.length > 6 ? "flex" : "none";
      selectEl.innerHTML = months
        .map(
          (ym) =>
            `<option value="${escapeHtml(ym)}" ${ym === state.bulananBulan ? "selected" : ""}>${escapeHtml(formatBulanLabel(ym))} (${escapeHtml(ym)})</option>`
        )
        .join("");
    }
  }

  async function loadLaporanBulanan() {
    const session = getSession();
    const flags = getRoleFlags(session);
    if (!flags.isBosOrAdmin) return;

    const container = document.getElementById("av2-bulanan-result");
    const statusBar = document.getElementById("av2-status-bar");

    if (state.bulananLoading) return;
    state.bulananLoading = true;

    if (statusBar) statusBar.textContent = "Memuat Laporan Bulanan Arsip v2.0...";
    if (container) {
      container.innerHTML = `
        <div class="bos-loading-box">
          <i class="fas fa-spinner fa-spin"></i>
          <div>Mengambil rekap bulanan Arsip v2.0 (${escapeHtml(cabangLabel(state.bulananCabang))})...</div>
        </div>
      `;
    }

    try {
      const res = await window.POS_API.getArsipV2LaporanBulanan({
        cabang: state.bulananCabang,
        bulan: state.bulananBulan || ""
      });

      if (!res || !res.sukses || !res.data) {
        const errMsg = (res && res.pesan) || "Gagal memuat Laporan Bulanan Arsip v2.0.";
        if (statusBar) statusBar.textContent = errMsg;
        if (container) {
          container.innerHTML = `
            <div class="bos-alert-box bos-alert-danger">
              <strong>Gagal Memuat Arsip:</strong> ${escapeHtml(errMsg)}
            </div>
          `;
        }
        showToast(errMsg, "error");
        return;
      }

      const data = res.data;
      state.availableMonths = Array.isArray(data.availableMonths) ? data.availableMonths : [];
      if (data.selectedBulan) {
        state.bulananBulan = String(data.selectedBulan);
      } else if (!state.bulananBulan && state.availableMonths.length > 0) {
        state.bulananBulan = state.availableMonths[0];
      }
      state.bulananLoadedOnce = true;

      renderBulananMonthSelector();
      renderLaporanBulananCards(data, res.pesan);

      if (statusBar) {
        const blnTxt = state.bulananBulan ? formatBulanLabel(state.bulananBulan) : "Belum Ada Data";
        const updTxt = data.updatedAtWIB ? ` • Rekap disusun ${data.updatedAtWIB} WIB` : "";
        statusBar.textContent = `Arsip v2.0: ${cabangLabel(data.cabang || state.bulananCabang)} • ${blnTxt}${updTxt}`;
      }
    } catch (err) {
      const msg = "Gangguan koneksi saat memuat laporan arsip: " + (err.message || err);
      if (statusBar) statusBar.textContent = msg;
      if (container) {
        container.innerHTML = `<div class="bos-alert-box bos-alert-danger">${escapeHtml(msg)}</div>`;
      }
      showToast(msg, "error");
    } finally {
      state.bulananLoading = false;
    }
  }

  function renderLaporanBulananCards(data, serverMessage) {
    const container = document.getElementById("av2-bulanan-result");
    if (!container) return;

    const flags = getRoleFlags(getSession());
    if (!flags.isBosOrAdmin) {
      container.innerHTML = "";
      return;
    }

    const sum = data.summary || {};
    const noticeText =
      (data && data.saldoKasNotice && String(data.saldoKasNotice).trim()) ||
      DEFAULT_SALDO_KAS_NOTICE;

    const hasRequestedOutsideAvailable =
      state.bulananBulan &&
      Array.isArray(data.availableMonths) &&
      data.availableMonths.length > 0 &&
      !data.availableMonths.includes(state.bulananBulan);

    let emptyOrOutNoticeHtml = "";
    if (!data.availableMonths || data.availableMonths.length === 0) {
      emptyOrOutNoticeHtml = `
        <div class="bos-alert-box bos-alert-warning">
          <i class="fas fa-circle-info"></i>
          <strong>Data Rekap Belum Tersedia:</strong> ${escapeHtml(serverMessage || "Tab ARSIP_REKAP_V2 belum memiliki data untuk cabang ini.")}
        </div>
      `;
    } else if (hasRequestedOutsideAvailable) {
      emptyOrOutNoticeHtml = `
        <div class="bos-alert-box bos-alert-warning">
          <i class="fas fa-calendar-xmark"></i>
          Tidak ditemukan catatan arsip pada bulan <b>${escapeHtml(formatBulanLabel(state.bulananBulan))}</b> untuk <b>${escapeHtml(cabangLabel(data.cabang))}</b>. Silakan pilih bulan lain yang tersedia di atas.
        </div>
      `;
    }

    // Kotak Info Wajib Pengganti Saldo Kas Kumulatif
    const saldoNoticeHtml = `
      <div class="bos-alert-box av2-saldo-notice-box">
        <i class="fas fa-circle-info"></i>
        <div>
          <strong>Informasi Posisi Saldo Kas:</strong><br>
          ${escapeHtml(noticeText)}
        </div>
      </div>
    `;

    // Perbandingan Cabang jika mode "all"
    let compareHtml = "";
    if (data.cabang === "all" && data.perCabang) {
      const k = data.perCabang.korpri || {};
      const p = data.perCabang.pringsewu || {};
      const kPerkiraanLabaBersih =
        (Number(k.totalLabaKotor) || 0) - (Number(k.totalPengeluaranOps) || 0);
      const pPerkiraanLabaBersih =
        (Number(p.totalLabaKotor) || 0) - (Number(p.totalPengeluaranOps) || 0);
      compareHtml = `
        <div class="bos-compare-grid">
          <div class="bos-compare-item bos-compare-korpri">
            <div class="bos-compare-title"><i class="fas fa-store"></i> Cabang Korpri</div>
            <div class="bos-compare-row"><span>Omzet:</span> <b>${formatRp(k.totalOmzet)}</b></div>
            <div class="bos-compare-row"><span>Laba Kotor:</span> <b>${formatRp(k.totalLabaKotor)}</b></div>
            <div class="bos-compare-row"><span>Kas Masuk Ops:</span> <b>${formatRp(k.totalKasMasukOps)}</b></div>
            <div class="bos-compare-row"><span>Pengeluaran Ops:</span> <b>${formatRp(k.totalPengeluaranOps)}</b></div>
            <div class="bos-compare-row"><span>Perkiraan Laba Bersih:</span> <b>${formatRp(kPerkiraanLabaBersih)}</b></div>
            <div class="bos-compare-row"><span>Transaksi:</span> <b>${Number(k.jumlahTransaksi || 0).toLocaleString("id-ID")} nota</b></div>
          </div>
          <div class="bos-compare-item bos-compare-pringsewu">
            <div class="bos-compare-title"><i class="fas fa-store"></i> Cabang Pringsewu</div>
            <div class="bos-compare-row"><span>Omzet:</span> <b>${formatRp(p.totalOmzet)}</b></div>
            <div class="bos-compare-row"><span>Laba Kotor:</span> <b>${formatRp(p.totalLabaKotor)}</b></div>
            <div class="bos-compare-row"><span>Kas Masuk Ops:</span> <b>${formatRp(p.totalKasMasukOps)}</b></div>
            <div class="bos-compare-row"><span>Pengeluaran Ops:</span> <b>${formatRp(p.totalPengeluaranOps)}</b></div>
            <div class="bos-compare-row"><span>Perkiraan Laba Bersih:</span> <b>${formatRp(pPerkiraanLabaBersih)}</b></div>
            <div class="bos-compare-row"><span>Transaksi:</span> <b>${Number(p.jumlahTransaksi || 0).toLocaleString("id-ID")} nota</b></div>
          </div>
        </div>
      `;
    }

    const jmlRekapLama = Number(sum.jumlahRekapLama) || 0;
    const rekapLamaAlertHtml =
      jmlRekapLama > 0
        ? `
          <div class="bos-alert-box bos-alert-warning">
            <i class="fas fa-triangle-exclamation"></i>
            <strong>Catatan Migrasi Lama:</strong> Terdapat <b>${jmlRekapLama.toLocaleString("id-ID")}</b> baris rekap migrasi lama pada periode ini (tanpa rincian item barang dan HPP tercatat Rp 0).
          </div>
        `
        : "";

    const labaVal = Number(sum.totalLabaKotor) || 0;
    const pengeluaranOpsVal = Number(sum.totalPengeluaranOps) || 0;
    const perkiraanLabaBersih = labaVal - pengeluaranOpsVal;

    const labaCardClass = labaVal >= 0 ? "bos-kpi-green" : "bos-kpi-red";
    const labaBersihCardClass = perkiraanLabaBersih >= 0 ? "bos-kpi-green" : "bos-kpi-red";
    const labaBersihRekapLamaNoteHtml =
      jmlRekapLama > 0
        ? `
          <div class="bos-kpi-note" style="margin-top:6px;color:#b45309;font-weight:600;">
            <i class="fas fa-triangle-exclamation"></i> Catatan: Bulan ini memuat ${jmlRekapLama.toLocaleString("id-ID")} baris rekap migrasi lama (HPP Rp 0), sehingga perkiraan laba bersih lebih tinggi dari laba riil.
          </div>
        `
        : "";

    container.innerHTML = `
      ${emptyOrOutNoticeHtml}
      ${saldoNoticeHtml}
      ${rekapLamaAlertHtml}
      ${compareHtml}

      <div class="bos-kpi-card bos-kpi-blue">
        <div class="bos-kpi-header">
          <span class="bos-kpi-num">1</span>
          <span class="bos-kpi-title">Total Penjualan (Omzet)</span>
        </div>
        <div class="bos-kpi-value">${formatRp(sum.totalOmzet)}</div>
        <div class="bos-kpi-breakdown">
          <div class="bos-breakdown-row">
            <span>Periode Arsip</span>
            <strong>${escapeHtml(state.bulananBulan ? formatBulanLabel(state.bulananBulan) : "-")}</strong>
          </div>
          <div class="bos-breakdown-row">
            <span>Jumlah Transaksi</span>
            <strong>${Number(sum.jumlahTransaksi || 0).toLocaleString("id-ID")} nota</strong>
          </div>
        </div>
      </div>

      <div class="bos-kpi-card ${labaCardClass}">
        <div class="bos-kpi-header">
          <span class="bos-kpi-num">2</span>
          <span class="bos-kpi-title">Total Laba Kotor</span>
        </div>
        <div class="bos-kpi-value">${formatRp(sum.totalLabaKotor)}</div>
        <div class="bos-kpi-note">
          <i class="fas fa-circle-check"></i> Dihitung dari selisih harga jual dan modal barang pada nota v2.0.
        </div>
      </div>

      <div class="bos-kpi-card bos-kpi-teal">
        <div class="bos-kpi-header">
          <span class="bos-kpi-num">3</span>
          <span class="bos-kpi-title">Kas Masuk Operasional</span>
        </div>
        <div class="bos-kpi-value">${formatRp(sum.totalKasMasukOps)}</div>
        <div class="bos-kpi-note">
          Pemasukan operasional pada buku Arus Kas v2.0 (tidak termasuk pindah kas/setoran internal).
        </div>
      </div>

      <div class="bos-kpi-card bos-kpi-red">
        <div class="bos-kpi-header">
          <span class="bos-kpi-num">4</span>
          <span class="bos-kpi-title">Pengeluaran Operasional</span>
        </div>
        <div class="bos-kpi-value">${formatRp(sum.totalPengeluaranOps)}</div>
        <div class="bos-kpi-note">
          <i class="fas fa-shield-halved"></i> Murni biaya operasional (terpisah dari setoran internal / prive).
        </div>
      </div>

      <div class="bos-kpi-card ${labaBersihCardClass}">
        <div class="bos-kpi-header">
          <span class="bos-kpi-num">5</span>
          <span class="bos-kpi-title">Perkiraan Laba Bersih</span>
        </div>
        <div class="bos-kpi-value">${formatRp(perkiraanLabaBersih)}</div>
        <div class="bos-kpi-breakdown">
          <div class="bos-breakdown-row">
            <span>Laba Kotor</span>
            <strong>${formatRp(labaVal)}</strong>
          </div>
          <div class="bos-breakdown-row">
            <span>Pengeluaran Operasional</span>
            <strong>${formatRp(-pengeluaranOpsVal)}</strong>
          </div>
        </div>
        <div class="bos-kpi-note">
          <i class="fas fa-calculator"></i> Rumus: Laba Kotor − Pengeluaran Operasional (tidak termasuk setoran internal).
        </div>
        ${labaBersihRekapLamaNoteHtml}
      </div>

      <div class="bos-kpi-card bos-kpi-slate">
        <div class="bos-kpi-header">
          <span class="bos-kpi-num">6</span>
          <span class="bos-kpi-title">Jumlah Transaksi &amp; Info Setoran Internal</span>
        </div>
        <div class="bos-kpi-value">${Number(sum.jumlahTransaksi || 0).toLocaleString("id-ID")} Transaksi</div>
        <div class="bos-kpi-breakdown">
          <div class="bos-breakdown-row">
            <span>Setoran Internal / Prive (Terpisah)</span>
            <strong>${formatRp(sum.totalSetoranInternal)}</strong>
          </div>
          ${
            jmlRekapLama > 0
              ? `<div class="bos-breakdown-row bos-row-muted">
                  <span>Termasuk Rekap Migrasi Lama</span>
                  <strong>${jmlRekapLama.toLocaleString("id-ID")} baris</strong>
                </div>`
              : ""
          }
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // TAB 2: CARI REKAP KAS (LAPIS 2 — BOS & ADMIN)
  // ==========================================================================

  async function jalankanCariRekapKas(targetPage = 1) {
    const session = getSession();
    const flags = getRoleFlags(session);
    if (!flags.isBosOrAdmin) return;

    const bulanEl = document.getElementById("av2-kas-bulan");
    const kwEl = document.getElementById("av2-kas-keyword");
    const incEl = document.getElementById("av2-kas-include-setoran");
    const resultEl = document.getElementById("av2-kas-result");

    const bulan = bulanEl ? String(bulanEl.value || "").trim() : state.kasBulan;
    const keyword = kwEl ? String(kwEl.value || "").trim() : state.kasKeyword;
    const includeSetoran = Boolean(incEl && incEl.checked);

    state.kasBulan = bulan;
    state.kasKeyword = keyword;
    state.kasIncludeSetoran = includeSetoran;

    // Validasi client-side wajib: minimal Bulan atau Kata Kunci harus diisi
    if (!bulan && !keyword) {
      const warnMsg = "Silakan pilih Bulan atau ketik Kata Kunci terlebih dahulu sebelum mencari Rekap Kas.";
      showToast(warnMsg, "warning");
      if (resultEl) {
        resultEl.innerHTML = `
          <div class="bos-alert-box bos-alert-warning">
            <i class="fas fa-hand-point-up"></i> ${escapeHtml(warnMsg)}
          </div>
        `;
      }
      return;
    }

    if (state.kasLoading) return;
    state.kasLoading = true;
    state.kasPage = Math.max(1, parseInt(targetPage, 10) || 1);

    if (resultEl) {
      resultEl.innerHTML = `
        <div class="bos-loading-box">
          <i class="fas fa-spinner fa-spin"></i>
          <div>Mencari catatan Arus Kas v2.0 (Halaman ${state.kasPage})...</div>
        </div>
      `;
    }

    try {
      const res = await window.POS_API.cariArsipV2RekapKas({
        cabang: state.kasCabang,
        bulan: state.kasBulan,
        keyword: state.kasKeyword,
        includeSetoran: state.kasIncludeSetoran,
        page: state.kasPage,
        pageSize: PAGE_SIZE_FIXED
      });

      if (!res || !res.sukses || !res.data) {
        const errMsg = (res && res.pesan) || "Gagal mencari rekap kas arsip v2.0.";
        if (resultEl) {
          resultEl.innerHTML = `<div class="bos-alert-box bos-alert-danger">${escapeHtml(errMsg)}</div>`;
        }
        showToast(errMsg, "error");
        return;
      }

      renderHasilRekapKas(res.data);
    } catch (err) {
      const msg = "Gangguan koneksi saat mencari rekap kas: " + (err.message || err);
      if (resultEl) {
        resultEl.innerHTML = `<div class="bos-alert-box bos-alert-danger">${escapeHtml(msg)}</div>`;
      }
      showToast(msg, "error");
    } finally {
      state.kasLoading = false;
    }
  }

  function renderHasilRekapKas(data) {
    const resultEl = document.getElementById("av2-kas-result");
    if (!resultEl) return;

    const sum = data.summary || {};
    const pg = data.pagination || { page: 1, pageSize: PAGE_SIZE_FIXED, totalItems: 0, totalPages: 0 };
    const items = Array.isArray(data.items) ? data.items : [];

    const summaryHtml = `
      <div class="av2-summary-grid">
        <div class="av2-summary-box">
          <span class="av2-summary-label">Jumlah Catatan</span>
          <strong class="av2-summary-val">${Number(sum.totalBaris || 0).toLocaleString("id-ID")} baris</strong>
        </div>
        <div class="av2-summary-box av2-summary-green">
          <span class="av2-summary-label">Total Kas Masuk</span>
          <strong class="av2-summary-val">${formatRp(sum.totalKasMasuk)}</strong>
        </div>
        <div class="av2-summary-box av2-summary-red">
          <span class="av2-summary-label">Total Kas Keluar</span>
          <strong class="av2-summary-val">${formatRp(sum.totalKasKeluar)}</strong>
        </div>
      </div>
    `;

    if (items.length === 0) {
      resultEl.innerHTML = `
        ${summaryHtml}
        <div class="bos-empty-note">Tidak ditemukan catatan Arus Kas v2.0 yang cocok dengan filter pencarian ini.</div>
      `;
      return;
    }

    const listHtml = items
      .map((it) => {
        const masuk = Number(it.kasMasuk || 0);
        const keluar = Number(it.kasKeluar || 0);
        const cbPill = `<span class="bos-mini-badge">${escapeHtml(cabangShortLabel(it.cabang))}</span>`;
        const internalPill = it.isSetoranInternal
          ? `<span class="av2-badge-internal">Setoran Internal</span>`
          : "";
        const katJenis = [it.kategori, it.jenis].filter(Boolean).join(" • ");

        let nominalHtml = "";
        if (masuk > 0 && keluar > 0) {
          nominalHtml = `
            <div class="bos-text-success">+${formatRp(masuk)}</div>
            <div class="bos-text-danger">-${formatRp(keluar)}</div>
          `;
        } else if (masuk > 0) {
          nominalHtml = `<div class="bos-text-success">+${formatRp(masuk)}</div>`;
        } else if (keluar > 0) {
          nominalHtml = `<div class="bos-text-danger">-${formatRp(keluar)}</div>`;
        } else {
          nominalHtml = `<div>Rp 0</div>`;
        }

        return `
          <div class="av2-record-card">
            <div class="av2-record-top">
              <div class="av2-record-badges">
                <strong>${escapeHtml(it.tanggal || "-")}</strong>
                ${cbPill}
                ${internalPill}
              </div>
              <div class="av2-record-amount">${nominalHtml}</div>
            </div>
            <div class="av2-record-title">${escapeHtml(it.keterangan || "(Tanpa Keterangan)")}</div>
            <div class="av2-record-meta">
              ${katJenis ? `<span><i class="fas fa-tag"></i> ${escapeHtml(katJenis)}</span>` : ""}
              ${it.idKas ? `<span>ID: ${escapeHtml(it.idKas)}</span>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    const paginationHtml = buildPaginationHtml("kas", pg);

    resultEl.innerHTML = `
      ${summaryHtml}
      <div class="av2-record-list">${listHtml}</div>
      ${paginationHtml}
    `;
  }

  // ==========================================================================
  // TAB 3: RIWAYAT TRANSAKSI & CEK HARGA (LAPIS 2 — MANAJER, BOS, ADMIN)
  // ==========================================================================

  async function jalankanCariTransaksi(targetPage = 1) {
    const session = getSession();
    const flags = getRoleFlags(session);
    if (!flags.canAccessPage) return;

    const bulanEl = document.getElementById("av2-trx-bulan");
    const kwEl = document.getElementById("av2-trx-keyword");
    const resultEl = document.getElementById("av2-trx-result");

    const bulan = bulanEl ? String(bulanEl.value || "").trim() : state.trxBulan;
    const keyword = kwEl ? String(kwEl.value || "").trim() : state.trxKeyword;

    state.trxBulan = bulan;
    state.trxKeyword = keyword;

    // Validasi client-side wajib: minimal Bulan atau Kata Kunci harus diisi
    if (!bulan && !keyword) {
      const warnMsg = "Silakan pilih Bulan atau ketik Kata Kunci terlebih dahulu untuk mencari transaksi / cek harga.";
      showToast(warnMsg, "warning");
      if (resultEl) {
        resultEl.innerHTML = `
          <div class="bos-alert-box bos-alert-warning">
            <i class="fas fa-hand-point-up"></i> ${escapeHtml(warnMsg)}
          </div>
        `;
      }
      return;
    }

    if (state.trxLoading) return;
    state.trxLoading = true;
    state.trxPage = Math.max(1, parseInt(targetPage, 10) || 1);

    if (resultEl) {
      resultEl.innerHTML = `
        <div class="bos-loading-box">
          <i class="fas fa-spinner fa-spin"></i>
          <div>Mencari transaksi Arsip v2.0 ${escapeHtml(cabangLabel(state.trxCabang))} (Halaman ${state.trxPage})...</div>
        </div>
      `;
    }

    try {
      const res = await window.POS_API.cariArsipV2Transaksi({
        cabang: state.trxCabang,
        bulan: state.trxBulan,
        keyword: state.trxKeyword,
        mode: state.trxMode,
        page: state.trxPage,
        pageSize: PAGE_SIZE_FIXED
      });

      if (!res || !res.sukses || !res.data) {
        const errMsg = (res && res.pesan) || "Gagal mencari transaksi arsip v2.0.";
        if (resultEl) {
          resultEl.innerHTML = `<div class="bos-alert-box bos-alert-danger">${escapeHtml(errMsg)}</div>`;
        }
        showToast(errMsg, "error");
        return;
      }

      renderHasilTransaksi(res.data, flags);
    } catch (err) {
      const msg = "Gangguan koneksi saat mencari transaksi arsip: " + (err.message || err);
      if (resultEl) {
        resultEl.innerHTML = `<div class="bos-alert-box bos-alert-danger">${escapeHtml(msg)}</div>`;
      }
      showToast(msg, "error");
    } finally {
      state.trxLoading = false;
    }
  }

  function renderHasilTransaksi(data, flags) {
    const resultEl = document.getElementById("av2-trx-result");
    if (!resultEl) return;

    const canSeeProfit = Boolean(flags && flags.canSeeProfit);
    const sum = data.summary || {};
    const pg = data.pagination || { page: 1, pageSize: PAGE_SIZE_FIXED, totalItems: 0, totalPages: 0 };
    const items = Array.isArray(data.items) ? data.items : [];

    // RBAC UI KETAT: JANGAN PERNAH merender Laba Kotor untuk Manajer
    const labaSummaryBoxHtml =
      canSeeProfit && sum.totalLabaKotor !== undefined
        ? `
          <div class="av2-summary-box av2-summary-green">
            <span class="av2-summary-label">Total Laba Kotor</span>
            <strong class="av2-summary-val">${formatRp(sum.totalLabaKotor)}</strong>
          </div>
        `
        : "";

    const summaryHtml = `
      <div class="av2-summary-grid">
        <div class="av2-summary-box">
          <span class="av2-summary-label">Jumlah Nota</span>
          <strong class="av2-summary-val">${Number(sum.totalTransaksi || 0).toLocaleString("id-ID")} nota</strong>
        </div>
        <div class="av2-summary-box av2-summary-blue">
          <span class="av2-summary-label">Total Penjualan</span>
          <strong class="av2-summary-val">${formatRp(sum.totalOmzet)}</strong>
        </div>
        ${labaSummaryBoxHtml}
      </div>
    `;

    if (items.length === 0) {
      resultEl.innerHTML = `
        ${summaryHtml}
        <div class="bos-empty-note">Tidak ditemukan nota transaksi yang cocok di ${escapeHtml(cabangLabel(data.cabang || state.trxCabang))}.</div>
      `;
      return;
    }

    const listHtml = items
      .map((it) => {
        const rekapBadge = it.isRekapLama
          ? `<span class="av2-badge-rekap-lama"><i class="fas fa-clock-rotate-left"></i> Rekap Migrasi Lama</span>`
          : "";
        const waktuStr = it.waktu && it.waktu !== "-" ? ` • ${it.waktu}` : "";
        const pelangganStr = it.namaPelanggan ? it.namaPelanggan : "Pelanggan Umum";
        const kasirStr = it.kasir ? it.kasir : "-";
        const metodeStatus = [it.metodePembayaran, it.status].filter(Boolean).join(" • ");

        const matchedBarangHtml = it.ringkasanBarang
          ? `
            <div class="av2-matched-items">
              <i class="fas fa-box-open"></i> <strong>Barang cocok:</strong> ${escapeHtml(it.ringkasanBarang)}
            </div>
          `
          : "";

        // RBAC UI KETAT: Hanya Bos & Admin yang boleh melihat baris Laba Kotor pada kartu transaksi
        const labaRowHtml =
          canSeeProfit && it.totalLabaKotor !== undefined
            ? `<div class="av2-trx-laba">Laba Kotor: <strong>${formatRp(it.totalLabaKotor)}</strong></div>`
            : "";

        return `
          <div class="av2-record-card">
            <div class="av2-record-top">
              <div class="av2-record-badges">
                <strong class="av2-nota-id">${escapeHtml(it.idTransaksi)}</strong>
                <span class="bos-mini-badge">${escapeHtml(cabangShortLabel(it.cabang))}</span>
                ${rekapBadge}
              </div>
              <div class="av2-record-amount">
                <div class="bos-text-primary">${formatRp(it.totalBelanja)}</div>
                ${labaRowHtml}
              </div>
            </div>

            <div class="av2-record-title">
              <i class="fas fa-user"></i> ${escapeHtml(pelangganStr)}
            </div>

            <div class="av2-record-meta">
              <span><i class="fas fa-calendar"></i> ${escapeHtml(it.tanggal || "-")}${escapeHtml(waktuStr)}</span>
              <span><i class="fas fa-id-badge"></i> Kasir: ${escapeHtml(kasirStr)}</span>
              ${metodeStatus ? `<span><i class="fas fa-wallet"></i> ${escapeHtml(metodeStatus)}</span>` : ""}
            </div>

            ${matchedBarangHtml}

            <div class="av2-record-actions">
              <button
                type="button"
                class="rn-btn rn-btn-primary av2-btn-detail-nota"
                data-id-transaksi="${escapeHtml(it.idTransaksi)}"
                data-cabang="${escapeHtml(it.cabang || state.trxCabang)}"
              >
                <i class="fas fa-file-invoice"></i> Lihat Detail Nota
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    const paginationHtml = buildPaginationHtml("trx", pg);

    resultEl.innerHTML = `
      ${summaryHtml}
      <div class="av2-record-list">${listHtml}</div>
      ${paginationHtml}
    `;
  }

  function buildPaginationHtml(kind, pg) {
    const page = Number(pg.page || 1);
    const totalPages = Number(pg.totalPages || 0);
    const totalItems = Number(pg.totalItems || 0);

    if (totalPages <= 1) {
      return `
        <div class="av2-pagination-bar av2-pagination-single">
          <span>Menampilkan seluruh <b>${totalItems.toLocaleString("id-ID")}</b> data (maks. 30 baris/halaman).</span>
        </div>
      `;
    }

    const prevDisabled = page <= 1 ? "disabled" : "";
    const nextDisabled = page >= totalPages ? "disabled" : "";

    return `
      <div class="av2-pagination-bar">
        <button
          type="button"
          class="rn-btn rn-btn-secondary av2-page-btn"
          data-av2-page-kind="${escapeHtml(kind)}"
          data-av2-page="${page - 1}"
          ${prevDisabled}
        >
          <i class="fas fa-chevron-left"></i> Sebelumnya
        </button>

        <div class="av2-pagination-info">
          Halaman <strong>${page}</strong> dari <strong>${totalPages}</strong>
          <small>(${totalItems.toLocaleString("id-ID")} data)</small>
        </div>

        <button
          type="button"
          class="rn-btn rn-btn-secondary av2-page-btn"
          data-av2-page-kind="${escapeHtml(kind)}"
          data-av2-page="${page + 1}"
          ${nextDisabled}
        >
          Berikutnya <i class="fas fa-chevron-right"></i>
        </button>
      </div>
    `;
  }

  // ==========================================================================
  // MODAL DETAIL NOTA V2.0 + SALIN RINGKASAN KE WA (100% TANPA HPP/LABA)
  // ==========================================================================

  async function openDetailNotaModal(cabang, idTransaksi) {
    const session = getSession();
    const flags = getRoleFlags(session);
    if (!flags.canAccessPage) return;

    const modal = document.getElementById("modal-arsip-v2-detail");
    const bodyEl = document.getElementById("av2-modal-detail-body");
    const titleEl = document.getElementById("av2-modal-detail-title");
    const btnCopyWa = document.getElementById("btn-av2-copy-wa");

    if (!modal || !bodyEl) return;

    state.currentDetailNota = null;
    state.detailLoading = true;

    if (btnCopyWa) btnCopyWa.disabled = true;
    if (titleEl) {
      titleEl.innerHTML = `<i class="fas fa-file-invoice"></i> Detail Nota ${escapeHtml(idTransaksi)}`;
    }

    bodyEl.innerHTML = `
      <div class="bos-loading-box">
        <i class="fas fa-spinner fa-spin"></i>
        <div>Memuat rincian nota <b>${escapeHtml(idTransaksi)}</b>...</div>
      </div>
    `;

    // WAJIB fallback inline style.display = "flex" (anti-bug cache CSS di HP)
    modal.classList.add("open", "show");
    modal.style.display = "flex";

    try {
      const res = await window.POS_API.getArsipV2DetailNota({
        cabang: cabang || state.trxCabang,
        idTransaksi: idTransaksi
      });

      if (!res || !res.sukses || !res.data) {
        const errMsg = (res && res.pesan) || "Gagal memuat detail nota arsip v2.0.";
        bodyEl.innerHTML = `
          <div class="bos-alert-box bos-alert-danger">
            <strong>Gagal Memuat Nota:</strong> ${escapeHtml(errMsg)}
          </div>
        `;
        showToast(errMsg, "error");
        return;
      }

      state.currentDetailNota = res.data;
      if (btnCopyWa) btnCopyWa.disabled = false;
      renderDetailNotaBody(res.data, flags);
    } catch (err) {
      const msg = "Gangguan koneksi saat memuat detail nota: " + (err.message || err);
      bodyEl.innerHTML = `<div class="bos-alert-box bos-alert-danger">${escapeHtml(msg)}</div>`;
      showToast(msg, "error");
    } finally {
      state.detailLoading = false;
    }
  }

  function closeDetailModal() {
    const modal = document.getElementById("modal-arsip-v2-detail");
    if (!modal) return;
    // WAJIB fallback inline style.display = "none"
    modal.classList.remove("open", "show");
    modal.style.display = "none";
    state.currentDetailNota = null;
  }

  function renderDetailNotaBody(nota, flags) {
    const bodyEl = document.getElementById("av2-modal-detail-body");
    if (!bodyEl) return;

    const canSeeProfit = Boolean(flags && flags.canSeeProfit);
    const items = Array.isArray(nota.items) ? nota.items : [];
    const waktuStr = nota.waktu && nota.waktu !== "-" ? ` ${nota.waktu}` : "";
    const pelangganStr = nota.namaPelanggan || "Pelanggan Umum";
    const kasirStr = nota.kasir || "-";
    const rekapBadge = nota.isRekapLama
      ? `<span class="av2-badge-rekap-lama"><i class="fas fa-clock-rotate-left"></i> Rekap Migrasi Lama</span>`
      : "";

    let itemsSectionHtml = "";
    if (nota.isRekapLama && items.length === 0) {
      const catatan =
        (nota.catatanRekap && String(nota.catatanRekap).trim()) ||
        "Data rekap migrasi lama — rincian item tidak tersedia dan HPP tercatat Rp 0.";
      itemsSectionHtml = `
        <div class="bos-alert-box bos-alert-warning">
          <i class="fas fa-circle-info"></i> ${escapeHtml(catatan)}
        </div>
      `;
    } else if (items.length === 0) {
      itemsSectionHtml = `
        <div class="bos-empty-note">Tidak ada rincian baris barang yang tercatat pada nota ini.</div>
      `;
    } else {
      const rowsHtml = items
        .map((it, idx) => {
          // RBAC UI KETAT: Hanya Bos & Admin yang boleh melihat Total Modal & Laba Item
          const profitSubHtml =
            canSeeProfit && (it.totalModal !== undefined || it.labaItem !== undefined)
              ? `
                <div class="av2-detail-item-profit">
                  <span>Modal: ${formatRp(it.totalModal || 0)}</span>
                  <span>Laba: <strong>${formatRp(it.labaItem || 0)}</strong></span>
                </div>
              `
              : "";

          return `
            <div class="av2-detail-item-row">
              <div class="av2-detail-item-main">
                <div class="av2-detail-item-name">
                  <span class="av2-detail-item-idx">${idx + 1}.</span>
                  ${escapeHtml(it.namaBarang || "(Barang Tanpa Nama)")}
                  ${it.idBarang ? `<small class="av2-detail-item-code">[${escapeHtml(it.idBarang)}]</small>` : ""}
                </div>
                <div class="av2-detail-item-calc">
                  ${escapeHtml(formatQty(it.qty))} x ${formatRp(it.hargaJual)}
                </div>
                ${profitSubHtml}
              </div>
              <div class="av2-detail-item-subtotal">
                ${formatRp(it.subtotal)}
              </div>
            </div>
          `;
        })
        .join("");

      itemsSectionHtml = `<div class="av2-detail-items-box">${rowsHtml}</div>`;
    }

    // RBAC UI KETAT: JANGAN PERNAH render Laba Kotor untuk Manajer
    const labaTotalRowHtml =
      canSeeProfit && nota.totalLabaKotor !== undefined
        ? `
          <div class="bos-breakdown-row av2-detail-profit-total">
            <span>Laba Kotor Nota</span>
            <strong>${formatRp(nota.totalLabaKotor)}</strong>
          </div>
        `
        : "";

    const bayarVal = Number(nota.nominalBayar || 0);
    const sisaVal = Number(nota.kembalianAtauSisa || 0);

    bodyEl.innerHTML = `
      <div class="av2-detail-meta-card">
        <div class="av2-detail-meta-head">
          <strong>${escapeHtml(nota.idTransaksi)}</strong>
          <div class="av2-record-badges">
            <span class="bos-mini-badge">${escapeHtml(cabangShortLabel(nota.cabang))}</span>
            ${rekapBadge}
          </div>
        </div>
        <div class="bos-kpi-breakdown">
          <div class="bos-breakdown-row">
            <span>Tanggal &amp; Waktu</span>
            <strong>${escapeHtml((nota.tanggal || "-") + waktuStr)}</strong>
          </div>
          <div class="bos-breakdown-row">
            <span>Pelanggan</span>
            <strong>${escapeHtml(pelangganStr)}</strong>
          </div>
          <div class="bos-breakdown-row">
            <span>Kasir</span>
            <strong>${escapeHtml(kasirStr)}</strong>
          </div>
          <div class="bos-breakdown-row">
            <span>Metode / Status</span>
            <strong>${escapeHtml([nota.metodePembayaran, nota.status].filter(Boolean).join(" • ") || "-")}</strong>
          </div>
        </div>
      </div>

      <div class="av2-detail-section-label">Rincian Barang:</div>
      ${itemsSectionHtml}

      <div class="av2-detail-totals-card">
        <div class="bos-kpi-breakdown">
          <div class="bos-breakdown-row av2-detail-grand-total">
            <span>Total Belanja</span>
            <strong>${formatRp(nota.totalBelanja)}</strong>
          </div>
          ${
            bayarVal > 0
              ? `<div class="bos-breakdown-row"><span>Nominal Bayar</span><strong>${formatRp(bayarVal)}</strong></div>`
              : ""
          }
          ${
            sisaVal !== 0
              ? `<div class="bos-breakdown-row"><span>Kembalian / Sisa</span><strong>${formatRp(sisaVal)}</strong></div>`
              : ""
          }
          ${labaTotalRowHtml}
        </div>
      </div>
    `;
  }

  function buildWhatsappSummaryText(nota) {
    // WAJIB 100% TANPA HPP, Total Modal, atau Laba untuk SEMUA role agar aman dibagikan ke WA
    const lines = [];
    const waktuStr = nota.waktu && nota.waktu !== "-" ? ` ${nota.waktu}` : "";
    const pelangganStr = nota.namaPelanggan || "Pelanggan Umum";

    lines.push("*RINGKASAN NOTA ARSIP AL-KAUTSAR*");
    lines.push(`Cabang: ${cabangLabel(nota.cabang)}`);
    lines.push(`ID Nota: ${nota.idTransaksi || "-"}`);
    lines.push(`Tanggal: ${(nota.tanggal || "-") + waktuStr}`);
    lines.push(`Pelanggan: ${pelangganStr}`);
    if (nota.metodePembayaran) {
      lines.push(`Pembayaran: ${nota.metodePembayaran}`);
    }
    lines.push("--------------------------------");

    const items = Array.isArray(nota.items) ? nota.items : [];
    if (items.length > 0) {
      items.forEach((it, idx) => {
        const nama = it.namaBarang || "Barang";
        lines.push(`${idx + 1}. ${nama}`);
        lines.push(`   ${formatQty(it.qty)} x ${formatRp(it.hargaJual)} = ${formatRp(it.subtotal)}`);
      });
    } else if (nota.isRekapLama) {
      lines.push("(Catatan rekap migrasi lama - tanpa rincian item)");
    } else {
      lines.push("(Tanpa rincian item)");
    }

    lines.push("--------------------------------");
    lines.push(`*Total Belanja: ${formatRp(nota.totalBelanja)}*`);

    return lines.join("\n");
  }

  function fallbackCopyText(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  async function copyCurrentNotaToWA() {
    if (!state.currentDetailNota) {
      showToast("Data detail nota belum siap disalin.", "warning");
      return;
    }

    const text = buildWhatsappSummaryText(state.currentDetailNota);

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        showToast("Ringkasan nota berhasil disalin! Siap ditempel ke WhatsApp.", "success");
        return;
      } catch (err) {
        // Lanjut ke fallback textarea jika clipboard API ditolak browser HP
      }
    }

    if (fallbackCopyText(text)) {
      showToast("Ringkasan nota berhasil disalin! Siap ditempel ke WhatsApp.", "success");
    } else {
      showToast("Gagal menyalin otomatis. Browser perangkat tidak mengizinkan akses clipboard.", "error");
    }
  }

  // ==========================================================================
  // BRIDGE PUBLIK DARI LAPORAN BOS & HANDLER HALAMAN AKTIF
  // ==========================================================================

  function handlePageActivated() {
    const session = getSession();
    const currentKey = session
      ? `${session.username || ""}|${session.activeRole || ""}|${session.activeCabang || ""}`
      : "";
    const sessionChanged = currentKey !== state.lastSessionKey;
    state.lastSessionKey = currentKey;

    if (sessionChanged) {
      state.bulananLoadedOnce = false;
    }

    const hasAccess = applyRbacAndSyncUI();
    if (!hasAccess) return;

    const flags = getRoleFlags(session);

    // Jika datang dari tombol Jembatan 1-Klik di Laporan Bos
    if (state.pendingBridgeTarget) {
      const target = state.pendingBridgeTarget;
      state.pendingBridgeTarget = null;

      if (flags.isBosOrAdmin) {
        const branches = normalizeAllowedBranches(session);
        if (target.cabang && branches.withAll.includes(target.cabang)) {
          state.bulananCabang = target.cabang;
        }
        if (target.bulan && isValidYm(target.bulan)) {
          state.bulananBulan = target.bulan;
        }
        state.activeTab = "bulanan";
        applyRbacAndSyncUI();
        loadLaporanBulanan();
        return;
      }

      if (flags.isManajer) {
        const branches = normalizeAllowedBranches(session);
        if (target.cabang && branches.operational.includes(target.cabang)) {
          state.trxCabang = target.cabang;
        }
        if (target.bulan && isValidYm(target.bulan)) {
          state.trxBulan = target.bulan;
          const trxBulanEl = document.getElementById("av2-trx-bulan");
          if (trxBulanEl) trxBulanEl.value = target.bulan;
        }
        state.activeTab = "transaksi";
        applyRbacAndSyncUI();
        if (state.trxBulan) jalankanCariTransaksi(1);
        return;
      }
    }

    if (flags.isBosOrAdmin && state.activeTab === "bulanan" && !state.bulananLoadedOnce) {
      loadLaporanBulanan();
    }
  }

  function openFromBosReport(params = {}) {
    const reqCabang = String((params && params.cabang) || "all").toLowerCase().trim();
    const reqBulan = String((params && params.bulan) || "").trim();

    state.pendingBridgeTarget = {
      cabang: ["korpri", "pringsewu", "all"].includes(reqCabang) ? reqCabang : "all",
      bulan: isValidYm(reqBulan) ? reqBulan : ""
    };

    const pageEl = document.getElementById("page-arsip-v2");
    const alreadyActive = Boolean(pageEl && pageEl.classList.contains("active"));

    navigateToPage("page-arsip-v2");

    // Jika halaman sudah aktif (MutationObserver class tidak terpanggil), jalankan langsung
    if (alreadyActive || (pageEl && pageEl.classList.contains("active") && state.pendingBridgeTarget)) {
      handlePageActivated();
    }
  }

  // ==========================================================================
  // EVENT DELEGATION & MUTATION OBSERVER
  // ==========================================================================

  function bindEvents() {
    document.addEventListener("click", (e) => {
      const t = e.target;

      // 1. Navigasi 3 Tab Utama Arsip v2.0
      const tabBtn = t.closest(".av2-tab-btn");
      if (tabBtn) {
        const nextTab = tabBtn.getAttribute("data-av2-tab");
        if (!nextTab) return;
        const flags = getRoleFlags(getSession());
        if (flags.isManajer && nextTab !== "transaksi") return;

        state.activeTab = nextTab;
        if (applyRbacAndSyncUI()) {
          if (nextTab === "bulanan" && flags.isBosOrAdmin && !state.bulananLoadedOnce) {
            loadLaporanBulanan();
          }
        }
        return;
      }

      // 2. Refresh Halaman Arsip v2.0
      if (t.closest("#btn-av2-refresh")) {
        if (!applyRbacAndSyncUI()) return;
        if (state.activeTab === "bulanan") {
          loadLaporanBulanan();
        } else if (state.activeTab === "kas") {
          jalankanCariRekapKas(state.kasPage || 1);
        } else if (state.activeTab === "transaksi") {
          jalankanCariTransaksi(state.trxPage || 1);
        }
        return;
      }

      // 3. Tab 1: Pilih Cabang 1-Klik
      const bulananCbBtn = t.closest(".av2-bulanan-cabang-btn");
      if (bulananCbBtn) {
        state.bulananCabang = bulananCbBtn.getAttribute("data-cabang") || "all";
        applyRbacAndSyncUI();
        loadLaporanBulanan();
        return;
      }

      // 4. Tab 1: Pilih Bulan 1-Klik (Pill)
      const monthPill = t.closest(".av2-month-pill-btn");
      if (monthPill) {
        const ym = monthPill.getAttribute("data-bulan") || "";
        if (ym) {
          state.bulananBulan = ym;
          loadLaporanBulanan();
        }
        return;
      }

      // 5. Tab 2: Pilih Cabang Rekap Kas
      const kasCbBtn = t.closest(".av2-kas-cabang-btn");
      if (kasCbBtn) {
        state.kasCabang = kasCbBtn.getAttribute("data-cabang") || "all";
        applyRbacAndSyncUI();
        if (state.kasBulan || state.kasKeyword) {
          jalankanCariRekapKas(1);
        }
        return;
      }

      // 6. Tab 2: Reset Bulan & Tombol Cari Rekap Kas
      if (t.closest("#btn-av2-kas-clear-bulan")) {
        const el = document.getElementById("av2-kas-bulan");
        if (el) el.value = "";
        state.kasBulan = "";
        return;
      }
      if (t.closest("#btn-av2-kas-cari")) {
        jalankanCariRekapKas(1);
        return;
      }

      // 7. Tab 3: Pilih Cabang Operasional Transaksi
      const trxCbBtn = t.closest(".av2-trx-cabang-btn");
      if (trxCbBtn) {
        state.trxCabang = trxCbBtn.getAttribute("data-cabang") || "korpri";
        applyRbacAndSyncUI();
        if (state.trxBulan || state.trxKeyword) {
          jalankanCariTransaksi(1);
        }
        return;
      }

      // 8. Tab 3: Pilih Mode Cari 1-Klik (Nota vs Nama Barang/Cek Harga)
      const trxModeBtn = t.closest(".av2-trx-mode-btn");
      if (trxModeBtn) {
        state.trxMode = trxModeBtn.getAttribute("data-mode") || "nota";
        applyRbacAndSyncUI();
        return;
      }

      // 9. Tab 3: Reset Bulan & Tombol Cari Transaksi
      if (t.closest("#btn-av2-trx-clear-bulan")) {
        const el = document.getElementById("av2-trx-bulan");
        if (el) el.value = "";
        state.trxBulan = "";
        return;
      }
      if (t.closest("#btn-av2-trx-cari")) {
        jalankanCariTransaksi(1);
        return;
      }

      // 10. Pagination (Kas & Transaksi)
      const pageBtn = t.closest(".av2-page-btn");
      if (pageBtn && !pageBtn.disabled) {
        const kind = pageBtn.getAttribute("data-av2-page-kind");
        const nextPage = parseInt(pageBtn.getAttribute("data-av2-page"), 10) || 1;
        if (kind === "kas") {
          jalankanCariRekapKas(nextPage);
        } else if (kind === "trx") {
          jalankanCariTransaksi(nextPage);
        }
        return;
      }

      // 11. Buka Detail Nota
      const detailBtn = t.closest(".av2-btn-detail-nota");
      if (detailBtn) {
        const idTrx = detailBtn.getAttribute("data-id-transaksi") || "";
        const cb = detailBtn.getAttribute("data-cabang") || state.trxCabang;
        if (idTrx) openDetailNotaModal(cb, idTrx);
        return;
      }

      // 12. Modal Detail Nota: Salin WA & Tutup
      if (t.closest("#btn-av2-copy-wa")) {
        copyCurrentNotaToWA();
        return;
      }
      if (
        t.closest("#btn-av2-close-detail") ||
        t.closest("#btn-av2-close-detail-x") ||
        t.id === "modal-arsip-v2-detail"
      ) {
        closeDetailModal();
      }
    });

    document.addEventListener("change", (e) => {
      const t = e.target;
      if (!t) return;

      if (t.id === "av2-bulanan-month-select") {
        state.bulananBulan = String(t.value || "").trim();
        loadLaporanBulanan();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target) {
        if (e.target.id === "av2-kas-keyword") {
          e.preventDefault();
          jalankanCariRekapKas(1);
        } else if (e.target.id === "av2-trx-keyword") {
          e.preventDefault();
          jalankanCariTransaksi(1);
        }
      } else if (e.key === "Escape") {
        const modal = document.getElementById("modal-arsip-v2-detail");
        if (modal && modal.style.display !== "none") {
          closeDetailModal();
        }
      }
    });
  }

  function observeArchivePage() {
    const arsipSec = document.getElementById("page-arsip-v2");
    if (!arsipSec) return;

    const observer = new MutationObserver((mutations) => {
      mutations.forEach((m) => {
        if (m.attributeName === "class" && arsipSec.classList.contains("active")) {
          handlePageActivated();
        }
      });
    });

    observer.observe(arsipSec, { attributes: true });

    // Pantau perubahan role/branch saat user mengganti switcher di Topbar ketika halaman sedang aktif
    const roleSelect = document.getElementById("topbar-role-select");
    const branchSelect = document.getElementById("topbar-branch-select");
    const onContextSwitch = () => {
      setTimeout(() => {
        if (arsipSec.classList.contains("active")) {
          handlePageActivated();
        }
      }, 60);
    };
    if (roleSelect) roleSelect.addEventListener("change", onContextSwitch);
    if (branchSelect) branchSelect.addEventListener("change", onContextSwitch);
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;

    const session = getSession();
    if (session && session.activeCabang) {
      const cb = String(session.activeCabang).toLowerCase().trim();
      if (cb === "korpri" || cb === "pringsewu") {
        state.bulananCabang = cb;
        state.kasCabang = cb;
        state.trxCabang = cb;
      }
    }

    bindEvents();
    observeArchivePage();

    const arsipSec = document.getElementById("page-arsip-v2");
    if (arsipSec && arsipSec.classList.contains("active")) {
      handlePageActivated();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  return {
    init,
    openFromBosReport,
    loadLaporanBulanan,
    jalankanCariRekapKas,
    jalankanCariTransaksi,
    openDetailNotaModal,
    closeDetailModal
  };
})();
