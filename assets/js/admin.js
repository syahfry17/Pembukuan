(function (global) {
  'use strict';

  const H = global.BKHelpers;
  const A = global.BKAuth;
  const PAGE_SIZE = 5;
  const AUDIT_PAGE_SIZE = 10;
  const HIDE_KEY = 'bk_hide_amounts';

  const ADMIN_GAS_URL = ''; // GAS dihapus: kelola akun/sandi via Supabase Dashboard

  async function callAdminGas(_payload) {
    throw new Error('Backend GAS telah dihapus. Kelola akun & sandi via Supabase Dashboard.');
  }

  // Palet warna persis sesuai validasi admin_update_profile di PostgreSQL
  const PALETTE = [
    { hex: '#4F46E5', label: 'Indigo' },
    { hex: '#0D9488', label: 'Teal' },
    { hex: '#D97706', label: 'Amber' },
    { hex: '#0284C7', label: 'Sky' },
    { hex: '#7C3AED', label: 'Violet' },
    { hex: '#059669', label: 'Emerald' }
  ];

  const DEFAULT_MENU_SUGGESTIONS = [
    'Kopi Gula Aren',
    'Kopi Sanger',
    'Kopi Hitam',
    'Kopi Susu',
    'Americano',
    'Es Teh'
  ];

  // Filter aksi Audit hanya memakai nilai action yang terverifikasi di skema SQL
  const AUDIT_FILTERS = [
    { id: 'all', label: 'Semua' },
    { id: 'deposit_request_submitted', label: 'Ajuan Setoran' },
    { id: 'deposit_request_approved', label: 'Setujui Setoran' },
    { id: 'deposit_request_rejected', label: 'Tolak Ajuan' },
    { id: 'deposit_request_cancelled', label: 'Batal Ajuan' },
    { id: 'settle_worker_drawer', label: 'Setor Manual' },
    { id: 'cash_deposit_recorded', label: 'Catat Setoran' },
    { id: 'correct_transaction', label: 'Koreksi' },
    { id: 'cancel_transaction', label: 'Batal' },
    { id: 'void_payment', label: 'Void Bayar' },
    { id: 'update_profile', label: 'Ubah Profil' },
    { id: 'activate_user', label: 'Aktifkan' },
    { id: 'deactivate_user', label: 'Nonaktifkan' },
    { id: 'mark_paid', label: 'Lunasi' },
    { id: 'record_installment', label: 'Cicilan' }
  ];

  const ACTION_LABELS = {
    correct_transaction: 'Koreksi Transaksi',
    cancel_transaction: 'Batal Transaksi',
    void_payment: 'Void Pembayaran',
    update_profile: 'Ubah Profil',
    activate_user: 'Aktifkan Akun',
    deactivate_user: 'Nonaktifkan Akun',
    create_transaction: 'Catat Transaksi',
    record_payment: 'Terima Pembayaran',
    mark_paid: 'Lunasi Transaksi',
    record_installment: 'Terima Cicilan',
    deposit_request_submitted: 'Ajuan Setoran Dikirim',
    deposit_request_cancelled: 'Ajuan Setoran Dibatalkan',
    deposit_request_rejected: 'Ajuan Setoran Ditolak',
    deposit_request_approved: 'Setoran Disetujui',
    settle_worker_drawer: 'Rekonsiliasi & Setoran Manual',
    cash_deposit_recorded: 'Setoran Tunai Dicatat'
  };

  function cleanInitials(name) {
    const cleaned = String(name || '')
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .trim();
    if (!cleaned) return 'BK';
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return parts[0].slice(0, 2).toUpperCase();
  }

  function startOfMonthWib(dateStr) {
    return String(dateStr || H.todayWib()).slice(0, 7) + '-01';
  }

  function prevMonthRangeWib() {
    const today = H.todayWib();
    const parts = today.split('-').map(Number);
    const startDt = new Date(Date.UTC(parts[0], parts[1] - 2, 1));
    const endDt = new Date(Date.UTC(parts[0], parts[1] - 1, 0));
    const fmt = (dt) =>
      dt.getUTCFullYear() + '-' +
      String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(dt.getUTCDate()).padStart(2, '0');
    return { start: fmt(startDt), end: fmt(endDt) };
  }

  function shortDayLabel(dateStr) {
    if (!H.isValidDateStr(dateStr)) return dateStr;
    const p = dateStr.split('-');
    return p[2] + '/' + p[1];
  }

  // Cegah formula injection saat CSV dibuka di Excel/Sheets
  function csvCell(val) {
    let s = val === null || val === undefined ? '' : String(val);
    if (/^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const state = {
    client: null,
    user: null,
    me: null,
    profiles: [],
    profilesById: new Map(),
    menuSuggestions: new Set(DEFAULT_MENU_SUGGESTIONS),
    section: 'dash', // 'dash' | 'debt' | 'report' | 'workers' | 'audit'
    dashWorkerTab: 'all', // 'all' | profile.id
    selectedDate: H.todayWib(),
    dashSubTab: 'transactions', // 'transactions' | 'items'
    dashStatusFilter: 'all',
    dashSearch: '',
    dashPage: 0,
    dashHasNext: false,
    dashLoadingMore: false,
    debtFilter: 'all', // 'all' | 'unpaid' | 'partial'
    debtSearch: '',
    debtPage: 0,
    debtHasNext: false,
    debtLoadingMore: false,
    openDebtCount: null,
    reportStart: startOfMonthWib(H.todayWib()),
    reportEnd: H.todayWib(),
    auditActionFilter: 'all',
    auditPage: 0,
    auditHasNext: false,
    auditLoadingMore: false,
    hideAmounts: H.safeStorageGet(HIDE_KEY) === '1',
    lastDashSummary: null,
    dashSummaryToken: 0,
    dashListToken: 0,
    debtToken: 0,
    reportToken: 0,
    workersToken: 0,
    auditToken: 0,
    detailToken: 0,
    badgeToken: 0,
    auditBellToken: 0,
    unreadAuditCount: 0,
    dashSearchTimer: null,
    debtSearchTimer: null,
    toastTimer: null,
    modalBusy: false,
    exportBusy: false,
    txDraftKey: null,
    txDraftSig: null,
    payDraftKey: null,
    payDraftSig: null
  };

  let dom = {};

  function showToast(msg) {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2800);
  }

  function displayMoney(val) {
    return state.hideAmounts ? 'Rp ••••••' : H.formatRupiah(val);
  }

  function getUserName(id) {
    if (!id) return '-';
    const p = state.profilesById.get(id);
    return p ? p.full_name : 'Pengguna';
  }

  function getUserColor(id) {
    const p = state.profilesById.get(id);
    return A.safeBadgeColor(p ? p.badge_color : '#4F46E5');
  }

  function updateHeaderIdentity() {
    const color = A.safeBadgeColor(state.me.badge_color);
    dom.userAvatar.style.backgroundColor = color;
    dom.userAvatar.textContent = cleanInitials(state.me.full_name);
    dom.userName.textContent = state.me.full_name;
  }

  function updateDatalist() {
    if (!dom.menuDatalist) return;
    dom.menuDatalist.replaceChildren();
    Array.from(state.menuSuggestions)
      .sort((a, b) => a.localeCompare(b, 'id'))
      .forEach((name) => {
        const opt = document.createElement('option');
        opt.value = name;
        dom.menuDatalist.appendChild(opt);
      });
  }

  async function loadProfiles() {
    const { data, error } = await state.client
      .from('profiles')
      .select('id, full_name, role, badge_color, is_active, created_at, updated_at')
      .order('role', { ascending: false })
      .order('full_name', { ascending: true });

    if (error) throw error;

    state.profiles = Array.isArray(data) ? data : [];
    state.profilesById = new Map();
    state.profiles.forEach((p) => {
      state.profilesById.set(p.id, p);
      if (p.id === state.me.id) {
        state.me = p;
      }
    });
    updateHeaderIdentity();
    renderDashTabs();
  }

  function updateDebtNavBadge(count) {
    const n = Math.max(0, Number(count || 0));
    state.openDebtCount = n;
    if (!dom.navDebtDot) return;
    if (n > 0) {
      dom.navDebtDot.textContent = n > 99 ? '99+' : String(n);
      dom.navDebtDot.hidden = false;
    } else {
      dom.navDebtDot.textContent = '';
      dom.navDebtDot.hidden = true;
    }
  }

  async function loadOpenDebtBadge() {
    const token = ++state.badgeToken;
    try {
      const { count, error } = await state.client
        .from('transactions')
        .select('id', { count: 'exact', head: true })
        .in('payment_status', ['unpaid', 'partial']);
      if (token !== state.badgeToken || error) return;
      updateDebtNavBadge(typeof count === 'number' ? count : 0);
    } catch (_err) {
      // Badge opsional
    }
  }

  const AUDIT_SEEN_KEY = 'bncoppee_admin_audit_seen_v1';

  function safeAuditSeenGet() {
    try {
      if (H && typeof H.safeStorageGet === 'function') return H.safeStorageGet(AUDIT_SEEN_KEY) || '';
      return global.localStorage ? global.localStorage.getItem(AUDIT_SEEN_KEY) || '' : '';
    } catch (_e) {
      return '';
    }
  }

  function safeAuditSeenSet(isoStr) {
    if (!isoStr) return;
    try {
      if (H && typeof H.safeStorageSet === 'function') {
        H.safeStorageSet(AUDIT_SEEN_KEY, isoStr);
      } else if (global.localStorage) {
        global.localStorage.setItem(AUDIT_SEEN_KEY, isoStr);
      }
    } catch (_e) {
      // Abaikan jika penyimpanan HP diblokir
    }
  }

  function renderAuditBellBadge(count) {
    if (!dom.auditBellBadge) return;
    const n = Math.max(0, Number(count) || 0);
    state.unreadAuditCount = n;
    if (n <= 0) {
      dom.auditBellBadge.hidden = true;
      dom.auditBellBadge.textContent = '0';
      if (dom.auditBellBtn) dom.auditBellBtn.setAttribute('aria-label', 'Audit aktivitas');
      return;
    }
    const label = n > 99 ? '99+' : String(n);
    dom.auditBellBadge.textContent = label;
    dom.auditBellBadge.hidden = false;
    if (dom.auditBellBtn) dom.auditBellBtn.setAttribute('aria-label', 'Audit aktivitas, ' + label + ' log baru');
  }

  async function loadAuditBellBadge() {
    if (!dom.auditBellBadge || !state.client) return;
    const token = ++state.auditBellToken;
    try {
      let seenAt = safeAuditSeenGet();
      if (!seenAt) {
        const { data: latestRow, error: initErr } = await state.client
          .from('activity_logs')
          .select('created_at')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (token !== state.auditBellToken || initErr) return;
        const initIso = latestRow && latestRow.created_at ? latestRow.created_at : new Date().toISOString();
        safeAuditSeenSet(initIso);
        renderAuditBellBadge(0);
        return;
      }

      const { count, error } = await state.client
        .from('activity_logs')
        .select('id', { count: 'exact', head: true })
        .gt('created_at', seenAt);
      if (token !== state.auditBellToken || error) return;
      renderAuditBellBadge(typeof count === 'number' ? count : 0);
    } catch (_err) {
      // Badge opsional
    }
  }

  function markAuditSeen(isoStr) {
    state.auditBellToken += 1;
    safeAuditSeenSet(isoStr || new Date().toISOString());
    renderAuditBellBadge(0);
  }

  function formatPillDate(dateStr) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const parts = String(dateStr || '').split('-');
    if (parts.length !== 3) return String(dateStr || '');
    const mIdx = Number(parts[1]) - 1;
    return Number(parts[2]) + ' ' + (months[mIdx] || parts[1]) + ' ' + parts[0];
  }

  function setSelectedDate(nextDate) {
    if (!H.isValidDateStr(nextDate)) return;
    const today = H.todayWib();
    const clamped = nextDate > today ? today : nextDate;
    if (clamped === state.selectedDate) {
      if (dom.dashDateInput) dom.dashDateInput.value = state.selectedDate;
      return;
    }
    state.selectedDate = clamped;
    state.dashPage = 0;
    syncDashControls();
    if (state.section === 'dash') {
      loadDashSummary();
    } else if (state.section === 'tx') {
      loadDashList();
    }
  }

  function buildCardDatePill(dateStr) {
    const current = H.isValidDateStr(dateStr) ? dateStr : state.selectedDate;
    const today = H.todayWib();
    const picker = H.el('input', {
      type: 'date',
      className: 'sc-date-native',
      value: current,
      max: today,
      'aria-label': 'Pilih tanggal omzet harian'
    });
    picker.addEventListener('change', () => {
      if (!H.isValidDateStr(picker.value)) {
        picker.value = state.selectedDate;
        return;
      }
      setSelectedDate(picker.value);
    });

    const prevBtn = H.el('button', {
      type: 'button',
      className: 'sc-date-arrow',
      'aria-label': 'Hari sebelumnya',
      text: '‹',
      onClick: (e) => {
        e.stopPropagation();
        setSelectedDate(H.shiftDateStr(state.selectedDate, -1));
      }
    });

    const nextBtn = H.el('button', {
      type: 'button',
      className: 'sc-date-arrow',
      'aria-label': 'Hari berikutnya',
      text: '›',
      disabled: current >= today,
      onClick: (e) => {
        e.stopPropagation();
        setSelectedDate(H.shiftDateStr(state.selectedDate, 1));
      }
    });

    return H.el('div', { className: 'sc-date-pill', role: 'group', 'aria-label': 'Ubah tanggal' }, [
      prevBtn,
      H.el('div', { className: 'sc-date-center' }, [
        H.el('span', { className: 'sc-date-text', text: formatPillDate(current) }),
        H.el('span', { className: 'sc-date-caret', 'aria-hidden': 'true', text: '▾' }),
        picker
      ]),
      nextBtn
    ]);
  }

  function makeMenuSheetRow(label, subLabel, iconSvgPaths, onClick, isDanger) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    iconSvgPaths.forEach(([tag, attrs]) => {
      const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
      Object.keys(attrs).forEach((k) => n.setAttribute(k, attrs[k]));
      svg.appendChild(n);
    });

    return H.el(
      'button',
      {
        type: 'button',
        className: 'menu-sheet-item' + (isDanger ? ' is-danger' : ''),
        onClick
      },
      [
        H.el('span', { className: 'menu-sheet-ico', 'aria-hidden': 'true' }, [svg]),
        H.el('span', { className: 'menu-sheet-texts' }, [
          H.el('span', { className: 'menu-sheet-label', text: label }),
          subLabel ? H.el('span', { className: 'menu-sheet-sub', text: subLabel }) : null
        ]),
        H.el('span', { className: 'menu-sheet-arrow', 'aria-hidden': 'true', text: '›' })
      ]
    );
  }

  function openMenuSheet() {
    const selectWorker = (workerId) => {
      if (state.dashWorkerTab !== workerId) {
        state.dashWorkerTab = workerId;
        state.dashPage = 0;
        if (workerId === 'all' && state.dashSubTab === 'items') {
          state.dashSubTab = 'transactions';
        }
      }
      closeModal(true);
      syncDashControls();
      if (state.section === 'dash') {
        loadDashSummary();
      } else if (state.section === 'tx') {
        loadDashList();
      } else {
        switchSection('dash');
      }
    };

    const workerChips = [];
    const buildChip = (id, label, dotColor) => {
      const active = state.dashWorkerTab === id;
      return H.el(
        'button',
        {
          type: 'button',
          className: 'menu-worker-chip' + (active ? ' is-active' : ''),
          'aria-pressed': String(active),
          onClick: () => selectWorker(id)
        },
        [
          dotColor ? H.el('span', { className: 'tab-dot', style: { backgroundColor: dotColor } }) : null,
          document.createTextNode(label)
        ]
      );
    };
    workerChips.push(buildChip('all', 'Semua', null));
    state.profiles
      .filter((p) => p.is_active === true)
      .forEach((p) => {
        const lbl = p.id === state.me.id ? p.full_name + ' (Saya)' : p.full_name;
        workerChips.push(buildChip(p.id, lbl, A.safeBadgeColor(p.badge_color)));
      });

    const logoutBtn = H.el('button', {
      type: 'button',
      className: 'btn-danger-outline',
      style: { width: '100%' },
      text: 'Logout (Keluar Aplikasi)',
      onClick: async () => {
        state.modalBusy = true;
        logoutBtn.disabled = true;
        logoutBtn.textContent = 'Keluar...';
        try {
          await state.client.auth.signOut({ scope: 'local' });
        } catch (_err) {
          // Lanjut redirect
        }
        state.modalBusy = false;
        global.location.replace('../index.html?reason=signed_out');
      }
    });

    const auditSub = state.unreadAuditCount > 0
      ? (state.unreadAuditCount > 99 ? '99+' : state.unreadAuditCount) + ' aktivitas baru'
      : 'Riwayat koreksi, batal & setoran';

    const body = [
      H.el('div', { className: 'menu-sheet-section-title', text: 'Filter Shift / Pekerja' }),
      H.el('div', { className: 'menu-worker-grid', role: 'group', 'aria-label': 'Filter pekerja' }, workerChips),
      H.el('div', { className: 'menu-sheet-section-title', text: 'Operasional & Pengaturan' }),
      H.el('div', { className: 'menu-sheet-list' }, [
        makeMenuSheetRow(
          'Laporan & Backup',
          'Rekap rentang tanggal, CSV & JSON',
          [['line', { x1: '6', y1: '20', x2: '6', y2: '12' }], ['line', { x1: '12', y1: '20', x2: '12', y2: '6' }], ['line', { x1: '18', y1: '20', x2: '18', y2: '14' }]],
          () => { closeModal(true); switchSection('report'); }
        ),
        makeMenuSheetRow(
          'Kelola Pekerja',
          'Atur nama, warna & status aktif',
          [['path', { d: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2' }], ['circle', { cx: '9', cy: '7', r: '4' }]],
          () => { closeModal(true); switchSection('workers'); }
        ),
        makeMenuSheetRow(
          'Kelola Menu & Harga',
          'Tambah, ubah & atur daftar produk',
          [['line', { x1: '8', y1: '6', x2: '21', y2: '6' }], ['line', { x1: '8', y1: '12', x2: '21', y2: '12' }], ['line', { x1: '8', y1: '18', x2: '21', y2: '18' }], ['line', { x1: '3', y1: '6', x2: '3.01', y2: '6' }], ['line', { x1: '3', y1: '12', x2: '3.01', y2: '12' }], ['line', { x1: '3', y1: '18', x2: '3.01', y2: '18' }]],
          () => {
            closeModal(true);
            if (global.ProductMenu && typeof global.ProductMenu.openManagerModal === 'function') {
              global.ProductMenu.openManagerModal();
            } else {
              showToast('Modul menu belum termuat.');
            }
          }
        ),
        makeMenuSheetRow(
          'Rekening Bank',
          'Atur bank & QRIS pembayaran',
          [['rect', { x: '2', y: '5', width: '20', height: '14', rx: '2' }], ['line', { x1: '2', y1: '10', x2: '22', y2: '10' }]],
          () => {
            closeModal(true);
            if (global.BKTransfer && typeof global.BKTransfer.openManageAccountsModal === 'function') {
              global.BKTransfer.openManageAccountsModal({
                client: state.client,
                isSuperAdmin: Boolean(state.me && state.me.role === 'super_admin'),
                onToast: showToast
              });
            } else {
              showToast('Modul rekening belum termuat.');
            }
          }
        ),
        makeMenuSheetRow(
          'Audit Aktivitas',
          auditSub,
          [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }], ['polyline', { points: '9 12 11 14 15 10' }]],
          () => {
            closeModal(true);
            state.auditActionFilter = 'all';
            state.auditPage = 0;
            switchSection('audit');
          }
        ),
        makeMenuSheetRow(
          'Edit Profil / Ganti Password',
          state.me ? state.me.full_name : 'Pengaturan akun',
          [['circle', { cx: '12', cy: '8', r: '4' }], ['path', { d: 'M4 20a8 8 0 0 1 16 0' }]],
          () => {
            closeModal(true);
            openManageProfileModal(state.me);
          }
        )
      ])
    ];

    openModal('Menu CEO', body, [logoutBtn]);
  }

  function switchSection(sec) {
    state.section = sec;
    dom.secDash.hidden = sec !== 'dash';
    if (dom.secTx) dom.secTx.hidden = sec !== 'tx';
    dom.secDebt.hidden = sec !== 'debt';
    dom.secReport.hidden = sec !== 'report';
    dom.secWorkers.hidden = sec !== 'workers';
    dom.secAudit.hidden = sec !== 'audit';

    if (dom.navDash) dom.navDash.classList.toggle('is-active', sec === 'dash');
    if (dom.navTx) dom.navTx.classList.toggle('is-active', sec === 'tx');
    if (dom.navDebt) dom.navDebt.classList.toggle('is-active', sec === 'debt');
    if (dom.navMenu) dom.navMenu.classList.toggle('is-active', sec === 'report' || sec === 'workers' || sec === 'audit');
    if (dom.navReport) dom.navReport.classList.toggle('is-active', sec === 'report');
    if (dom.navWorkers) dom.navWorkers.classList.toggle('is-active', sec === 'workers');
    if (dom.navAudit) dom.navAudit.classList.toggle('is-active', sec === 'audit');

    global.scrollTo({ top: 0, behavior: 'auto' });
    refreshCurrentSection();
  }

  function refreshCurrentSection() {
    loadOpenDebtBadge();
    if (state.section !== 'audit') {
      loadAuditBellBadge();
    }
    if (state.section === 'dash') {
      syncDashControls();
      loadDashSummary();
    } else if (state.section === 'tx') {
      syncDashControls();
      loadDashList();
    } else if (state.section === 'debt') {
      renderDebtChips();
      loadDebtSection();
    } else if (state.section === 'report') {
      dom.repStartInput.value = state.reportStart;
      dom.repEndInput.value = state.reportEnd;
      loadPeriodReport();
    } else if (state.section === 'workers') {
      loadWorkersSection();
    } else if (state.section === 'audit') {
      renderAuditBellBadge(0);
      renderAuditChips();
      loadAuditSection();
    }
  }

  // =========================================================================
  // 1. DASHBOARD & TRANSAKSI HARIAN
  // =========================================================================
  function renderDashTabs() {
    if (!dom.dashTabs) return;
    dom.dashTabs.replaceChildren();
    const makeTab = (id, label, dotColor) => {
      const btn = H.el('button', {
        type: 'button',
        className: 'worker-tab' + (state.dashWorkerTab === id ? ' is-active' : ''),
        'aria-pressed': String(state.dashWorkerTab === id),
        onClick: () => {
          if (state.dashWorkerTab === id) return;
          state.dashWorkerTab = id;
          state.dashPage = 0;
          if (id === 'all' && state.dashSubTab === 'items') {
            state.dashSubTab = 'transactions';
          }
          renderDashTabs();
          syncDashControls();
          loadDashSummary();
          loadDashList();
        }
      });
      if (dotColor) {
        btn.appendChild(H.el('span', { className: 'tab-dot', style: { backgroundColor: dotColor } }));
      }
      btn.appendChild(document.createTextNode(label));
      return btn;
    };

    dom.dashTabs.appendChild(makeTab('all', 'Semua', null));
    state.profiles
      .filter((p) => p.is_active === true)
      .forEach((p) => {
        const lbl = p.id === state.me.id ? p.full_name + ' (Saya)' : p.full_name;
        dom.dashTabs.appendChild(makeTab(p.id, lbl, A.safeBadgeColor(p.badge_color)));
      });
  }

  function syncDashControls() {
    if (dom.dashDateInput) {
      dom.dashDateInput.value = state.selectedDate;
      dom.dashDateInput.max = H.todayWib();
    }
    if (dom.dashNextDate) {
      dom.dashNextDate.disabled = state.selectedDate >= H.todayWib();
    }

    const isAll = state.dashWorkerTab === 'all';
    if (dom.dashSubtabTx) {
      dom.dashSubtabTx.classList.toggle('is-active', state.dashSubTab === 'transactions');
      dom.dashSubtabTx.setAttribute('aria-selected', String(state.dashSubTab === 'transactions'));
    }
    if (dom.dashSubtabItems) {
      dom.dashSubtabItems.classList.toggle('is-active', state.dashSubTab === 'items');
      dom.dashSubtabItems.setAttribute('aria-selected', String(state.dashSubTab === 'items'));
    }

    const showToolbar = state.dashSubTab === 'transactions';
    if (dom.dashToolbar) {
      dom.dashToolbar.hidden = !showToolbar;
      if (showToolbar) renderDashChips();
    }

    const fillBanner = (bannerEl) => {
      if (!bannerEl) return;
      if (!isAll) {
        const p = state.profilesById.get(state.dashWorkerTab);
        if (p) {
          bannerEl.hidden = false;
          bannerEl.replaceChildren(
            H.el('span', {
              className: 'view-banner-dot',
              style: { backgroundColor: A.safeBadgeColor(p.badge_color) }
            }),
            H.el('span', {
              className: 'banner-text',
              text: 'Filter: ' + p.full_name
            }),
            H.el('button', {
              type: 'button',
              className: 'banner-reset-btn',
              text: 'Semua',
              onClick: () => {
                state.dashWorkerTab = 'all';
                state.dashPage = 0;
                if (state.dashSubTab === 'items') state.dashSubTab = 'transactions';
                syncDashControls();
                if (state.section === 'dash') loadDashSummary();
                else if (state.section === 'tx') loadDashList();
              }
            })
          );
          return;
        }
      }
      bannerEl.hidden = true;
    };

    fillBanner(dom.dashBanner);
    fillBanner(dom.txBanner);

    if (dom.dashChartCard) {
      dom.dashChartCard.hidden = !isAll;
    }
    if (dom.dashTopMenuCard) {
      dom.dashTopMenuCard.hidden = !isAll;
    }
  }

  function renderDashChips() {
    dom.dashFilterChips.replaceChildren();
    [
      { id: 'all', label: 'Semua' },
      { id: 'unpaid', label: 'Belum Lunas' },
      { id: 'partial', label: 'Cicilan' },
      { id: 'paid', label: 'Lunas' },
      { id: 'cancelled', label: 'Batal' }
    ].forEach((opt) => {
      dom.dashFilterChips.appendChild(
        H.el('button', {
          type: 'button',
          className: 'chip' + (state.dashStatusFilter === opt.id ? ' is-active' : ''),
          text: opt.label,
          'aria-pressed': String(state.dashStatusFilter === opt.id),
          onClick: () => {
            state.dashStatusFilter = opt.id;
            state.dashPage = 0;
            renderDashChips();
            loadDashList();
          }
        })
      );
    });
  }

  function makeEyeButton(onToggle) {
    return H.el('button', {
      type: 'button',
      className: 'sc-eye-btn',
      'aria-label': state.hideAmounts ? 'Tampilkan nominal' : 'Sembunyikan nominal',
      'aria-pressed': String(state.hideAmounts),
      style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', padding: '0' },
      onClick: () => {
        state.hideAmounts = !state.hideAmounts;
        H.safeStorageSet(HIDE_KEY, state.hideAmounts ? '1' : '0');
        onToggle();
      }
    }, [makeEyeSvg(state.hideAmounts)]);
    function makeEyeSvg(isHidden) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const paths = isHidden
      ? [
          ['path', { d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94' }],
          ['path', { d: 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' }],
          ['path', { d: 'M14.12 14.12a3 3 0 1 1-4.24-4.24' }],
          ['line', { x1: '1', y1: '1', x2: '23', y2: '23' }]
        ]
      : [
          ['path', { d: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z' }],
          ['circle', { cx: '12', cy: '12', r: '3' }]
        ];
    for (const [tag, attrs] of paths) {
      const el = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.appendChild(el);
    }
    return svg;
  }
    
  }

  function renderAdminSummaryCard(data) {
    state.lastDashSummary = { mode: 'admin', data };
    dom.dashSummaryCard.className = 'summary-card';

    const cancelledNote =
      Number(data.cancelled_count_today || 0) > 0
        ? ' · ' + data.cancelled_count_today + ' dibatalkan'
        : '';

    const nodes = [
      H.el('div', { className: 'sc-top sc-top-has-date' }, [
        H.el('span', { className: 'sc-label', text: 'OMZET HARIAN' }),
        buildCardDatePill(data.date),
        makeEyeButton(() => renderAdminSummaryCard(data))
      ]),
      H.el('div', { className: 'sc-amount', text: displayMoney(data.sales_today) }),
      H.el('div', {
        className: 'sc-sub',
        text: Number(data.tx_count_today || 0) + ' transaksi aktif' + cancelledNote + ' (WIB)'
      }),
      H.el('div', { className: 'sc-stats' }, [
        H.el('div', { className: 'sc-stat' }, [
          H.el('span', { className: 'sc-stat-label', text: 'Uang Diterima Hari Ini' }),
          H.el('span', { className: 'sc-stat-val', text: displayMoney(data.cash_received_today) })
        ]),
        H.el('div', { className: 'sc-stat-sep', 'aria-hidden': 'true' }),
        H.el('div', { className: 'sc-stat' }, [
          H.el('span', { className: 'sc-stat-label', text: 'Piutang Nota Hari Ini' }),
          H.el('span', { className: 'sc-stat-val', text: displayMoney(data.receivable_today) })
        ])
      ]),
      buildMethodBreakdownNode(state.lastMethodBreakdown),
      state.lastUnremitted && state.lastUnremitted.ok && global.BKDeposit
        ? global.BKDeposit.buildSummaryBar({
            client: state.client,
            isAdmin: true,
            isMe: false,
            isAll: true,
            summary: state.lastUnremitted,
            workerInfo: null,
            workerId: 'all',
            labelName: 'Semua',
            fmtMoney: displayMoney,
            getProfileName: getUserName,
            onAfterSave: loadDashSummary,
            onToast: showToast
          })
        : null
    ];


    dom.dashSummaryCard.replaceChildren(...nodes.filter(Boolean));
    render7DayChart(Array.isArray(data.last_7_days) ? data.last_7_days : [], data.date);
  }

  function renderWorkerTabSummaryCard(data) {
    state.lastDashSummary = { mode: 'worker', data };
    const theme = H.cardThemeClass(A.safeBadgeColor(data.badge_color));
    dom.dashSummaryCard.className = 'summary-card' + (theme ? ' ' + theme : '');

    const nodes = [
      H.el('div', { className: 'sc-top sc-top-has-date' }, [
        H.el('span', { className: 'sc-label', text: String(data.worker_name).toUpperCase() }),
        buildCardDatePill(data.date),
        makeEyeButton(() => renderWorkerTabSummaryCard(data))
      ]),
      H.el('div', { className: 'sc-amount', text: displayMoney(data.sales_total) }),
      H.el('div', {
        className: 'sc-sub',
        text: Number(data.tx_count || 0) + ' transaksi aktif dicatat (tidak termasuk batal)'
      }),
      H.el('div', { className: 'sc-stats' }, [
        H.el('div', { className: 'sc-stat' }, [
          H.el('span', { className: 'sc-stat-label', text: 'Total Uang Masuk' }),
          H.el('span', { className: 'sc-stat-val', text: displayMoney(data.cash_received_total) })
        ]),
        H.el('div', { className: 'sc-stat-sep', 'aria-hidden': 'true' }),
        H.el('div', { className: 'sc-stat' }, [
          H.el('span', { className: 'sc-stat-label', text: 'Piutang Hari Ini' }),
          H.el('span', { className: 'sc-stat-val', text: displayMoney(data.receivable_day) })
        ])
      ]),
      buildMethodBreakdownNode(state.lastMethodBreakdown),
      state.lastUnremitted && state.lastUnremitted.ok && state.lastUnremitted.byWorker[state.dashWorkerTab] && global.BKDeposit
        ? global.BKDeposit.buildSummaryBar({
            client: state.client,
            isAdmin: true,
            isMe: false,
            isAll: false,
            summary: state.lastUnremitted,
            workerInfo: state.lastUnremitted.byWorker[state.dashWorkerTab],
            workerId: state.dashWorkerTab,
            labelName: state.lastUnremitted.byWorker[state.dashWorkerTab].full_name,
            fmtMoney: displayMoney,
            getProfileName: getUserName,
            onAfterSave: loadDashSummary,
            onToast: showToast
          })
        : null
    ];

    if (Number(data.cash_from_other_notes || 0) > 0 && Array.isArray(data.cross_worker_breakdown)) {
      const parts = data.cross_worker_breakdown.map(
        (b) => b.creator_name + ': ' + displayMoney(b.amount)
      );
      nodes.push(
        H.el('div', {
          className: 'sc-cross-note',
          text: 'Termasuk terima bayar catatan rekan (' + parts.join(', ') + ').'
        })
      );
    }

    dom.dashSummaryCard.replaceChildren(...nodes.filter(Boolean));
  }

  const chartQtyCache = new Map();
  let chartTipToken = 0;

  async function fetchDayCups(dateStr) {
    if (chartQtyCache.has(dateStr)) {
      return chartQtyCache.get(dateStr);
    }

    const workers = state.profilesById
      ? Array.from(state.profilesById.values()).filter((w) => w && w.id)
      : [];

    if (workers.length === 0) {
      return { ok: false, errorMessage: 'Daftar akun pekerja belum siap. Muat ulang halaman.' };
    }

    const results = await Promise.all(
      workers.map((w) =>
        state.client.rpc('get_worker_items_summary', {
          p_date: dateStr,
          p_worker_id: w.id
        })
      )
    );

    const byProduct = new Map();
    let totalQty = 0;
    let totalSubtotal = 0;

    for (let i = 0; i < results.length; i += 1) {
      const res = results[i];
      if (!res || res.error) {
        const mapped = H.mapRpcError(res ? res.error : null);
        if (mapped && mapped.isAuth) {
          return { ok: false, isAuth: true, errorMessage: mapped.message };
        }
        return {
          ok: false,
          errorMessage: (mapped && mapped.message) ? mapped.message : 'Gagal memuat jumlah gelas.'
        };
      }

      const rows = Array.isArray(res.data) ? res.data : [];
      rows.forEach((it) => {
        const qty = Number(it.total_qty || 0);
        const sub = Number(it.total_subtotal || 0);
        const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
        const safeSub = Number.isFinite(sub) && sub > 0 ? sub : 0;
        totalQty += safeQty;
        totalSubtotal += safeSub;

        const name = String(it.product_name || 'Menu').trim() || 'Menu';
        const key = name.toLowerCase();
        const prev = byProduct.get(key);
        if (prev) {
          prev.qty += safeQty;
          prev.subtotal += safeSub;
        } else {
          byProduct.set(key, { name, qty: safeQty, subtotal: safeSub });
        }
      });
    }

    const items = Array.from(byProduct.values()).sort((a, b) => {
      if (b.qty !== a.qty) return b.qty - a.qty;
      return a.name.localeCompare(b.name, 'id');
    });

    const payload = {
      ok: true,
      totalQty,
      totalSubtotal,
      workerCount: workers.length,
      items
    };
    chartQtyCache.set(dateStr, payload);
    return payload;
  }

  function render7DayChart(days, endDate) {
    chartQtyCache.clear();
    chartTipToken += 1;

    dom.dashChartCard.replaceChildren();
    if (!Array.isArray(days) || days.length === 0) {
      dom.dashChartCard.appendChild(
        H.el('div', { className: 'chart-title', text: 'Grafik 7 Hari Terakhir' })
      );
      dom.dashChartCard.appendChild(
        H.el('p', { className: 'chart-sub', text: 'Belum ada data grafik.' })
      );
      return;
    }

    const maxVal = days.reduce(
      (acc, d) => Math.max(acc, Number(d.sales_total || 0), Number(d.cash_received || 0)),
      0
    );

    const startLabel = shortDayLabel(days[0].date);
    const endLabel = shortDayLabel(endDate || days[days.length - 1].date);

    dom.dashChartCard.appendChild(
      H.el('div', { className: 'chart-head' }, [
        H.el('div', {}, [
          H.el('div', { className: 'chart-title', text: 'Tren 7 Hari Terakhir' }),
          H.el('div', { className: 'chart-sub', text: startLabel + ' – ' + endLabel })
        ])
      ])
    );

    dom.dashChartCard.appendChild(
      H.el('div', { className: 'chart-legend' }, [
        H.el('span', { className: 'legend-item' }, [
          H.el('span', { className: 'legend-swatch sales', 'aria-hidden': 'true' }),
          document.createTextNode('Penjualan')
        ]),
        H.el('span', { className: 'legend-item' }, [
          H.el('span', { className: 'legend-swatch cash', 'aria-hidden': 'true' }),
          document.createTextNode('Uang Diterima')
        ])
      ])
    );

    if (maxVal === 0) {
      dom.dashChartCard.appendChild(
        H.el('p', {
          className: 'hint-text',
          text: 'Belum ada penjualan maupun pembayaran pada rentang 7 hari ini.'
        })
      );
      return;
    }

    const chartEl = H.el('div', {
      className: 'bar-chart',
      role: 'group',
      'aria-label': 'Grafik batang penjualan dan uang diterima 7 hari terakhir'
    });
    const tipBox = H.el('div', {
      className: 'chart-tip',
      role: 'status',
      'aria-live': 'polite'
    }, [
      H.el('span', {
        className: 'chart-tip-hint',
        text: ''
      })
    ]);

    const barButtons = [];
    let selectedKey = null;

    function resetTip() {
      chartTipToken += 1;
      selectedKey = null;
      barButtons.forEach((b) => {
        b.classList.remove('is-selected');
        b.setAttribute('aria-pressed', 'false');
      });
      tipBox.classList.remove('is-open');
      tipBox.replaceChildren(
        H.el('span', {
          className: 'chart-tip-hint',
          text: ''
        })
      );
    }

    async function selectDay(d, btn, forceReload) {
      const dateKey = String(d.date || '');
      if (!forceReload && selectedKey === dateKey) {
        resetTip();
        return;
      }

      const myToken = ++chartTipToken;
      selectedKey = dateKey;
      barButtons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-pressed', String(active));
      });

      const sVal = Number(d.sales_total || 0);
      const cVal = Number(d.cash_received || 0);

      const closeBtn = H.el('button', {
        type: 'button',
        className: 'chart-tip-close',
        'aria-label': 'Tutup rincian hari ini',
        text: '×'
      });
      closeBtn.addEventListener('click', resetTip);

      const qtySlot = H.el('div', {
        className: 'chart-tip-qty',
        text: sVal > 0 ? 'Menghitung gelas terjual...' : '0 gelas terjual'
      });
      const extraSlot = H.el('div', { className: 'chart-tip-extra' });

      tipBox.classList.add('is-open');
      tipBox.replaceChildren(
        H.el('div', { className: 'chart-tip-head' }, [
          H.el('span', { className: 'chart-tip-date', text: H.formatDateLabelWib(dateKey) }),
          closeBtn
        ]),
        qtySlot,
        H.el('div', { className: 'chart-tip-stats' }, [
          H.el('span', { text: 'Penjualan: ' + H.formatRupiah(sVal) }),
          H.el('span', { text: 'Uang Diterima: ' + H.formatRupiah(cVal) })
        ]),
        extraSlot
      );

      if (sVal <= 0) return;

      try {
        const info = await fetchDayCups(dateKey);
        if (myToken !== chartTipToken || !tipBox.isConnected) return;

        if (!info.ok) {
          if (info.isAuth) {
            global.location.replace('../index.html?reason=inactive');
            return;
          }
          qtySlot.classList.add('is-err');
          qtySlot.textContent = info.errorMessage || 'Gagal memuat jumlah gelas.';
          const retryBtn = H.el('button', {
            type: 'button',
            className: 'chart-tip-retry',
            text: 'Coba lagi'
          });
          retryBtn.addEventListener('click', () => selectDay(d, btn, true));
          extraSlot.replaceChildren(retryBtn);
          return;
        }

        qtySlot.classList.remove('is-err');
        qtySlot.textContent = info.totalQty + ' gelas terjual';

        const extraNodes = [];
        if (info.items.length > 0) {
          const listEl = H.el('div', { className: 'chart-tip-items' });
          info.items.forEach((it) => {
            listEl.appendChild(
              H.el('div', { className: 'chart-tip-item' }, [
                H.el('span', { className: 'chart-tip-item-name', text: it.name }),
                H.el('span', { className: 'chart-tip-item-qty', text: it.qty + ' gelas' })
              ])
            );
          });
          extraNodes.push(listEl);
        }

        if (info.totalSubtotal !== sVal) {
          extraNodes.push(
            H.el('div', {
              className: 'chart-tip-note',
              text: 'Subtotal dari ' + info.workerCount + ' akun: ' + H.formatRupiah(info.totalSubtotal)
            })
          );
        }
        extraSlot.replaceChildren(...extraNodes);
      } catch (_err) {
        if (myToken !== chartTipToken || !tipBox.isConnected) return;
        qtySlot.classList.add('is-err');
        qtySlot.textContent = 'Koneksi terputus saat memuat jumlah gelas.';
        const retryBtn = H.el('button', {
          type: 'button',
          className: 'chart-tip-retry',
          text: 'Coba lagi'
        });
        retryBtn.addEventListener('click', () => selectDay(d, btn, true));
        extraSlot.replaceChildren(retryBtn);
      }
    }

    days.forEach((d) => {
      const sVal = Number(d.sales_total || 0);
      const cVal = Number(d.cash_received || 0);
      const sPct = sVal > 0 ? Math.max(4, Math.round((sVal / maxVal) * 100)) : 2;
      const cPct = cVal > 0 ? Math.max(4, Math.round((cVal / maxVal) * 100)) : 2;

      const btn = H.el('button', {
        type: 'button',
        className: 'bar-group',
        'aria-pressed': 'false',
        'aria-label':
          H.formatDateLabelWib(d.date) +
          ', Penjualan ' + H.formatRupiah(sVal) +
          ', Uang Diterima ' + H.formatRupiah(cVal) +
          '. Ketuk untuk lihat jumlah gelas.',
        title:
          H.formatDateLabelWib(d.date) +
          ' — Penjualan: ' + H.formatRupiah(sVal) +
          ', Uang Diterima: ' + H.formatRupiah(cVal)
      }, [
        H.el('span', { className: 'bar-pair' }, [
          H.el('span', {
            className: 'bar-col sales',
            style: { height: sPct + '%', opacity: sVal > 0 ? '1' : '0.2' }
          }),
          H.el('span', {
            className: 'bar-col cash',
            style: { height: cPct + '%', opacity: cVal > 0 ? '1' : '0.2' }
          })
        ]),
        H.el('span', { className: 'bar-label', text: shortDayLabel(d.date) })
      ]);

      btn.addEventListener('click', () => selectDay(d, btn, false));
      barButtons.push(btn);
      chartEl.appendChild(btn);
    });

    dom.dashChartCard.appendChild(chartEl);
    dom.dashChartCard.appendChild(tipBox);

    const tbody = H.el('tbody');
    days.slice().reverse().forEach((d) => {
      tbody.appendChild(
        H.el('tr', {}, [
          H.el('td', { text: H.formatDateLabelWib(d.date) }),
          H.el('td', { className: 'num', text: H.formatRupiah(d.sales_total || 0) }),
          H.el('td', { className: 'num', text: H.formatRupiah(d.cash_received || 0) })
        ])
      );
    });

    dom.dashChartCard.appendChild(
      H.el('details', { className: 'chart-details' }, [
        H.el('summary', { text: 'Lihat rincian angka 7 hari' }),
        H.el('div', { className: 'data-table-wrap' }, [
          H.el('table', { className: 'data-table' }, [
            H.el('thead', {}, [
              H.el('tr', {}, [
                H.el('th', { text: 'Tanggal' }),
                H.el('th', { className: 'num', text: 'Penjualan' }),
                H.el('th', { className: 'num', text: 'Uang Masuk' })
              ])
            ]),
            tbody
          ])
        ])
      ])
    );
  }

  function renderSummaryLoading(cardEl, label, themeClass) {
    cardEl.className = 'summary-card' + (themeClass ? ' ' + themeClass : '');
    const isDashCard = cardEl === dom.dashSummaryCard;
    cardEl.replaceChildren(
      H.el('div', { className: isDashCard ? 'sc-top sc-top-has-date' : 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: label }),
        isDashCard ? buildCardDatePill(state.selectedDate) : null
      ].filter(Boolean)),
      H.el('div', { className: 'sc-amount', text: 'Memuat...' }),
      H.el('div', { className: 'sc-sub', text: 'Mengambil angka dari server Supabase' })
    );
  }

  function renderSummaryError(cardEl, label, message, themeClass, retryFn) {
    cardEl.className = 'summary-card' + (themeClass ? ' ' + themeClass : '');
    const isDashCard = cardEl === dom.dashSummaryCard;
    cardEl.replaceChildren(
      H.el('div', { className: isDashCard ? 'sc-top sc-top-has-date' : 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: label }),
        isDashCard ? buildCardDatePill(state.selectedDate) : null
      ].filter(Boolean)),
      H.el('div', { className: 'sc-error-row' }, [
        H.el('div', { className: 'sc-sub', style: { marginBottom: '0' }, text: message }),
        H.el('button', { type: 'button', className: 'sc-retry-btn', text: 'Coba lagi', onClick: retryFn })
      ])
    );
  }


  async function fetchPaymentMethodBreakdown(client, dateStr, workerId) {
    try {
      const bounds = H.wibDayBounds(dateStr);
      let q = client
        .from('transaction_payments')
        .select('amount, payment_method')
        .eq('status', 'valid')
        .gte('received_at', bounds.start)
        .lt('received_at', bounds.end);
      if (workerId && workerId !== 'all') {
        q = q.eq('received_by', workerId);
      }
      const { data, error } = await q;
      if (error || !Array.isArray(data)) {
        return { cash: 0, qris: 0, transfer: 0, ok: false };
      }
      const res = { cash: 0, qris: 0, transfer: 0, ok: true };
      data.forEach((p) => {
        const amt = Number(p.amount || 0);
        const m = String(p.payment_method || 'cash').toLowerCase();
        if (m === 'qris') res.qris += amt;
        else if (m === 'transfer') res.transfer += amt;
        else res.cash += amt;
      });
      return res;
    } catch (_e) {
      return { cash: 0, qris: 0, transfer: 0, ok: false };
    }
  }


  async function fetchUnremittedCash(client) {
    if (global.BKDeposit && typeof global.BKDeposit.fetchSummary === 'function') {
      return global.BKDeposit.fetchSummary(client);
    }
    return { ok: false, total: 0, pendingCount: 0, list: [], byWorker: {} };
  }

  // Modul setor & verifikasi ajuan kini dikelola di assets/js/deposit-flow.js (window.BKDeposit)

  function buildMethodBreakdownNode(mb) {
    if (!mb || !mb.ok) return null;
    const items = [
      { label: 'Uang Laci', val: displayMoney(mb.cash) },
      { label: 'QRIS', val: displayMoney(mb.qris) },
      { label: 'Transfer', val: displayMoney(mb.transfer) }
    ];
    return H.el('div', {
      style: {
        display: 'grid',
        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
        gap: '6px',
        marginTop: '8px',
        padding: '8px 10px',
        borderRadius: '12px',
        background: 'rgba(255, 255, 255, 0.10)',
        border: '1px solid rgba(255, 255, 255, 0.14)'
      }
    }, items.map((it, idx) =>
      H.el('div', {
        style: {
          minWidth: '0',
          paddingLeft: idx > 0 ? '8px' : '0',
          borderLeft: idx > 0 ? '1px solid rgba(255, 255, 255, 0.18)' : 'none'
        }
      }, [
        H.el('div', {
          text: it.label,
          style: { fontSize: '11px', opacity: '0.8', lineHeight: '1.2', marginBottom: '2px' }
        }),
        H.el('div', {
          text: it.val,
          style: { fontSize: '13px', fontWeight: '700', lineHeight: '1.25', whiteSpace: 'nowrap' }
        })
      ])
    ));
  }


  let topMenuToken = 0;

  async function loadDashTopMenu(dateStr) {
    if (!dom.dashTopMenuCard) return;
    const myToken = ++topMenuToken;
    const targetDate = String(dateStr || state.selectedDate || H.todayWib());

    dom.dashTopMenuCard.replaceChildren(
      H.el('div', { className: 'chart-title', text: 'Menu Terlaris Hari Ini' }),
      H.el('p', { className: 'chart-sub', text: 'Memuat gabungan semua barista...' })
    );

    try {
      const startDt = new Date(targetDate + 'T00:00:00+07:00');
      const endDt = new Date(startDt.getTime() + 86400000);
      const startIso = startDt.toISOString();
      const endIso = endDt.toISOString();
      const { data: txs, error: txErr } = await state.client
        .from('transactions')
        .select('id')
        .neq('payment_status', 'cancelled')
        .gte('created_at', startIso)
        .lt('created_at', endIso);

      if (txErr) throw txErr;
      if (myToken !== topMenuToken) return;

      const ids = (txs || []).map((t) => t.id);
      if (ids.length === 0) {
        dom.dashTopMenuCard.replaceChildren(
          H.el('div', { className: 'chart-head' }, [
            H.el('div', {}, [
              H.el('div', { className: 'chart-title', text: 'Menu Terlaris Hari Ini' }),
              H.el('div', { className: 'chart-sub', text: 'Gabungan semua barista' })
            ])
          ]),
          H.el('p', { className: 'hint-text', text: 'Belum ada transaksi aktif pada tanggal ini.' })
        );
        return;
      }

      const map = new Map();
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const { data: items, error: itErr } = await state.client
          .from('transaction_items')
          .select('product_name, quantity, unit_price, subtotal')
          .in('transaction_id', batch);
        if (itErr) throw itErr;
        if (myToken !== topMenuToken) return;

        for (const it of items || []) {
          const name = String(it.product_name || 'Menu').trim() || 'Menu';
          const key = name.toLowerCase();
          const qty = Number(it.quantity || 0);
          const sub = Number(it.subtotal != null ? it.subtotal : qty * Number(it.unit_price || 0));
          const prev = map.get(key) || { name, qty: 0, total: 0 };
          prev.qty += qty;
          prev.total += sub;
          map.set(key, prev);
        }
      }

      const topList = Array.from(map.values())
        .sort((a, b) => (b.qty - a.qty) || (b.total - a.total) || a.name.localeCompare(b.name))
        .slice(0, 5);

      const frag = document.createDocumentFragment();
      frag.appendChild(
        H.el('div', { className: 'chart-head' }, [
          H.el('div', {}, [
            H.el('div', { className: 'chart-title', text: 'Menu Terlaris Hari Ini' }),
            H.el('div', { className: 'chart-sub', text: 'Top 5 gabungan semua barista' })
          ])
        ])
      );

      if (topList.length === 0) {
        frag.appendChild(
          H.el('p', { className: 'hint-text', text: 'Belum ada item terjual pada tanggal ini.' })
        );
      } else {
        const ul = H.el('ul', { className: 'top-menu-list' });
        topList.forEach((m, idx) => {
          ul.appendChild(
            H.el('li', { className: 'top-menu-row' }, [
              H.el('div', { className: 'top-menu-left' }, [
                H.el('span', { className: 'top-menu-rank', text: String(idx + 1) }),
                H.el('span', { className: 'top-menu-name', text: m.name })
              ]),
              H.el('div', { className: 'top-menu-right' }, [
                H.el('div', { className: 'top-menu-qty', text: m.qty + ' cup' }),
                H.el('div', { className: 'top-menu-sum', text: H.formatRupiah(m.total) })
              ])
            ])
          );
        });
        frag.appendChild(ul);
      }

      dom.dashTopMenuCard.replaceChildren(frag);
    } catch (err) {
      if (myToken !== topMenuToken) return;
      dom.dashTopMenuCard.replaceChildren(
        H.el('div', { className: 'chart-title', text: 'Menu Terlaris Hari Ini' }),
        H.el('p', { className: 'chart-sub', text: 'Gagal memuat menu terlaris.' })
      );
    }
  }

  async function loadDashSummary() {
    const token = ++state.dashSummaryToken;
    const isAll = state.dashWorkerTab === 'all';

    if (isAll) {
      renderSummaryLoading(dom.dashSummaryCard, 'OMZET HARIAN', '');
      loadDashTopMenu(state.selectedDate);
      dom.dashChartCard.replaceChildren(
        H.el('div', { className: 'chart-title', text: 'Tren 7 Hari Terakhir' }),
        H.el('p', { className: 'chart-sub', text: 'Memuat grafik...' })
      );
      try {
        const { data, error } = await state.client.rpc('get_admin_dashboard_summary', {
          p_date: state.selectedDate
        });
        if (token !== state.dashSummaryToken) return;
        if (error) {
          const mapped = H.mapRpcError(error);
          if (mapped.isAuth) {
            global.location.replace('../index.html?reason=inactive');
            return;
          }
          renderSummaryError(dom.dashSummaryCard, 'OMZET HARIAN', mapped.message, '', loadDashSummary);
          dom.dashChartCard.replaceChildren(
            H.el('div', { className: 'chart-title', text: 'Tren 7 Hari Terakhir' }),
            H.el('p', { className: 'chart-sub', text: 'Gagal memuat grafik.' })
          );
          return;
        }
        updateDebtNavBadge(data.unpaid_count_all_time);
        state.lastMethodBreakdown = await fetchPaymentMethodBreakdown(state.client, state.selectedDate, 'all');
        state.lastUnremitted = await fetchUnremittedCash(state.client);
        if (token !== state.dashSummaryToken) return;
        renderAdminSummaryCard(data);
      } catch (_err) {
        if (token !== state.dashSummaryToken) return;
        renderSummaryError(
          dom.dashSummaryCard,
          'OMZET HARIAN',
          'Koneksi terputus saat memuat ringkasan.',
          '',
          loadDashSummary
        );
      }
      return;
    }

    const target = state.profilesById.get(state.dashWorkerTab);
    if (!target) return;
    const theme = H.cardThemeClass(A.safeBadgeColor(target.badge_color));
    renderSummaryLoading(dom.dashSummaryCard, target.full_name.toUpperCase(), theme);
    try {
      const { data, error } = await state.client.rpc('get_worker_day_summary', {
        p_date: state.selectedDate,
        p_worker_id: target.id
      });
      if (token !== state.dashSummaryToken) return;
      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        renderSummaryError(dom.dashSummaryCard, target.full_name.toUpperCase(), mapped.message, theme, loadDashSummary);
        return;
      }
      state.lastMethodBreakdown = await fetchPaymentMethodBreakdown(state.client, state.selectedDate, target.id);
      state.lastUnremitted = await fetchUnremittedCash(state.client);
      if (token !== state.dashSummaryToken) return;
      renderWorkerTabSummaryCard(data);
    } catch (_err) {
      if (token !== state.dashSummaryToken) return;
      renderSummaryError(
        dom.dashSummaryCard,
        target.full_name.toUpperCase(),
        'Koneksi terputus saat memuat ringkasan pekerja.',
        theme,
        loadDashSummary
      );
    }
  }

  function renderEmptyOrError(container, pagerEl, title, desc, retryFn, extraNode) {
    const children = [
      H.el('div', { className: 'card-title', text: title }),
      H.el('p', { className: 'card-desc', text: desc })
    ];
    if (retryFn) {
      children.push(
        H.el('button', { type: 'button', className: 'btn-secondary btn-compact', text: 'Coba lagi', onClick: retryFn })
      );
    }
    if (extraNode) children.push(extraNode);
    container.replaceChildren(H.el('div', { className: 'card state-card' }, children));
    if (pagerEl) pagerEl.hidden = true;
  }

  function createMethodSelector(initialMethod, onChange) {
    const options = [
      { id: 'cash', label: 'Tunai' },
      { id: 'qris', label: 'QRIS' }
    ];
    let selected = options.some((o) => o.id === initialMethod) ? initialMethod : 'cash';
    const buttons = [];
    const wrap = H.el('div', { className: 'pay-method-row', role: 'group', 'aria-label': 'Metode pembayaran' });

    function sync() {
      buttons.forEach((b) => {
        const active = b.dataset.method === selected;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    }

    options.forEach((opt) => {
      const btn = H.el('button', {
        type: 'button',
        className: 'pay-method-btn',
        dataset: { method: opt.id },
        text: opt.label,
        onClick: () => {
          if (btn.disabled) return;
          selected = opt.id;
          sync();
          if (typeof onChange === 'function') onChange(selected);
        }
      });
      buttons.push(btn);
      wrap.appendChild(btn);
    });

    sync();
    return {
      node: wrap,
      getValue: () => selected,
      setDisabled: (flag) => {
        buttons.forEach((b) => { b.disabled = Boolean(flag); });
      }
    };
  }

  async function fetchPayMetaByTx(rows) {
    const metaMap = new Map();
    if (!Array.isArray(rows) || rows.length === 0) return metaMap;
    const creatorByTx = new Map();
    const ids = [];
    rows.forEach((tx) => {
      if (tx && tx.id) {
        ids.push(tx.id);
        creatorByTx.set(tx.id, tx.created_by);
      }
    });
    if (ids.length === 0) return metaMap;
    try {
      const { data, error } = await state.client
        .from('transaction_payments')
        .select('transaction_id, received_by, payment_method')
        .in('transaction_id', ids)
        .eq('status', 'valid');
      if (error || !Array.isArray(data)) return metaMap;
      data.forEach((p) => {
        let entry = metaMap.get(p.transaction_id);
        if (!entry) {
          entry = { methods: new Set(), crossShift: false, viaOwner: false };
          metaMap.set(p.transaction_id, entry);
        }
        entry.methods.add(p.payment_method || 'cash');
        const creator = creatorByTx.get(p.transaction_id);
        if (p.received_by && creator && p.received_by !== creator) {
          const recProf = state.profilesById.get(p.received_by);
          if (recProf && recProf.role === 'super_admin') {
            entry.viaOwner = true;
          } else {
            entry.crossShift = true;
          }
        }
      });
    } catch (_err) {
      // Badge tambahan bersifat opsional agar daftar utama tetap tampil
    }
    return metaMap;
  }

  function buildTxCard(tx, showDate, payMeta) {
    const color = getUserColor(tx.created_by);
    const creator = getUserName(tx.created_by);
    const st = H.statusInfo(tx.payment_status);

    const bottom = [H.el('span', { className: 'tx-meta', text: tx.transaction_number })];
    if (tx.payment_status === 'unpaid' || tx.payment_status === 'partial') {
      bottom.push(
        H.el('span', { className: 'tx-remaining', text: 'Sisa ' + H.formatRupiah(tx.remaining_amount) })
      );
    }

    const isDebt = tx.payment_status === 'unpaid' || tx.payment_status === 'partial';
    const ageDays = isDebt ? H.debtAgeDaysWib(tx.created_at) : 0;
    const isOverdue = isDebt && ageDays >= 30;
    const paidByProf = tx.paid_by ? state.profilesById.get(tx.paid_by) : null;
    const isViaOwner = Boolean(
      (payMeta && payMeta.viaOwner) ||
      (tx.paid_by && tx.paid_by !== tx.created_by && paidByProf && paidByProf.role === 'super_admin')
    );
    const isCrossShift = Boolean(
      (payMeta && payMeta.crossShift) ||
      (tx.paid_by && tx.paid_by !== tx.created_by && !(paidByProf && paidByProf.role === 'super_admin'))
    );
    const pills = [];
    if (isViaOwner) {
      pills.push(H.el('span', { className: 'meta-pill meta-pill--owner', text: 'Via Owner' }));
    }
    if (isCrossShift) {
      pills.push(H.el('span', { className: 'meta-pill meta-pill--cross', text: 'Lintas shift' }));
    }
    if (payMeta && payMeta.methods.size > 0) {
      payMeta.methods.forEach((m) => {
        pills.push(H.el('span', { className: 'meta-pill meta-pill--method', text: H.paymentMethodLabel(m) }));
      });
    }
    if (isOverdue) {
      pills.push(H.el('span', { className: 'meta-pill meta-pill--overdue', text: 'Piutang ' + ageDays + ' hari' }));
    }

    const bodyNodes = [
      H.el('div', { className: 'tx-card-top' }, [
        H.el('div', { className: 'tx-buyer', text: tx.buyer_name }),
        H.el('div', {
          className: 'tx-amount' + (tx.payment_status === 'cancelled' ? ' is-cancelled' : ''),
          text: H.formatRupiah(tx.total_amount)
        })
      ]),
      H.el('div', { className: 'tx-meta-row' }, [
        H.el('span', { className: 'tx-meta' }, [
          H.el('span', { className: 'worker-tag' }, [
            H.el('span', { className: 'worker-tag-dot', style: { backgroundColor: color } }),
            document.createTextNode(creator)
          ]),
          document.createTextNode('· ' + (showDate ? H.formatDateTimeWib(tx.created_at) : H.formatTimeWib(tx.created_at)))
        ]),
        H.el('span', { className: 'status-badge ' + st.cls, text: st.label })
      ]),
      H.el('div', { className: 'tx-meta-row' }, bottom)
    ];
    if (pills.length > 0) {
      bodyNodes.push(H.el('div', { className: 'tx-pills-row' }, pills));
    }

    return H.el(
      'button',
      {
        type: 'button',
        className: 'tx-card' + (isOverdue ? ' tx-card--overdue' : ''),
        style: { borderLeftColor: color },
        onClick: () => openDetailModal(tx.id)
      },
      bodyNodes
    );
  }

  let _dashObserver = null;
  let _debtObserver = null;
  let _auditObserver = null;
  function ensureInfiniteScrollStyle() {
    if (document.getElementById('infinite-scroll-style')) return;
    const st = document.createElement('style');
    st.id = 'infinite-scroll-style';
    st.textContent = `
      .infinite-sentinel {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 18px 0 24px;
      }
      .infinite-spinner {
        width: 24px;
        height: 24px;
        border: 3px solid rgba(48, 44, 128, 0.16);
        border-top-color: #302C80;
        border-radius: 50%;
        animation: infSpin 0.75s linear infinite;
      }
      @keyframes infSpin {
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(st);
  }

  function observeAdminSentinel(type, el) {
    if (!('IntersectionObserver' in window)) return;
    if (type === 'dash') {
      if (_dashObserver) _dashObserver.disconnect();
      _dashObserver = new IntersectionObserver((entries) => {
        if (!entries[0] || !entries[0].isIntersecting) return;
        if (state.dashLoadingMore || !state.dashHasNext) return;
        state.dashLoadingMore = true;
        state.dashPage += 1;
        setTimeout(() => { loadDashList(); }, 400);
      }, { rootMargin: '20px' });
      _dashObserver.observe(el);
    } else if (type === 'audit') {
      if (_auditObserver) _auditObserver.disconnect();
      _auditObserver = new IntersectionObserver((entries) => {
        if (!entries[0] || !entries[0].isIntersecting) return;
        if (state.auditLoadingMore || !state.auditHasNext) return;
        state.auditLoadingMore = true;
        state.auditPage += 1;
        setTimeout(() => { loadAuditSection(); }, 400);
      }, { rootMargin: '20px' });
      _auditObserver.observe(el);
    } else if (type === 'debt') {
      if (_debtObserver) _debtObserver.disconnect();
      _debtObserver = new IntersectionObserver((entries) => {
        if (!entries[0] || !entries[0].isIntersecting) return;
        if (state.debtLoadingMore || !state.debtHasNext) return;
        state.debtLoadingMore = true;
        state.debtPage += 1;
        setTimeout(() => { loadDebtSection(); }, 400);
      }, { rootMargin: '20px' });
      _debtObserver.observe(el);
    }
  }

  async function loadDashList() {
    const token = ++state.dashListToken;

    if (state.dashSubTab === 'items') {
      if (state.dashWorkerTab === 'all') {
        const jumpGrid = H.el('div', { className: 'worker-jump-grid' });
        state.profiles
          .filter((p) => p.is_active === true)
          .forEach((p) => {
            jumpGrid.appendChild(
              H.el('button', {
                type: 'button',
                className: 'worker-tab',
                onClick: () => {
                  state.dashWorkerTab = p.id;
                  state.dashSubTab = 'items';
                  renderDashTabs();
                  syncDashControls();
                  loadDashSummary();
                  loadDashList();
                }
              }, [
                H.el('span', { className: 'tab-dot', style: { backgroundColor: A.safeBadgeColor(p.badge_color) } }),
                document.createTextNode(p.full_name)
              ])
            );
          });
        renderEmptyOrError(
          dom.dashList,
          dom.dashPager,
          'Pilih pekerja untuk rekap item',
          'Rekap item harian dihitung langsung per pekerja oleh database. Ketuk nama pekerja di bawah:',
          null,
          jumpGrid
        );
        return;
      }

      renderEmptyOrError(dom.dashList, dom.dashPager, 'Memuat rekap terjual...', 'Menghitung item harian di database.');
      const target = state.profilesById.get(state.dashWorkerTab);
      if (!target) return;
      try {
        const { data, error } = await state.client.rpc('get_worker_items_summary', {
          p_date: state.selectedDate,
          p_worker_id: target.id
        });
        if (token !== state.dashListToken) return;
        if (error) {
          const mapped = H.mapRpcError(error);
          if (mapped.isAuth) {
            global.location.replace('../index.html?reason=inactive');
            return;
          }
          renderEmptyOrError(dom.dashList, dom.dashPager, 'Gagal memuat rekap item', mapped.message, loadDashList);
          return;
        }
        const rows = Array.isArray(data) ? data : [];
        if (rows.length === 0) {
          renderEmptyOrError(
            dom.dashList,
            dom.dashPager,
            'Belum ada item terjual',
            'Tidak ada produk aktif dari ' + target.full_name + ' pada ' + H.formatDateLabelWib(state.selectedDate) + '.'
          );
          return;
        }
        let totalQty = 0;
        let totalVal = 0;
        const box = H.el('div', { className: 'item-summary-list' });
        rows.forEach((it) => {
          totalQty += Number(it.total_qty || 0);
          totalVal += Number(it.total_subtotal || 0);
          if (it.product_name) state.menuSuggestions.add(it.product_name);
          box.appendChild(
            H.el('div', { className: 'item-summary-row' }, [
              H.el('div', {}, [
                H.el('div', { className: 'item-summary-name', text: it.product_name }),
                H.el('div', { className: 'item-summary-qty', text: it.total_qty + ' terjual' })
              ]),
              H.el('div', { className: 'item-summary-sub', text: H.formatRupiah(it.total_subtotal) })
            ])
          );
        });
        updateDatalist();
        dom.dashList.replaceChildren(
          H.el('div', { className: 'card', style: { marginTop: '12px', padding: '14px 16px' } }, [
            H.el('div', { className: 'detail-row' }, [
              H.el('span', { className: 'info-label', text: 'Total item terjual (' + target.full_name + ')' }),
              H.el('span', { className: 'detail-row-val', text: totalQty + ' pcs · ' + H.formatRupiah(totalVal) })
            ])
          ]),
          box
        );
        dom.dashPager.hidden = true;
      } catch (_err) {
        if (token !== state.dashListToken) return;
        renderEmptyOrError(dom.dashList, dom.dashPager, 'Gagal memuat rekap item', 'Koneksi terputus.', loadDashList);
      }
      return;
    }

    // Sub-tab Transaksi
    if (state.dashPage === 0) {
      renderEmptyOrError(dom.dashList, dom.dashPager, 'Memuat transaksi...', 'Mengambil data terbaru dari database.');
    }
    const from = state.dashPage * PAGE_SIZE;
    const to = from + PAGE_SIZE;
    const bounds = H.wibDayBounds(state.selectedDate);

    let query = state.client
      .from('transactions')
      .select(
        'id, transaction_number, buyer_name, total_amount, paid_amount, remaining_amount, payment_status, version, created_by, paid_by, created_at'
      )
      .gte('created_at', bounds.start)
      .lt('created_at', bounds.end)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (state.dashWorkerTab !== 'all') {
      query = query.eq('created_by', state.dashWorkerTab);
    }
    if (state.dashStatusFilter !== 'all') {
      query = query.eq('payment_status', state.dashStatusFilter);
    }
    const term = H.sanitizeSearchTerm(state.dashSearch);
    if (term) {
      query = query.or('buyer_name.ilike."%' + term + '%",transaction_number.ilike."%' + term + '%"');
    }

    try {
      const { data, error } = await query.range(from, to);
      if (token !== state.dashListToken) return;
      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        renderEmptyOrError(dom.dashList, dom.dashPager, 'Gagal memuat transaksi', mapped.message, loadDashList);
        return;
      }
      const rows = Array.isArray(data) ? data : [];
      state.dashHasNext = rows.length > PAGE_SIZE;
      const visible = state.dashHasNext ? rows.slice(0, PAGE_SIZE) : rows;
      if (visible.length === 0) {
        renderEmptyOrError(
          dom.dashList,
          dom.dashPager,
          'Belum ada transaksi',
          term
            ? 'Tidak ada hasil untuk "' + term + '".'
            : 'Tidak ada transaksi pada tanggal ' + H.formatDateLabelWib(state.selectedDate) + '.'
        );
        return;
      }
      const payMetaByTx = await fetchPayMetaByTx(visible);
      if (token !== state.dashListToken) return;
      const wrap = H.el('div', { className: 'list-wrap' });
      visible.forEach((tx) => wrap.appendChild(buildTxCard(tx, false, payMetaByTx.get(tx.id))));
      ensureInfiniteScrollStyle();
      const dashExisting = dom.dashList.querySelector('.list-wrap');
      const dashAppend = state.dashPage > 0 && Boolean(dashExisting);
      const oldDashSent = dom.dashList.querySelector('.infinite-sentinel');
      if (oldDashSent) oldDashSent.remove();
      if (dashAppend) {
        const frag = document.createDocumentFragment();
        while (wrap.firstChild) frag.appendChild(wrap.firstChild);
        dashExisting.appendChild(frag);
      } else {
        dom.dashList.replaceChildren(wrap);
      }
      state.dashLoadingMore = false;
      if (state.dashHasNext) {
        const sent = H.el('div', { className: 'infinite-sentinel', 'aria-label': 'Memuat data berikutnya' }, [
          H.el('span', { className: 'infinite-spinner' })
        ]);
        dom.dashList.appendChild(sent);
        observeAdminSentinel('dash', sent);
      }

      const showPager = state.dashPage > 0 || state.dashHasNext;
      dom.dashPager.hidden = true;
      if (showPager) {
        dom.dashPagerInfo.textContent = 'Halaman ' + (state.dashPage + 1);
        dom.dashPrevPage.disabled = state.dashPage === 0;
        dom.dashNextPage.disabled = !state.dashHasNext;
      }
    } catch (_err) {
      if (token !== state.dashListToken) return;
      state.dashLoadingMore = false;
      renderEmptyOrError(dom.dashList, dom.dashPager, 'Gagal memuat transaksi', 'Koneksi terputus.', loadDashList);
    }
  }

  // =========================================================================
  // 2. PIUTANG (SEMUA TANGGAL & PEKERJA)
  // =========================================================================
  function renderDebtChips() {
    dom.debtFilterChips.replaceChildren();
    [
      { id: 'all', label: 'Semua Aktif' },
      { id: 'unpaid', label: 'Belum Lunas' },
      { id: 'partial', label: 'Cicilan' }
    ].forEach((opt) => {
      dom.debtFilterChips.appendChild(
        H.el('button', {
          type: 'button',
          className: 'chip' + (state.debtFilter === opt.id ? ' is-active' : ''),
          text: opt.label,
          'aria-pressed': String(state.debtFilter === opt.id),
          onClick: () => {
            state.debtFilter = opt.id;
            state.debtPage = 0;
            renderDebtChips();
            loadDebtSection();
          }
        })
      );
    });
  }

  async function loadDebtSection() {
    const token = ++state.debtToken;
    renderSummaryLoading(dom.debtSummaryCard, 'SEMUA TAGIHAN BELUM LUNAS', 'theme-debt');
    if (state.debtPage === 0) {
      renderEmptyOrError(dom.debtList, dom.debtPager, 'Memuat daftar piutang...', 'Mengambil data lintas shift.');
    }

    const from = state.debtPage * PAGE_SIZE;
    const to = from + PAGE_SIZE;

    let query = state.client
      .from('transactions')
      .select(
        'id, transaction_number, buyer_name, total_amount, paid_amount, remaining_amount, payment_status, version, created_by, paid_by, created_at'
      )
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (state.debtFilter === 'unpaid') {
      query = query.eq('payment_status', 'unpaid');
    } else if (state.debtFilter === 'partial') {
      query = query.eq('payment_status', 'partial');
    } else {
      query = query.in('payment_status', ['unpaid', 'partial']);
    }
    const term = H.sanitizeSearchTerm(state.debtSearch);
    if (term) {
      query = query.or('buyer_name.ilike."%' + term + '%",transaction_number.ilike."%' + term + '%"');
    }

    try {
      const [sumRes, listRes] = await Promise.all([
        state.client.rpc('get_admin_dashboard_summary', { p_date: H.todayWib() }),
        query.range(from, to)
      ]);
      if (token !== state.debtToken) return;

      if (sumRes.error) {
        renderSummaryError(dom.debtSummaryCard, 'SEMUA TAGIHAN BELUM LUNAS', 'Gagal memuat total piutang.', 'theme-debt', loadDebtSection);
      } else {
        const s = sumRes.data || {};
        updateDebtNavBadge(s.unpaid_count_all_time);
        dom.debtSummaryCard.className = 'summary-card theme-debt';
        dom.debtSummaryCard.replaceChildren(
          H.el('div', { className: 'sc-top' }, [
            H.el('span', { className: 'sc-label', text: 'TOTAL PIUTANG AKTIF' })
          ]),
          H.el('div', { className: 'sc-amount', text: displayMoney(s.receivable_all_time || 0) }),
          H.el('div', {
            className: 'sc-sub',
            style: { marginBottom: '0' },
            text: state.openDebtCount + ' nota belum lunas / cicilan dari semua pekerja & tanggal.'
          })
        );
      }

      if (listRes.error) {
        const mapped = H.mapRpcError(listRes.error);
        renderEmptyOrError(dom.debtList, dom.debtPager, 'Gagal memuat piutang', mapped.message, loadDebtSection);
        return;
      }
      const rows = Array.isArray(listRes.data) ? listRes.data : [];
      state.debtHasNext = rows.length > PAGE_SIZE;
      const visible = state.debtHasNext ? rows.slice(0, PAGE_SIZE) : rows;
      if (visible.length === 0) {
        renderEmptyOrError(
          dom.debtList,
          dom.debtPager,
          'Tidak ada piutang',
          term ? 'Tidak ada nota piutang cocok dengan "' + term + '".' : 'Seluruh transaksi pada filter ini sudah beres.'
        );
        return;
      }
      const payMetaByTx = await fetchPayMetaByTx(visible);
      if (token !== state.debtToken) return;
      const wrap = H.el('div', { className: 'list-wrap' });
      visible.forEach((tx) => wrap.appendChild(buildTxCard(tx, true, payMetaByTx.get(tx.id))));
      ensureInfiniteScrollStyle();
      const debtExisting = dom.debtList.querySelector('.list-wrap');
      const debtAppend = state.debtPage > 0 && Boolean(debtExisting);
      const oldDebtSent = dom.debtList.querySelector('.infinite-sentinel');
      if (oldDebtSent) oldDebtSent.remove();
      if (debtAppend) {
        const frag = document.createDocumentFragment();
        while (wrap.firstChild) frag.appendChild(wrap.firstChild);
        debtExisting.appendChild(frag);
      } else {
        dom.debtList.replaceChildren(wrap);
      }
      state.debtLoadingMore = false;
      if (state.debtHasNext) {
        const sent = H.el('div', { className: 'infinite-sentinel', 'aria-label': 'Memuat data berikutnya' }, [
          H.el('span', { className: 'infinite-spinner' })
        ]);
        dom.debtList.appendChild(sent);
        observeAdminSentinel('debt', sent);
      }

      const showPager = state.debtPage > 0 || state.debtHasNext;
      dom.debtPager.hidden = true;
      if (showPager) {
        dom.debtPagerInfo.textContent = 'Halaman ' + (state.debtPage + 1);
        dom.debtPrevPage.disabled = state.debtPage === 0;
        dom.debtNextPage.disabled = !state.debtHasNext;
      }
    } catch (_err) {
      if (token !== state.debtToken) return;
      renderSummaryError(dom.debtSummaryCard, 'SEMUA TAGIHAN BELUM LUNAS', 'Koneksi terputus.', 'theme-debt', loadDebtSection);
      state.debtLoadingMore = false;
      renderEmptyOrError(dom.debtList, dom.debtPager, 'Gagal memuat piutang', 'Periksa koneksi internet.', loadDebtSection);
    }
  }

  // =========================================================================
  // 3. LAPORAN PERIODE & EKSPOR BACKUP AMAN
  // =========================================================================
  async function loadPeriodReport() {
    const token = ++state.reportToken;
    const start = state.reportStart;
    const end = state.reportEnd;
    if (!H.isValidDateStr(start) || !H.isValidDateStr(end) || end < start) {
      renderSummaryError(
        dom.repSummaryCard,
        'LAPORAN PERIODE',
        'Tanggal akhir tidak boleh lebih awal dari tanggal mulai.',
        '',
        null
      );
      dom.repDailyCard.replaceChildren();
      return;
    }

    renderSummaryLoading(dom.repSummaryCard, 'LAPORAN PERIODE', '');
    dom.repDailyCard.replaceChildren(
      H.el('p', { className: 'hint-text', style: { marginTop: '0' }, text: 'Menghitung laporan harian...' })
    );

    try {
      const { data, error } = await state.client.rpc('get_admin_period_report', {
        p_start_date: start,
        p_end_date: end
      });
      if (token !== state.reportToken) return;
      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        renderSummaryError(dom.repSummaryCard, 'LAPORAN PERIODE', mapped.message, '', loadPeriodReport);
        dom.repDailyCard.replaceChildren();
        return;
      }

      const cancelledText =
        Number(data.cancelled_count || 0) > 0
          ? ' · ' + data.cancelled_count + ' dibatalkan'
          : '';

      dom.repSummaryCard.className = 'summary-card';
      dom.repSummaryCard.replaceChildren(
        H.el('div', { className: 'sc-top' }, [
          H.el('span', {
            className: 'sc-label',
            text: shortDayLabel(data.start_date) + ' – ' + shortDayLabel(data.end_date) + ' (' + data.end_date.slice(0, 4) + ')'
          })
        ]),
        H.el('div', { className: 'sc-amount', text: displayMoney(data.sales_total || 0) }),
        H.el('div', {
          className: 'sc-sub',
          text: Number(data.tx_count || 0) + ' transaksi aktif' + cancelledText
        }),
        H.el('div', { className: 'sc-stats' }, [
          H.el('div', { className: 'sc-stat' }, [
            H.el('span', { className: 'sc-stat-label', text: 'Total Uang Diterima' }),
            H.el('span', { className: 'sc-stat-val', text: displayMoney(data.cash_received || 0) })
          ]),
          H.el('div', { className: 'sc-stat-sep', 'aria-hidden': 'true' }),
          H.el('div', { className: 'sc-stat' }, [
            H.el('span', { className: 'sc-stat-label', text: 'Catatan' }),
            H.el('span', { className: 'sc-stat-val', style: { fontSize: '12px' }, text: 'Bukan laba bersih' })
          ])
        ])
      );

      const daily = Array.isArray(data.daily) ? data.daily : [];
      if (daily.length === 0) {
        dom.repDailyCard.replaceChildren(
          H.el('p', { className: 'hint-text', style: { marginTop: '0' }, text: 'Tidak ada data harian.' })
        );
        return;
      }

      const activeDays = daily.filter(
        (d) => Number(d.tx_count || 0) > 0 || Number(d.cash_received || 0) > 0
      );
      const shownDays = activeDays.length > 0 ? activeDays : daily.slice(0, 14);
      const tbody = H.el('tbody');
      shownDays.forEach((d) => {
        tbody.appendChild(
          H.el('tr', {}, [
            H.el('td', { text: shortDayLabel(d.date) }),
            H.el('td', { className: 'num', text: String(d.tx_count || 0) }),
            H.el('td', { className: 'num', text: H.formatRupiah(d.sales_total || 0) }),
            H.el('td', { className: 'num', text: H.formatRupiah(d.cash_received || 0) })
          ])
        );
      });

      dom.repDailyCard.replaceChildren(
        H.el('div', { className: 'chart-title', text: 'Rincian Per Hari' }),
        H.el('p', {
          className: 'chart-sub',
          text:
            activeDays.length > 0
              ? 'Menampilkan ' + activeDays.length + ' hari yang memiliki transaksi atau pembayaran.'
              : 'Belum ada transaksi atau pembayaran pada periode ini.'
        }),
        H.el('div', { className: 'data-table-wrap' }, [
          H.el('table', { className: 'data-table' }, [
            H.el('thead', {}, [
              H.el('tr', {}, [
                H.el('th', { text: 'Tgl' }),
                H.el('th', { className: 'num', text: 'Nota' }),
                H.el('th', { className: 'num', text: 'Penjualan' }),
                H.el('th', { className: 'num', text: 'Kas Masuk' })
              ])
            ]),
            tbody
          ])
        ])
      );
    } catch (_err) {
      if (token !== state.reportToken) return;
      renderSummaryError(dom.repSummaryCard, 'LAPORAN PERIODE', 'Koneksi terputus.', '', loadPeriodReport);
      dom.repDailyCard.replaceChildren();
    }
  }

  async function fetchTransactionsForExport(start, end) {
    const startIso = start + 'T00:00:00+07:00';
    const endIso = H.shiftDateStr(end, 1) + 'T00:00:00+07:00';
    const chunkSize = 500;
    const maxRows = 5000;
    let offset = 0;
    const all = [];
    let truncated = false;

    while (offset < maxRows) {
      const { data, error } = await state.client
        .from('transactions')
        .select(
          'id, transaction_number, buyer_name, notes, total_amount, paid_amount, remaining_amount, payment_status, version, created_by, created_at, updated_at, paid_at, paid_by, cancelled_at, cancelled_by, cancellation_reason'
        )
        .gte('created_at', startIso)
        .lt('created_at', endIso)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + chunkSize - 1);

      if (error) throw error;
      const rows = Array.isArray(data) ? data : [];
      all.push(...rows);
      if (rows.length < chunkSize) break;
      offset += chunkSize;
      if (offset >= maxRows) truncated = true;
    }

    return { rows: all, truncated };
  }

  async function handleExportCsv() {
    if (state.exportBusy) return;
    const start = state.reportStart;
    const end = state.reportEnd;
    if (!H.isValidDateStr(start) || !H.isValidDateStr(end) || end < start) {
      showToast('Periksa rentang tanggal terlebih dahulu.');
      return;
    }

    state.exportBusy = true;
    dom.repExportCsvBtn.disabled = true;
    dom.repExportJsonBtn.disabled = true;
    dom.repExportStatus.textContent = 'Menyiapkan file CSV...';
    dom.repExportStatus.hidden = false;

    try {
      const { rows, truncated } = await fetchTransactionsForExport(start, end);
      const header = [
        'No Transaksi',
        'Waktu Catat (WIB)',
        'Pembeli',
        'Status',
        'Total (Rp)',
        'Dibayar (Rp)',
        'Sisa (Rp)',
        'Dicatat Oleh',
        'Waktu Lunas (WIB)',
        'Catatan',
        'Alasan Batal'
      ];
      const lines = [header.map(csvCell).join(',')];
      rows.forEach((tx) => {
        lines.push(
          [
            tx.transaction_number,
            H.formatDateTimeWib(tx.created_at),
            tx.buyer_name,
            H.statusInfo(tx.payment_status).label,
            tx.total_amount,
            tx.paid_amount,
            tx.remaining_amount,
            getUserName(tx.created_by),
            tx.paid_at ? H.formatDateTimeWib(tx.paid_at) : '',
            tx.notes || '',
            tx.cancellation_reason || ''
          ]
            .map(csvCell)
            .join(',')
        );
      });

      const filename = 'bilal-kopi-transaksi-' + start + '-sd-' + end + '.csv';
      downloadFile(filename, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8;');
      dom.repExportStatus.textContent =
        'Berhasil mengunduh ' + rows.length + ' transaksi.' +
        (truncated ? ' (Dibatasi 5.000 baris — persempit rentang tanggal untuk sisa data.)' : '');
      showToast('CSV siap di folder Unduhan HP.');
    } catch (_err) {
      dom.repExportStatus.textContent = 'Gagal mengunduh CSV. Periksa koneksi lalu coba lagi.';
    } finally {
      state.exportBusy = false;
      dom.repExportCsvBtn.disabled = false;
      dom.repExportJsonBtn.disabled = false;
    }
  }

  async function handleExportJson() {
    if (state.exportBusy) return;
    const start = state.reportStart;
    const end = state.reportEnd;
    if (!H.isValidDateStr(start) || !H.isValidDateStr(end) || end < start) {
      showToast('Periksa rentang tanggal terlebih dahulu.');
      return;
    }

    state.exportBusy = true;
    dom.repExportCsvBtn.disabled = true;
    dom.repExportJsonBtn.disabled = true;
    dom.repExportStatus.textContent = 'Mengunduh transaksi, item & pembayaran...';
    dom.repExportStatus.hidden = false;

    try {
      const { rows: txs, truncated } = await fetchTransactionsForExport(start, end);
      const ids = txs.map((t) => t.id);
      const items = [];
      const payments = [];

      // Pecah batch UUID 50 buah agar URL query PostgREST tetap pendek & aman
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const [iRes, pRes] = await Promise.all([
          state.client
            .from('transaction_items')
            .select('id, transaction_id, product_name, quantity, unit_price, subtotal, created_at')
            .in('transaction_id', batch),
          state.client
            .from('transaction_payments')
            .select('id, transaction_id, amount, status, payment_method, received_by, received_at, note, void_reason, voided_by, voided_at')
            .in('transaction_id', batch)
        ]);
        if (iRes.error) throw iRes.error;
        if (pRes.error) throw pRes.error;
        items.push(...(iRes.data || []));
        payments.push(...(pRes.data || []));
      }

      const payload = {
        exported_at: new Date().toISOString(),
        period_wib: { start, end },
        truncated_at_5000: truncated,
        profiles: state.profiles.map((p) => ({
          id: p.id,
          full_name: p.full_name,
          role: p.role,
          badge_color: p.badge_color,
          is_active: p.is_active
        })),
        transactions: txs,
        transaction_items: items,
        transaction_payments: payments
      };

      const filename = 'bilal-kopi-backup-' + start + '-sd-' + end + '.json';
      downloadFile(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8;');
      dom.repExportStatus.textContent =
        'Backup selesai: ' + txs.length + ' nota, ' + items.length + ' item, ' + payments.length + ' pembayaran.' +
        (truncated ? ' (Dibatasi 5.000 nota — pecah rentang tanggal.)' : '');
      showToast('Backup JSON berhasil diunduh.');
    } catch (_err) {
      dom.repExportStatus.textContent = 'Gagal membuat backup JSON. Coba lagi.';
    } finally {
      state.exportBusy = false;
      dom.repExportCsvBtn.disabled = false;
      dom.repExportJsonBtn.disabled = false;
    }
  }

  // =========================================================================
  // 4. KELOLA PEKERJA & PROFIL
  // =========================================================================
  async function handleResetWorkerPassword() {
    throw new Error('Reset sandi pekerja dilakukan melalui Supabase Dashboard.');
  }

  async function handleSetWorkerStatus() {
    throw new Error('Perubahan status pekerja dilakukan melalui Supabase Dashboard.');
  }

  async function loadWorkersSection() {
    const token = ++state.workersToken;
    dom.workersList.replaceChildren(
      H.el('div', { className: 'card state-card' }, [
        H.el('div', { className: 'card-title', text: 'Memuat daftar akun...' }),
        H.el('p', { className: 'card-desc', text: 'Mengambil profil dari Supabase.' })
      ])
    );

    try {
      await loadProfiles();
      if (token !== state.workersToken) return;
      if (state.profiles.length === 0) {
        renderEmptyOrError(dom.workersList, null, 'Belum ada profil', 'Buat akun di Supabase Dashboard terlebih dahulu.');
        return;
      }
      const wrap = H.el('div', { className: 'list-wrap', style: { marginTop: '0' } });
      state.profiles.forEach((p) => {
        const color = A.safeBadgeColor(p.badge_color);
        wrap.appendChild(
          H.el('div', { className: 'worker-manage-card' }, [
            H.el('div', { className: 'worker-manage-info' }, [
              H.el('div', {
                className: 'avatar',
                style: { backgroundColor: color },
                text: cleanInitials(p.full_name)
              }),
              H.el('div', { style: { minWidth: '0' } }, [
                H.el('div', {
                  className: 'worker-manage-name',
                  text: p.full_name + (p.id === state.me.id ? ' (Saya)' : '')
                }),
                H.el('div', { className: 'worker-manage-meta' }, [
                  H.el('span', { className: 'status-badge status-cancelled', text: A.roleLabel(p.role) }),
                  H.el('span', {
                    className: 'status-badge ' + (p.is_active ? 'status-paid' : 'status-unpaid'),
                    text: p.is_active ? 'Aktif' : 'Nonaktif'
                  })
                ])
              ])
            ]),
            H.el('button', {
              type: 'button',
              className: 'btn-secondary btn-compact',
              text: 'Kelola',
              onClick: () => openManageProfileModal(p)
            })
          ])
        );
      });
      dom.workersList.replaceChildren(wrap);
    } catch (_err) {
      if (token !== state.workersToken) return;
      renderEmptyOrError(dom.workersList, null, 'Gagal memuat profil', 'Periksa koneksi internet.', loadWorkersSection);
    }
  }

  function openManageProfileModal(profile) {
    const isSelf = profile.id === state.me.id;
    let selectedColor = A.safeBadgeColor(profile.badge_color);
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });

    const nameInput = H.el('input', {
      id: 'editProfName',
      type: 'text',
      className: 'input',
      maxlength: '80',
      value: profile.full_name
    });
    const nameErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const activeCheck = H.el('input', {
      id: 'editProfActive',
      type: 'checkbox',
      className: 'switch-check',
      checked: profile.is_active === true,
      disabled: isSelf
    });

    const reasonInput = H.el('textarea', {
      id: 'editProfReason',
      className: 'textarea-input',
      maxlength: '300',
      placeholder: 'Contoh: Ganti nama / aktifkan pekerja baru / nonaktifkan sementara'
    });
    const pwdInput = H.el('input', {
      className: 'input',
      type: 'password',
      autocomplete: 'new-password',
      placeholder: 'Kosongkan jika tidak ganti sandi (min. 8 karakter)'
    });
    const pwdErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
    const reasonErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const paletteGrid = H.el('div', { className: 'palette-grid' });
    const paletteBtns = [];
    function refreshPalette() {
      paletteBtns.forEach((entry) => {
        const active = entry.hex === selectedColor;
        entry.btn.classList.toggle('is-selected', active);
        entry.btn.setAttribute('aria-pressed', String(active));
      });
    }
    PALETTE.forEach((c) => {
      const btn = H.el('button', {
        type: 'button',
        className: 'palette-btn',
        onClick: () => {
          selectedColor = c.hex;
          refreshPalette();
        }
      }, [
        H.el('span', { className: 'color-dot', style: { backgroundColor: c.hex } }),
        document.createTextNode(c.label)
      ]);
      paletteBtns.push({ hex: c.hex, btn });
      paletteGrid.appendChild(btn);
    });
    refreshPalette();

    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-primary',
      text: 'Simpan Perubahan',
      onClick: async () => {
        if (state.modalBusy) return;
        alertBox.hidden = true;
        nameErr.hidden = true;
        reasonErr.hidden = true;
        nameInput.removeAttribute('aria-invalid');
        reasonInput.removeAttribute('aria-invalid');

        const name = nameInput.value.trim();
        const reason = reasonInput.value.trim();
        const newPwd = pwdInput.value;
        pwdErr.hidden = true;
        pwdInput.removeAttribute('aria-invalid');
        if (newPwd && newPwd.length < 8) {
          pwdInput.setAttribute('aria-invalid', 'true');
          pwdErr.textContent = 'Sandi baru minimal 8 karakter.';
          pwdErr.hidden = false;
          if (!bad) bad = pwdInput;
        }
        let bad = null;
        if (name.length < 1 || name.length > 80) {
          nameInput.setAttribute('aria-invalid', 'true');
          nameErr.textContent = 'Nama wajib diisi (1–80 karakter).';
          nameErr.hidden = false;
          bad = nameInput;
        }
        if (reason.length < 3 || reason.length > 300) {
          reasonInput.setAttribute('aria-invalid', 'true');
          reasonErr.textContent = 'Alasan wajib diisi (3–300 karakter).';
          reasonErr.hidden = false;
          if (!bad) bad = reasonInput;
        }
        if (bad) {
          bad.focus();
          return;
        }

        state.modalBusy = true;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Menyimpan...';

        try {
          const { error } = await state.client.rpc('admin_update_profile', {
            p_target_id: profile.id,
            p_full_name: name,
            p_badge_color: selectedColor,
            p_is_active: isSelf ? true : activeCheck.checked,
            p_reason: reason
          });
          if (error) {
            const mapped = H.mapRpcError(error);
            if (mapped.isAuth) {
              closeModal(true);
              global.location.replace('../index.html?reason=inactive');
              return;
            }
            alertBox.textContent = mapped.message;
            alertBox.hidden = false;
            return;
          }
          if (!isSelf) {
            try {
              await handleSetWorkerStatus(profile.id, activeCheck.checked);
            } catch (_gasErr) {
              // Profil RPC sudah tersimpan; sinkron status Auth via GAS tidak memblokir UI
            }
          }
          if (newPwd) {
            if (isSelf) {
              const authClient = (global.supabase && global.supabase.auth) || (A && A.supabase && A.supabase.auth) || (A && A.auth);
              if (!authClient || typeof authClient.updateUser !== 'function') {
                alertBox.textContent = 'Profil tersimpan, tapi klien Auth untuk ganti sandi Owner tidak ditemukan.';
                alertBox.hidden = false;
                saveBtn.disabled = false;
                saveBtn.textContent = 'Simpan Perubahan';
                state.modalBusy = false;
                return;
              }
              const { error: pwdError } = await authClient.updateUser({ password: newPwd });
              if (pwdError) {
                alertBox.textContent = 'Profil tersimpan, tapi gagal ganti sandi Owner: ' + (pwdError.message || 'Coba lagi.');
                alertBox.hidden = false;
                saveBtn.disabled = false;
                saveBtn.textContent = 'Simpan Perubahan';
                state.modalBusy = false;
                return;
              }
            } else {
              try {
                await handleResetWorkerPassword(profile.id, newPwd);
              } catch (pwdErrGas) {
                alertBox.textContent = 'Profil tersimpan, tapi gagal reset sandi pekerja: ' + (pwdErrGas && pwdErrGas.message ? pwdErrGas.message : 'Coba lagi.');
                alertBox.hidden = false;
                saveBtn.disabled = false;
                saveBtn.textContent = 'Simpan Perubahan';
                state.modalBusy = false;
                return;
              }
            }
          }
          state.modalBusy = false;
          closeModal(true);
          showToast('Profil berhasil diperbarui & tercatat di Audit Log.');
          await loadWorkersSection();
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus. Coba simpan ulang.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          saveBtn.disabled = false;
          saveBtn.textContent = 'Simpan Perubahan';
        }
      }
    });

    openModal(
      'Kelola ' + profile.full_name,
      [
        alertBox,
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'editProfName', text: 'Nama lengkap' }),
          nameInput,
          nameErr
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { text: 'Warna identitas (palet aman)' }),
          paletteGrid
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'editProfActive', text: 'Status akses' }),
          H.el('div', { className: 'switch-row' }, [
            H.el('div', {}, [
              H.el('div', { style: { fontWeight: '700', fontSize: '14px' }, text: 'Akun aktif bisa login' }),
              H.el('div', {
                className: 'hint-text',
                style: { marginTop: '2px' },
                text: isSelf
                  ? 'Akun Super Admin sendiri tidak dapat dinonaktifkan.'
                  : 'Jika dimatikan, akun ini langsung ditolak oleh database.'
              })
            ]),
            activeCheck
          ])
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'editProfReason', text: 'Alasan perubahan (wajib, min. 3 karakter)' }),
          reasonInput,
          reasonErr,
          H.el('label', { className: 'field-label', text: isSelf ? 'Ganti sandi akun saya (opsional)' : 'Reset sandi pekerja (opsional)' }),
          pwdInput,
          pwdErr
        ])
      ],
      [saveBtn]
    );
  }

  // =========================================================================
  // 5. AUDIT LOG
  // =========================================================================
  function renderAuditChips() {
    dom.auditFilterChips.replaceChildren();
    AUDIT_FILTERS.forEach((opt) => {
      dom.auditFilterChips.appendChild(
        H.el('button', {
          type: 'button',
          className: 'chip' + (state.auditActionFilter === opt.id ? ' is-active' : ''),
          text: opt.label,
          'aria-pressed': String(state.auditActionFilter === opt.id),
          onClick: () => {
            state.auditActionFilter = opt.id;
            state.auditPage = 0;
            renderAuditChips();
            loadAuditSection();
          }
        })
      );
    });
  }

  async function loadAuditSection() {
    const token = ++state.auditToken;
    if (state.auditPage === 0) {
      renderEmptyOrError(dom.auditList, dom.auditPager, 'Memuat audit log...', 'Mengambil riwayat aktivitas terbaru.');
    }

    const from = state.auditPage * AUDIT_PAGE_SIZE;
    const to = from + AUDIT_PAGE_SIZE;

    let query = state.client
      .from('activity_logs')
      .select('id, actor_id, action, entity_type, entity_id, old_data, new_data, reason, created_at')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (state.auditActionFilter !== 'all') {
      query = query.eq('action', state.auditActionFilter);
    }

    try {
      const { data, error } = await query.range(from, to);
      if (token !== state.auditToken) return;
      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        renderEmptyOrError(dom.auditList, dom.auditPager, 'Gagal memuat audit log', mapped.message, loadAuditSection);
        return;
      }
      const rows = Array.isArray(data) ? data : [];
      state.auditHasNext = rows.length > AUDIT_PAGE_SIZE;
      const visible = state.auditHasNext ? rows.slice(0, AUDIT_PAGE_SIZE) : rows;
      if (state.auditPage === 0 && state.auditActionFilter === 'all') {
        markAuditSeen(visible.length > 0 && visible[0].created_at ? visible[0].created_at : new Date().toISOString());
      }
      if (visible.length === 0) {
        renderEmptyOrError(dom.auditList, dom.auditPager, 'Belum ada log aktivitas', 'Tidak ada jejak aktivitas pada filter ini.');
        return;
      }

      const wrap = H.el('div', { className: 'list-wrap', style: { marginTop: '10px' } });
      visible.forEach((log) => {
        const actionText = ACTION_LABELS[log.action] || log.action;
        wrap.appendChild(
          H.el(
            'button',
            {
              type: 'button',
              className: 'audit-card',
              onClick: () => openAuditDetailModal(log)
            },
            [
              H.el('div', { className: 'audit-card-top' }, [
                H.el('span', { className: 'audit-action', text: actionText }),
                H.el('span', { className: 'tx-meta', text: H.formatDateTimeWib(log.created_at) })
              ]),
              H.el('div', {
                className: 'tx-meta',
                text: 'Pelaku: ' + getUserName(log.actor_id) + ' · Entitas: ' + formatAuditEntity(log.entity_type)
              }),
              log.reason
                ? H.el('div', { className: 'audit-reason', text: 'Alasan: ' + log.reason })
                : null
            ]
          )
        );
      });
      ensureInfiniteScrollStyle();
      const auditExisting = dom.auditList.querySelector('.list-wrap');
      const auditAppend = state.auditPage > 0 && Boolean(auditExisting);
      const oldAuditSent = dom.auditList.querySelector('.infinite-sentinel');
      if (oldAuditSent) oldAuditSent.remove();
      if (auditAppend) {
        const frag = document.createDocumentFragment();
        while (wrap.firstChild) frag.appendChild(wrap.firstChild);
        auditExisting.appendChild(frag);
      } else {
        dom.auditList.replaceChildren(wrap);
      }
      state.auditLoadingMore = false;
      if (state.auditHasNext) {
        const sent = H.el('div', { className: 'infinite-sentinel', 'aria-label': 'Memuat log berikutnya' }, [
          H.el('span', { className: 'infinite-spinner' })
        ]);
        dom.auditList.appendChild(sent);
        observeAdminSentinel('audit', sent);
      }

      const showPager = false;
      dom.auditPager.hidden = true;
      if (showPager) {
        dom.auditPagerInfo.textContent = 'Halaman ' + (state.auditPage + 1);
        dom.auditPrevPage.disabled = state.auditPage === 0;
        dom.auditNextPage.disabled = !state.auditHasNext;
      }
    } catch (_err) {
      if (token !== state.auditToken) return;
      state.auditLoadingMore = false;
      renderEmptyOrError(dom.auditList, dom.auditPager, 'Gagal memuat audit log', 'Koneksi terputus.', loadAuditSection);
    }
  }

  function formatAuditEntity(entity) {
    const map = {
      profile: 'Profil',
      transaction: 'Transaksi',
      transaction_payment: 'Pembayaran',
      deposit_request: 'Ajuan Setoran',
      cash_deposit: 'Setoran Tunai',
      worker: 'Pekerja'
    };
    return map[entity] || entity || '-';
  }

  function formatAuditFieldLabel(key) {
    const map = {
      full_name: 'Nama',
      role: 'Peran',
      is_active: 'Status Aktif',
      badge_color: 'Warna Identitas',
      buyer_name: 'Pembeli',
      total_amount: 'Total Tagihan',
      paid_amount: 'Sudah Dibayar',
      remaining_amount: 'Sisa Tagihan',
      payment_status: 'Status Nota',
      payment_method: 'Metode Bayar',
      amount: 'Nominal',
      status: 'Status',
      note: 'Catatan',
      notes: 'Catatan',
      void_reason: 'Alasan Void',
      cancel_reason: 'Alasan Batal',
      version: 'Versi Nota',
      worker_name: 'Barista',
      expected_cash_amount: 'Saldo Saat Ajuan',
      requested_expense_total: 'Belanja Diajukan',
      expected_net_cash: 'Rencana Setor Bersih',
      cash_deposited: 'Uang Fisik Diterima',
      expenses_approved: 'Belanja Disetujui',
      total_settled: 'Total Rekonsiliasi',
      unremitted_before: 'Saldo Sebelum',
      unremitted_after: 'Saldo Sesudah',
      selisih_vs_expected: 'Selisih vs Ajuan',
      expense_count: 'Jumlah Item Belanja',
      worker_note: 'Catatan Barista',
      review_note: 'Catatan Verifikasi'
    };
    return map[key] || key;
  }

  function formatAuditVal(key, val) {
    if (val === null || val === undefined || val === '') return '-';
    if (typeof val === 'boolean') return val ? 'Ya' : 'Tidak';
    if (['total_amount', 'paid_amount', 'remaining_amount', 'amount', 'expected_cash_amount', 'requested_expense_total', 'expected_net_cash', 'cash_deposited', 'expenses_approved', 'total_settled', 'unremitted_before', 'unremitted_after', 'selisih_vs_expected'].includes(key)) {
      const num = Number(val);
      if (Number.isFinite(num)) return H.formatRupiah(num);
    }
    if (key === 'payment_method') {
      const m = { cash: 'Tunai', qris: 'QRIS', transfer: 'Transfer' };
      return m[val] || String(val);
    }
    if (key === 'payment_status' || key === 'status') {
      const s = { unpaid: 'Belum Lunas', partial: 'Cicilan', paid: 'Lunas', cancelled: 'Dibatalkan', pending: 'Menunggu CEO', approved: 'Disetujui', rejected: 'Ditolak' };
      return s[val] || String(val);
    }
    if (key === 'role') {
      return val === 'super_admin' ? 'Super Admin' : (val === 'worker' ? 'Pekerja' : String(val));
    }
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  }

  function buildAuditDiffBox(oldData, newData) {
    if (!oldData && !newData) return null;
    const rawOld = (oldData && typeof oldData === 'object') ? oldData : {};
    const rawNew = (newData && typeof newData === 'object') ? newData : {};
    const oldObj = (rawOld.transaction && typeof rawOld.transaction === 'object') ? rawOld.transaction : rawOld;
    const newObj = (rawNew.transaction && typeof rawNew.transaction === 'object') ? rawNew.transaction : rawNew;
    const hasBoth = Boolean(oldData && newData);
    const skip = new Set([
      'id', 'created_at', 'updated_at', 'idempotency_key',
      'created_by', 'paid_by', 'paid_at', 'cancelled_by', 'cancelled_at',
      'version', 'payment', 'transaction'
    ]);
    const keys = Array.from(new Set([...Object.keys(oldObj), ...Object.keys(newObj)]));
    const rows = [];

    const pushRow = (label, value) => {
      rows.push(
        H.el('div', { className: 'detail-row' }, [
          H.el('span', { className: 'info-label', text: label }),
          H.el('span', { className: 'detail-row-val', style: { textAlign: 'right' }, text: value })
        ])
      );
    };

    const txInfo = (rawNew.transaction && typeof rawNew.transaction === 'object')
      ? rawNew.transaction
      : (rawOld && typeof rawOld === 'object' ? rawOld : null);
    const pay = (rawNew.payment && typeof rawNew.payment === 'object') ? rawNew.payment : null;
    if (pay) {
      if (txInfo && txInfo.buyer_name) {
        pushRow('Nama Pembeli', String(txInfo.buyer_name));
      }
      if (txInfo && txInfo.transaction_number) {
        pushRow('Nomor Nota', String(txInfo.transaction_number));
      }
      if (pay.payment_method) {
        pushRow('Metode Pembayaran', formatAuditVal('payment_method', pay.payment_method));
      }
      if (pay.amount !== undefined && pay.amount !== null) {
        pushRow('Nominal Dibayar', formatAuditVal('amount', pay.amount));
      }
      if (pay.note) {
        pushRow('Catatan Bayar', String(pay.note));
      }
    }

    keys.forEach((k) => {
      if (skip.has(k)) return;
      const before = oldObj[k];
      const after = newObj[k];
      if (hasBoth && JSON.stringify(before) === JSON.stringify(after)) return;
      const textVal = hasBoth
        ? formatAuditVal(k, before) + ' → ' + formatAuditVal(k, after)
        : formatAuditVal(k, newData ? after : before);
      pushRow(formatAuditFieldLabel(k), textVal);
    });

    if (rows.length === 0) return null;
    return H.el('div', { className: 'detail-box', style: { marginTop: '12px' } }, rows);
  }

  function openAuditDetailModal(log) {
    const body = [
      H.el('div', { className: 'detail-box' }, [
        H.el('div', { className: 'detail-row' }, [
          H.el('span', { className: 'info-label', text: 'Aktivitas' }),
          H.el('span', { className: 'detail-row-val', text: ACTION_LABELS[log.action] || log.action })
        ]),
        H.el('div', { className: 'detail-row' }, [
          H.el('span', { className: 'info-label', text: 'Pelaku' }),
          H.el('span', { className: 'detail-row-val', text: getUserName(log.actor_id) })
        ]),
        H.el('div', { className: 'detail-row' }, [
          H.el('span', { className: 'info-label', text: 'Waktu' }),
          H.el('span', { className: 'detail-row-val', text: H.formatDateTimeWib(log.created_at) })
        ]),
        H.el('div', { className: 'detail-row' }, [
          H.el('span', { className: 'info-label', text: 'Entitas' }),
          H.el('span', { className: 'detail-row-val', text: formatAuditEntity(log.entity_type) })
        ]),
        log.reason
          ? H.el('div', { className: 'detail-row' }, [
              H.el('span', { className: 'info-label', text: 'Alasan' }),
              H.el('span', { className: 'detail-row-val', text: log.reason })
            ])
          : null
      ])
    ];

    const diffBox = buildAuditDiffBox(log.old_data, log.new_data);
    if (diffBox) {
      body.push(H.el('div', { className: 'detail-section-title', text: 'Ringkasan Perubahan' }));
      body.push(diffBox);
    }

    if (log.old_data || log.new_data) {
      const rawNodes = [
        H.el('summary', {
          style: { cursor: 'pointer', fontSize: '13px', fontWeight: '700', color: '#475569', padding: '6px 0' },
          text: 'Lihat data teknis (JSON)'
        })
      ];
      if (log.old_data) {
        rawNodes.push(H.el('div', { className: 'detail-section-title', text: 'Data Sebelum' }));
        rawNodes.push(H.el('pre', { className: 'json-pre', text: JSON.stringify(log.old_data, null, 2) }));
      }
      if (log.new_data) {
        rawNodes.push(H.el('div', { className: 'detail-section-title', text: 'Data Sesudah' }));
        rawNodes.push(H.el('pre', { className: 'json-pre', text: JSON.stringify(log.new_data, null, 2) }));
      }
      body.push(H.el('details', { style: { marginTop: '12px' } }, rawNodes));
    }

    openModal('Detail Jejak Audit', body, [
      H.el('button', { type: 'button', className: 'btn-secondary', style: { width: '100%' }, text: 'Tutup', onClick: () => closeModal() })
    ]);
  }

  // =========================================================================
  // MODAL HELPERS & AKUN
  // =========================================================================
  function openModal(title, bodyNodes, footerNodes) {
    dom.modalTitle.textContent = title;
    dom.modalBody.replaceChildren(...(bodyNodes || []).filter(Boolean));
    const f = (footerNodes || []).filter(Boolean);
    if (f.length > 0) {
      dom.modalFooter.replaceChildren(...f);
      dom.modalFooter.hidden = false;
    } else {
      dom.modalFooter.replaceChildren();
      dom.modalFooter.hidden = true;
    }
    dom.modalBackdrop.hidden = false;
    document.body.style.overflow = 'hidden';
    dom.modalClose.focus();
  }

  function closeModal(force) {
    if (state.modalBusy && !force) return;
    dom.modalBackdrop.hidden = true;
    dom.modalBody.replaceChildren();
    dom.modalFooter.replaceChildren();
    dom.modalFooter.hidden = true;
    document.body.style.overflow = '';
  }

  function openAccountModal() {
    const color = A.safeBadgeColor(state.me.badge_color);
    const logoutBtn = H.el('button', {
      type: 'button',
      className: 'btn-danger-outline',
      style: { width: '100%' },
      text: 'Keluar dari Aplikasi',
      onClick: async () => {
        logoutBtn.disabled = true;
        logoutBtn.textContent = 'Keluar...';
        try {
          await state.client.auth.signOut({ scope: 'local' });
        } catch (_err) {
          // Lanjut redirect
        }
        global.location.replace('../index.html?reason=signed_out');
      }
    });

    openModal(
      'Akun Super Admin',
      [
        H.el('div', { className: 'detail-box' }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Nama' }),
            H.el('span', { className: 'detail-row-val', text: state.me.full_name })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Peran' }),
            H.el('span', { className: 'detail-row-val', text: A.roleLabel(state.me.role) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Email' }),
            H.el('span', { className: 'detail-row-val', text: state.user.email || '-' })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Warna identitas' }),
            H.el('span', { className: 'detail-row-val' }, [
              H.el('span', { className: 'color-dot', style: { backgroundColor: color } }),
              document.createTextNode(' ' + color)
            ])
          ])
        ]),
        H.el('p', {
          className: 'hint-text',
          style: { marginTop: '12px' },
          text: 'Tidak ada tombol hapus permanen untuk transaksi. Gunakan Koreksi, Void Pembayaran, atau Batal Transaksi dengan alasan agar jejak audit tetap utuh.'
        })
      ],
      [logoutBtn]
    );
  }

  // =========================================================================
  // MODAL DETAIL TRANSAKSI (ADMIN: BAYAR, KOREKSI, VOID, BATALKAN)
  // =========================================================================
  async function openDetailModal(txId) {
    const token = ++state.detailToken;
    openModal(
      'Detail Transaksi',
      [
        H.el('div', { className: 'card state-card' }, [
          H.el('div', { className: 'card-title', text: 'Memuat rincian...' }),
          H.el('p', { className: 'card-desc', text: 'Mengambil item & riwayat pembayaran.' })
        ])
      ],
      []
    );

    try {
      const [txRes, itemsRes, payRes] = await Promise.all([
        state.client
          .from('transactions')
          .select(
            'id, transaction_number, buyer_name, notes, total_amount, paid_amount, remaining_amount, payment_status, version, created_by, created_at, paid_at, paid_by, cancelled_at, cancelled_by, cancellation_reason'
          )
          .eq('id', txId)
          .maybeSingle(),
        state.client
          .from('transaction_items')
          .select('id, product_name, quantity, unit_price, subtotal')
          .eq('transaction_id', txId)
          .order('created_at', { ascending: true }),
        state.client
          .from('transaction_payments')
          .select('id, amount, status, payment_method, received_by, received_at, note, void_reason, voided_by, voided_at')
          .eq('transaction_id', txId)
          .order('received_at', { ascending: true })
      ]);

      if (token !== state.detailToken || dom.modalBackdrop.hidden) return;
      const err = txRes.error || itemsRes.error || payRes.error;
      if (err) {
        const mapped = H.mapRpcError(err);
        if (mapped.isAuth) {
          closeModal(true);
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        openModal('Detail Transaksi', [
          H.el('div', { className: 'alert is-error', text: mapped.message }),
          H.el('button', { type: 'button', className: 'btn-secondary', style: { width: '100%' }, text: 'Coba lagi', onClick: () => openDetailModal(txId) })
        ], []);
        return;
      }

      const tx = txRes.data;
      if (!tx) {
        openModal('Detail Transaksi', [H.el('div', { className: 'alert is-error', text: 'Transaksi tidak ditemukan.' })], []);
        return;
      }

      const items = Array.isArray(itemsRes.data) ? itemsRes.data : [];
      const payments = Array.isArray(payRes.data) ? payRes.data : [];
      const validPayments = payments.filter((p) => p.status === 'valid');
      const st = H.statusInfo(tx.payment_status);
      const creatorName = getUserName(tx.created_by);
      const creatorColor = getUserColor(tx.created_by);
      const receipt = H.buildReceiptText(tx, items, creatorName);

      const body = [
        H.el('div', { className: 'detail-box' }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'No. Nota (v' + tx.version + ')' }),
            H.el('span', { className: 'detail-row-val', text: tx.transaction_number })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Pembeli' }),
            H.el('span', { className: 'detail-row-val', text: tx.buyer_name })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Dicatat oleh' }),
            H.el('span', { className: 'detail-row-val' }, [
              H.el('span', { className: 'worker-tag' }, [
                H.el('span', { className: 'worker-tag-dot', style: { backgroundColor: creatorColor } }),
                document.createTextNode(creatorName)
              ])
            ])
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Waktu catat' }),
            H.el('span', { className: 'detail-row-val', text: H.formatDateTimeWib(tx.created_at) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Status' }),
            H.el('span', { className: 'status-badge ' + st.cls, text: st.label })
          ]),
          tx.notes
            ? H.el('div', { className: 'detail-row' }, [
                H.el('span', { className: 'info-label', text: 'Catatan' }),
                H.el('span', { className: 'detail-row-val', text: tx.notes })
              ])
            : null,
          tx.payment_status === 'cancelled' && tx.cancellation_reason
            ? H.el('div', { className: 'detail-row' }, [
                H.el('span', { className: 'info-label', text: 'Alasan batal' }),
                H.el('span', { className: 'detail-row-val', style: { color: '#BE123C' }, text: tx.cancellation_reason })
              ])
            : null
        ]),

        H.el('div', { className: 'detail-section-title', text: 'Rincian Produk' }),
        H.el(
          'div',
          { className: 'detail-box' },
          items.length > 0
            ? items.map((it) =>
                H.el('div', { className: 'detail-row' }, [
                  H.el('div', {}, [
                    H.el('div', { style: { fontWeight: '700' }, text: it.product_name }),
                    H.el('div', { className: 'hint-text', style: { marginTop: '1px' }, text: it.quantity + ' × ' + H.formatRupiah(it.unit_price) })
                  ]),
                  H.el('span', { className: 'detail-row-val', text: H.formatRupiah(it.subtotal) })
                ])
              )
            : [H.el('p', { className: 'hint-text', text: 'Tidak ada item.' })]
        ),

        H.el('div', { className: 'detail-box', style: { marginTop: '10px' } }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Total Tagihan' }),
            H.el('span', { className: 'detail-row-val', text: H.formatRupiah(tx.total_amount) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Sudah Dibayar' }),
            H.el('span', { className: 'detail-row-val', style: { color: '#047857' }, text: H.formatRupiah(tx.paid_amount) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', style: { fontWeight: '700' }, text: 'Sisa Tagihan' }),
            H.el('span', {
              className: 'detail-row-val',
              style: { color: Number(tx.remaining_amount) > 0 && tx.payment_status !== 'cancelled' ? '#BE123C' : '#0F172A' },
              text: tx.payment_status === 'cancelled' ? 'Rp0' : H.formatRupiah(tx.remaining_amount)
            })
          ])
        ]),

        H.el('div', { className: 'detail-section-title', text: 'Riwayat Pembayaran' }),
        H.el(
          'div',
          { className: 'detail-box' },
          payments.length > 0
            ? payments.map((p) => {
                const isVoid = p.status === 'voided';
                return H.el('div', { className: 'pay-history-item' }, [
                  H.el('div', { className: 'detail-row', style: { padding: '0', alignItems: 'center' } }, [
                    H.el('div', { style: { minWidth: '0', flex: '1' } }, [
                      H.el('div', {
                        className: isVoid ? 'pay-voided' : '',
                        style: { fontWeight: '700' },
                        text: H.formatRupiah(p.amount) + (isVoid ? ' (Di-void)' : '')
                      }),
                      H.el('div', {
                        className: 'hint-text',
                        style: { marginTop: '2px' },
                        text: 'Diterima ' + getUserName(p.received_by) + ' · ' + H.paymentMethodLabel(p.payment_method) + ' · ' + H.formatDateTimeWib(p.received_at)
                      }),
                      !isVoid && p.received_by && p.received_by !== tx.created_by
                        ? (function () {
                            const recProf = state.profilesById.get(p.received_by);
                            const isOwner = Boolean(recProf && recProf.role === 'super_admin');
                            return H.el('span', {
                              className: isOwner ? 'meta-pill meta-pill--owner' : 'meta-pill meta-pill--cross',
                              style: { marginTop: '4px', display: 'inline-flex' },
                              text: isOwner ? 'Via Owner' : 'Lintas shift'
                            });
                          })()
                        : null,
                      p.note ? H.el('div', { className: 'hint-text', text: 'Catatan: ' + p.note }) : null,
                      isVoid && p.void_reason
                        ? H.el('div', {
                            className: 'hint-text',
                            style: { color: '#BE123C' },
                            text: 'Void (' + getUserName(p.voided_by) + '): ' + p.void_reason
                          })
                        : null
                    ]),
                    isVoid
                      ? H.el('span', { className: 'status-badge status-cancelled', text: 'Void' })
                      : H.el('button', {
                          type: 'button',
                          className: 'btn-void-sm',
                          text: 'Void',
                          onClick: () => openVoidPaymentModal(tx, p)
                        })
                  ])
                ]);
              })
            : [H.el('p', { className: 'hint-text', style: { marginTop: '0' }, text: 'Belum ada pembayaran masuk.' })]
        ),

        H.el('div', { className: 'btn-row' }, [
          H.el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: 'Salin Struk',
            onClick: async () => {
              const ok = await H.copyText(receipt);
              showToast(ok ? 'Struk disalin.' : 'Gagal menyalin.');
            }
          }),
          H.el('a', {
            className: 'btn-wa',
            href: 'https://wa.me/?text=' + encodeURIComponent(receipt),
            target: '_blank',
            rel: 'noopener noreferrer',
            text: 'Kirim WA'
          })
        ])
      ];

      const footer = [];
      if (tx.payment_status !== 'cancelled') {
        if (tx.payment_status === 'unpaid' || tx.payment_status === 'partial') {
          footer.push(
            H.el('div', { className: 'btn-row', style: { marginTop: '0', marginBottom: '8px' } }, [
              H.el('button', { type: 'button', className: 'btn-qris', text: 'QRIS', onClick: () => openQrisModal(tx) }),
              H.el('button', {
                type: 'button',
                className: 'btn-transfer',
                text: 'Transfer',
                onClick: () => {
                  const sb = (typeof state !== "undefined" && state.client) || (typeof A !== "undefined" && (A.client || A.supabase)) || window.supabase;
                  if (!window.BKTransfer || typeof window.BKTransfer.openTransferModal !== "function") {
                    if (typeof showToast === "function") showToast("Modul Transfer belum termuat. Muat ulang halaman.");
                    return;
                  }
                  if (!sb) {
                    if (typeof showToast === "function") showToast("Koneksi Supabase belum siap.");
                    return;
                  }
                  window.BKTransfer.openTransferModal({
                    client: sb,
                    tx,
                    baristaName: state.me ? state.me.full_name : "Admin",
                    onToast: showToast,
                    onSaved: () => {
                    if (typeof refreshCurrentSection === "function") refreshCurrentSection();
                    if (typeof loadOpenDebtBadge === "function") loadOpenDebtBadge();
                    if (typeof openDetailModal === "function") openDetailModal(tx.id);
                  }
                  });
                }
              })
            ])
          );
          footer.push(
            H.el('div', { className: 'btn-row', style: { marginTop: '0', marginBottom: '8px' } }, [
              H.el('button', { type: 'button', className: 'btn-secondary', text: 'Bayar Cicil', onClick: () => openInstallmentModal(tx) }),
              H.el('button', { type: 'button', className: 'btn-success', text: 'Bayar Lunas', onClick: () => openConfirmFullPayModal(tx) })
            ])
          );
        }
        footer.push(
          H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [
            H.el('button', {
              type: 'button',
              className: 'btn-warn-outline',
              text: 'Koreksi Nota',
              onClick: () => openCorrectModal(tx, items)
            }),
            H.el('button', {
              type: 'button',
              className: 'btn-danger-outline',
              text: 'Batalkan Nota',
              onClick: () => openCancelModal(tx, validPayments.length)
            })
          ])
        );
      }

      openModal('Detail ' + tx.transaction_number, body, footer);
    } catch (_err) {
      if (token !== state.detailToken) return;
      openModal('Detail Transaksi', [
        H.el('div', { className: 'alert is-error', text: 'Koneksi terputus.' }),
        H.el('button', { type: 'button', className: 'btn-secondary', style: { width: '100%' }, text: 'Coba lagi', onClick: () => openDetailModal(txId) })
      ], []);
    }
  }

  // ===== MODAL KOREKSI TRANSAKSI (WITH OPTIMISTIC VERSION CHECK) =====
  function openCorrectModal(tx, currentItems) {
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const conflictBox = H.el('div', { className: 'alert is-warn', role: 'alert', hidden: true });
    const paidAmt = Number(tx.paid_amount || 0);

    const buyerInput = H.el('input', {
      id: 'corrBuyer',
      type: 'text',
      className: 'input',
      maxlength: '100',
      value: tx.buyer_name
    });
    const buyerErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const notesInput = H.el('input', {
      id: 'corrNotes',
      type: 'text',
      className: 'input',
      maxlength: '300',
      value: tx.notes || '',
      placeholder: 'Opsional'
    });

    const reasonInput = H.el('textarea', {
      id: 'corrReason',
      className: 'textarea-input',
      maxlength: '300',
      placeholder: 'Contoh: Salah ketik harga kopi sanger'
    });
    const reasonErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const itemsStack = H.el('div', { className: 'items-stack' });
    const totalValEl = H.el('span', { className: 'total-bar-val', text: H.formatRupiah(tx.total_amount) });
    const warnUnderPaid = H.el('p', {
      className: 'hint-text',
      style: { color: '#BE123C', fontWeight: '700', marginBottom: '6px' },
      hidden: true
    });

    const rows = [];
    function recalc() {
      let grand = 0;
      let allValid = true;
      rows.forEach((r, idx) => {
        r.numEl.textContent = 'Item ' + (idx + 1);
        r.removeBtn.hidden = rows.length <= 1;
        const q = H.parseQtyInput(r.qtyInput.value);
        const p = H.parseRupiahInput(r.priceInput.value, 0, 100000000);
        if (q.valid && p.valid) {
          const sub = q.value * p.value;
          grand += sub;
          r.subEl.textContent = 'Subtotal: ' + H.formatRupiah(sub);
        } else {
          allValid = false;
          r.subEl.textContent = 'Subtotal: -';
        }
      });
      totalValEl.textContent = H.formatRupiah(grand);
      if (allValid && grand < paidAmt) {
        warnUnderPaid.textContent =
          'Total baru (' + H.formatRupiah(grand) + ') lebih kecil dari yang sudah dibayar (' +
          H.formatRupiah(paidAmt) + '). Void pembayaran dulu sebelum menyimpan.';
        warnUnderPaid.hidden = false;
      } else {
        warnUnderPaid.hidden = true;
      }
    }

    function addRow(prefill) {
      if (rows.length >= 100) {
        showToast('Maksimal 100 item.');
        return;
      }
      const numEl = H.el('span', { className: 'item-editor-num', text: 'Item' });
      const nameInput = (window.ProductMenu && typeof window.ProductMenu.createSelectElement === 'function')
        ? window.ProductMenu.createSelectElement(prefill ? prefill.product_name : '', 'input')
        : H.el('input', { type: 'text', className: 'input', maxlength: '100', list: 'menuSuggestions', value: prefill ? prefill.product_name : '' });
      const nameErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
      const qtyInput = H.el('input', {
        type: 'text',
        inputmode: 'numeric',
        className: 'input',
        value: prefill ? String(prefill.quantity) : '1'
      });
      const qtyErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
      const priceInput = H.el('input', {
        type: 'text',
        inputmode: 'numeric',
        className: 'input',
        value: prefill ? String(prefill.unit_price) : ''
      });
      const priceErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
      const subEl = H.el('div', { className: 'item-sub-preview', text: 'Subtotal: -' });

      const obj = { numEl, nameInput, nameErr, qtyInput, qtyErr, priceInput, priceErr, subEl, removeBtn: null, wrap: null };
      const removeBtn = H.el('button', {
        type: 'button',
        className: 'item-remove-btn',
        text: 'Hapus',
        onClick: () => {
          if (rows.length <= 1) return;
          const idx = rows.indexOf(obj);
          if (idx >= 0) rows.splice(idx, 1);
          obj.wrap.remove();
          recalc();
        }
      });
      obj.removeBtn = removeBtn;

      const clear = (elErr, elInp) => {
        elErr.hidden = true;
        elInp.removeAttribute('aria-invalid');
        alertBox.hidden = true;
      };
      nameInput.addEventListener('input', () => clear(nameErr, nameInput));
      qtyInput.addEventListener('input', () => { clear(qtyErr, qtyInput); recalc(); });
      priceInput.addEventListener('input', () => { clear(priceErr, priceInput); recalc(); });

      obj.wrap = H.el('div', { className: 'item-editor' }, [
        H.el('div', { className: 'item-editor-head' }, [numEl, removeBtn]),
        H.el('div', { className: 'field', style: { marginBottom: '0' } }, [H.el('label', { text: 'Nama produk' }), nameInput, nameErr]),
        H.el('div', { className: 'item-grid' }, [
          H.el('div', { className: 'field', style: { marginBottom: '0' } }, [H.el('label', { text: 'Jumlah' }), qtyInput, qtyErr]),
          H.el('div', { className: 'field', style: { marginBottom: '0' } }, [H.el('label', { text: 'Harga satuan (Rp)' }), priceInput, priceErr])
        ]),
        subEl
      ]);
      rows.push(obj);
      itemsStack.appendChild(obj.wrap);
      recalc();
    }

    (currentItems && currentItems.length > 0 ? currentItems : [null]).forEach(addRow);

    const addItemBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { width: '100%', marginBottom: '14px' },
      text: '+ Tambah Item',
      onClick: () => addRow(null)
    });

    const backBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'Batal',
      onClick: () => openDetailModal(tx.id)
    });

    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-primary',
      text: 'Simpan Koreksi',
      onClick: async () => {
        if (state.modalBusy) return;
        alertBox.hidden = true;
        buyerErr.hidden = true;
        reasonErr.hidden = true;
        buyerInput.removeAttribute('aria-invalid');
        reasonInput.removeAttribute('aria-invalid');

        let firstBad = null;
        const buyer = buyerInput.value.trim();
        if (!buyer || buyer.length > 100) {
          buyerInput.setAttribute('aria-invalid', 'true');
          buyerErr.textContent = 'Nama pembeli wajib diisi (1–100 karakter).';
          buyerErr.hidden = false;
          firstBad = buyerInput;
        }
        const reason = reasonInput.value.trim();
        if (reason.length < 3 || reason.length > 300) {
          reasonInput.setAttribute('aria-invalid', 'true');
          reasonErr.textContent = 'Alasan koreksi wajib diisi (3–300 karakter).';
          reasonErr.hidden = false;
          if (!firstBad) firstBad = reasonInput;
        }

        const payload = [];
        rows.forEach((r) => {
          const prod = r.nameInput.value.trim();
          if (!prod || prod.length > 100) {
            r.nameInput.setAttribute('aria-invalid', 'true');
            r.nameErr.textContent = 'Nama produk wajib diisi (1–100 karakter).';
            r.nameErr.hidden = false;
            if (!firstBad) firstBad = r.nameInput;
          }
          const q = H.parseQtyInput(r.qtyInput.value);
          if (!q.valid) {
            r.qtyInput.setAttribute('aria-invalid', 'true');
            r.qtyErr.textContent = q.error;
            r.qtyErr.hidden = false;
            if (!firstBad) firstBad = r.qtyInput;
          }
          const p = H.parseRupiahInput(r.priceInput.value, 0, 100000000);
          if (!p.valid) {
            r.priceInput.setAttribute('aria-invalid', 'true');
            r.priceErr.textContent = p.error;
            r.priceErr.hidden = false;
            if (!firstBad) firstBad = r.priceInput;
          }
          if (prod && q.valid && p.valid) {
            payload.push({ product_name: prod, quantity: q.value, unit_price: p.value });
          }
        });

        if (firstBad) {
          firstBad.focus();
          return;
        }

        state.modalBusy = true;
        saveBtn.disabled = true;
        backBtn.disabled = true;
        saveBtn.textContent = 'Menyimpan...';

        try {
          const { error } = await state.client.rpc('correct_transaction', {
            p_transaction_id: tx.id,
            p_expected_version: tx.version,
            p_buyer_name: buyer,
            p_items: payload,
            p_notes: notesInput.value.trim() || null,
            p_reason: reason
          });

          if (error) {
            const raw = String(error.message || '');
            const mapped = H.mapRpcError(error);
            if (mapped.isAuth) {
              closeModal(true);
              global.location.replace('../index.html?reason=inactive');
              return;
            }
            if (raw.startsWith('VERSION_CONFLICT:')) {
              const latestRes = await state.client
                .from('transactions')
                .select('version, buyer_name, total_amount, paid_amount, payment_status')
                .eq('id', tx.id)
                .maybeSingle();
              const latest = latestRes.data;
              conflictBox.replaceChildren(
                document.createTextNode(
                  mapped.message +
                  (latest
                    ? ' Versi terbaru server: v' + latest.version + ' · Total ' + H.formatRupiah(latest.total_amount) + ' · Dibayar ' + H.formatRupiah(latest.paid_amount) + ' (' + H.statusInfo(latest.payment_status).label + ').'
                    : '')
                ),
                H.el('button', {
                  type: 'button',
                  className: 'btn-secondary btn-compact',
                  style: { marginTop: '8px', display: 'block' },
                  text: 'Buka Data Terbaru',
                  onClick: () => openDetailModal(tx.id)
                })
              );
              conflictBox.hidden = false;
              return;
            }
            alertBox.textContent = mapped.message;
            alertBox.hidden = false;
            return;
          }

          state.modalBusy = false;
          showToast('Koreksi tersimpan & dicatat ke Audit Log.');
          refreshCurrentSection();
          openDetailModal(tx.id);
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus saat menyimpan koreksi.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          saveBtn.disabled = false;
          backBtn.disabled = false;
          saveBtn.textContent = 'Simpan Koreksi';
        }
      }
    });

    openModal(
      'Koreksi ' + tx.transaction_number,
      [
        alertBox,
        conflictBox,
        H.el('div', {
          className: 'alert is-info',
          text: 'Draf versi v' + tx.version + ' · Sudah dibayar: ' + H.formatRupiah(paidAmt) + '. Setiap koreksi disimpan ke Audit Log.'
        }),
        H.el('div', { className: 'field' }, [H.el('label', { for: 'corrBuyer', text: 'Nama pembeli' }), buyerInput, buyerErr]),
        itemsStack,
        addItemBtn,
        H.el('div', { className: 'field' }, [H.el('label', { for: 'corrNotes', text: 'Catatan (opsional)' }), notesInput]),
        H.el('div', { className: 'field' }, [H.el('label', { for: 'corrReason', text: 'Alasan koreksi (wajib, min. 3 karakter)' }), reasonInput, reasonErr])
      ],
      [
        warnUnderPaid,
        H.el('div', { className: 'total-bar' }, [
          H.el('span', { className: 'total-bar-label', text: 'Total Baru' }),
          totalValEl
        ]),
        H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, saveBtn])
      ]
    );
  }

  // ===== MODAL VOID PEMBAYARAN =====
  function openVoidPaymentModal(tx, payment) {
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const reasonInput = H.el('textarea', {
      id: 'voidReason',
      className: 'textarea-input',
      maxlength: '300',
      placeholder: 'Contoh: Salah tekan tombol lunas / uang belum masuk'
    });
    const reasonErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const backBtn = H.el('button', { type: 'button', className: 'btn-secondary', text: 'Kembali', onClick: () => openDetailModal(tx.id) });
    const confirmBtn = H.el('button', {
      type: 'button',
      className: 'btn-danger',
      text: 'Ya, Void Bayar',
      onClick: async () => {
        if (state.modalBusy) return;
        alertBox.hidden = true;
        reasonErr.hidden = true;
        reasonInput.removeAttribute('aria-invalid');
        const reason = reasonInput.value.trim();
        if (reason.length < 3 || reason.length > 300) {
          reasonInput.setAttribute('aria-invalid', 'true');
          reasonErr.textContent = 'Alasan void wajib diisi (3–300 karakter).';
          reasonErr.hidden = false;
          reasonInput.focus();
          return;
        }

        state.modalBusy = true;
        confirmBtn.disabled = true;
        backBtn.disabled = true;
        confirmBtn.textContent = 'Memproses...';
        try {
          const { error } = await state.client.rpc('void_payment', {
            p_payment_id: payment.id,
            p_expected_tx_version: tx.version,
            p_reason: reason
          });
          if (error) {
            const mapped = H.mapRpcError(error);
            if (mapped.isAuth) {
              closeModal(true);
              global.location.replace('../index.html?reason=inactive');
              return;
            }
            alertBox.textContent = mapped.message;
            alertBox.hidden = false;
            return;
          }
          state.modalBusy = false;
          showToast('Pembayaran di-void & saldo nota dihitung ulang.');
          refreshCurrentSection();
          openDetailModal(tx.id);
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          confirmBtn.disabled = false;
          backBtn.disabled = false;
          confirmBtn.textContent = 'Ya, Void Bayar';
        }
      }
    });

    openModal(
      'Void Pembayaran',
      [
        alertBox,
        H.el('div', { className: 'detail-box', style: { marginBottom: '12px' } }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Nota' }),
            H.el('span', { className: 'detail-row-val', text: tx.transaction_number })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Nominal di-void' }),
            H.el('span', { className: 'detail-row-val', style: { color: '#BE123C' }, text: H.formatRupiah(payment.amount) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Diterima oleh' }),
            H.el('span', { className: 'detail-row-val', text: getUserName(payment.received_by) })
          ])
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'voidReason', text: 'Alasan void pembayaran (wajib, min. 3 karakter)' }),
          reasonInput,
          reasonErr
        ])
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, confirmBtn])]
    );
  }

  // ===== MODAL BATALKAN TRANSAKSI =====
  function openCancelModal(tx, validPayCount) {
    const blockedByPayment = Number(tx.paid_amount || 0) > 0 || validPayCount > 0;
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const reasonInput = H.el('textarea', {
      id: 'cancelReason',
      className: 'textarea-input',
      maxlength: '300',
      placeholder: 'Contoh: Transaksi dobel input oleh pekerja',
      disabled: blockedByPayment
    });
    const reasonErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
    const backBtn = H.el('button', { type: 'button', className: 'btn-secondary', text: 'Kembali', onClick: () => openDetailModal(tx.id) });
    const confirmBtn = H.el('button', {
      type: 'button',
      className: 'btn-danger',
      text: 'Ya, Batalkan Nota',
      disabled: blockedByPayment,
      onClick: async () => {
        if (state.modalBusy || blockedByPayment) return;
        alertBox.hidden = true;
        reasonErr.hidden = true;
        reasonInput.removeAttribute('aria-invalid');
        const reason = reasonInput.value.trim();
        if (reason.length < 3 || reason.length > 300) {
          reasonInput.setAttribute('aria-invalid', 'true');
          reasonErr.textContent = 'Alasan pembatalan wajib diisi (3–300 karakter).';
          reasonErr.hidden = false;
          reasonInput.focus();
          return;
        }
        state.modalBusy = true;
        confirmBtn.disabled = true;
        backBtn.disabled = true;
        confirmBtn.textContent = 'Membatalkan...';
        try {
          const { error } = await state.client.rpc('cancel_transaction', {
            p_transaction_id: tx.id,
            p_expected_version: tx.version,
            p_reason: reason
          });
          if (error) {
            const mapped = H.mapRpcError(error);
            if (mapped.isAuth) {
              closeModal(true);
              global.location.replace('../index.html?reason=inactive');
              return;
            }
            alertBox.textContent = mapped.message;
            alertBox.hidden = false;
            return;
          }
          state.modalBusy = false;
          showToast('Nota dibatalkan & tidak dihitung sebagai penjualan/piutang.');
          refreshCurrentSection();
          openDetailModal(tx.id);
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          confirmBtn.disabled = blockedByPayment;
          backBtn.disabled = false;
          confirmBtn.textContent = 'Ya, Batalkan Nota';
        }
      }
    });

    openModal(
      'Batalkan ' + tx.transaction_number,
      [
        alertBox,
        blockedByPayment
          ? H.el('div', {
              className: 'alert is-warn',
              text: 'Nota ini masih memiliki pembayaran sah (' + H.formatRupiah(tx.paid_amount) + '). Kembali ke detail lalu tekan "Void" pada seluruh pembayaran terlebih dahulu.'
            })
          : H.el('div', {
              className: 'alert is-info',
              text: 'Nota tidak akan dihapus permanen — statusnya diubah menjadi Dibatalkan dengan alasan tersimpan di Audit Log.'
            }),
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'cancelReason', text: 'Alasan pembatalan (wajib, min. 3 karakter)' }),
          reasonInput,
          reasonErr
        ])
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, confirmBtn])]
    );
  }

  // ===== MODAL TAMBAH TRANSAKSI & BAYAR (REUSE ALUR AMAN IDEMPOTENT) =====
  function openNewTransactionModal() {
    state.txDraftKey = null;
    state.txDraftSig = null;

    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const buyerInput = H.el('input', { id: 'admNewBuyer', type: 'text', className: 'input', maxlength: '100', placeholder: 'Nama pembeli' });
    const buyerErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
    const notesInput = H.el('input', { id: 'admNewNotes', type: 'text', className: 'input', maxlength: '300', placeholder: 'Opsional' });
    const itemsStack = H.el('div', { className: 'items-stack' });
    const totalValEl = H.el('span', { className: 'total-bar-val', text: 'Rp0' });
    const rows = [];

    function recalc() {
      let grand = 0;
      rows.forEach((r, idx) => {
        r.numEl.textContent = 'Item ' + (idx + 1);
        r.removeBtn.hidden = rows.length <= 1;
        const q = H.parseQtyInput(r.qtyInput.value);
        const p = H.parseRupiahInput(r.priceInput.value, 0, 100000000);
        if (q.valid && p.valid) {
          const sub = q.value * p.value;
          grand += sub;
          r.subEl.textContent = 'Subtotal: ' + H.formatRupiah(sub);
        } else {
          r.subEl.textContent = 'Subtotal: -';
        }
      });
      totalValEl.textContent = H.formatRupiah(grand);
    }

    function addRow() {
      if (rows.length >= 100) return;
      const numEl = H.el('span', { className: 'item-editor-num', text: 'Item' });
      const nameInput = (window.ProductMenu && typeof window.ProductMenu.createSelectElement === 'function')
        ? window.ProductMenu.createSelectElement('', 'input')
        : H.el('input', { type: 'text', className: 'input', maxlength: '100', list: 'menuSuggestions', placeholder: 'Nama produk' });
      const nameErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
      const qtyInput = H.el('input', { type: 'text', inputmode: 'numeric', className: 'input', value: '1' });
      const qtyErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
      const priceInput = H.el('input', { type: 'text', inputmode: 'numeric', className: 'input', placeholder: 'Masukkan harga' });
      const priceErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
      const subEl = H.el('div', { className: 'item-sub-preview', text: 'Subtotal: -' });
      const obj = { numEl, nameInput, nameErr, qtyInput, qtyErr, priceInput, priceErr, subEl, removeBtn: null, wrap: null };
      const removeBtn = H.el('button', {
        type: 'button',
        className: 'item-remove-btn',
        text: 'Hapus',
        onClick: () => {
          if (rows.length <= 1) return;
          rows.splice(rows.indexOf(obj), 1);
          obj.wrap.remove();
          recalc();
        }
      });
      obj.removeBtn = removeBtn;
      nameInput.addEventListener('input', () => { nameErr.hidden = true; nameInput.removeAttribute('aria-invalid'); });
      qtyInput.addEventListener('input', () => { qtyErr.hidden = true; qtyInput.removeAttribute('aria-invalid'); recalc(); });
      priceInput.addEventListener('input', () => { priceErr.hidden = true; priceInput.removeAttribute('aria-invalid'); recalc(); });
      obj.wrap = H.el('div', { className: 'item-editor' }, [
        H.el('div', { className: 'item-editor-head' }, [numEl, removeBtn]),
        H.el('div', { className: 'field', style: { marginBottom: '0' } }, [H.el('label', { text: 'Nama produk' }), nameInput, nameErr]),
        H.el('div', { className: 'item-grid' }, [
          H.el('div', { className: 'field', style: { marginBottom: '0' } }, [H.el('label', { text: 'Jumlah' }), qtyInput, qtyErr]),
          H.el('div', { className: 'field', style: { marginBottom: '0' } }, [H.el('label', { text: 'Harga satuan (Rp)' }), priceInput, priceErr])
        ]),
        subEl
      ]);
      rows.push(obj);
      itemsStack.appendChild(obj.wrap);
      recalc();
    }

    addRow();
    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-primary',
      text: 'Simpan Transaksi',
      onClick: async () => {
        if (state.modalBusy) return;
        alertBox.hidden = true;
        buyerErr.hidden = true;
        buyerInput.removeAttribute('aria-invalid');
        let firstBad = null;
        const buyer = buyerInput.value.trim();
        if (!buyer || buyer.length > 100) {
          buyerInput.setAttribute('aria-invalid', 'true');
          buyerErr.textContent = 'Nama pembeli wajib diisi.';
          buyerErr.hidden = false;
          firstBad = buyerInput;
        }
        const itemsPayload = [];
        rows.forEach((r) => {
          const prod = r.nameInput.value.trim();
          if (!prod || prod.length > 100) {
            r.nameInput.setAttribute('aria-invalid', 'true');
            r.nameErr.textContent = 'Wajib diisi.';
            r.nameErr.hidden = false;
            if (!firstBad) firstBad = r.nameInput;
          }
          const q = H.parseQtyInput(r.qtyInput.value);
          if (!q.valid) {
            r.qtyInput.setAttribute('aria-invalid', 'true');
            r.qtyErr.textContent = q.error;
            r.qtyErr.hidden = false;
            if (!firstBad) firstBad = r.qtyInput;
          }
          const p = H.parseRupiahInput(r.priceInput.value, 0, 100000000);
          if (!p.valid) {
            r.priceInput.setAttribute('aria-invalid', 'true');
            r.priceErr.textContent = p.error;
            r.priceErr.hidden = false;
            if (!firstBad) firstBad = r.priceInput;
          }
          if (prod && q.valid && p.valid) {
            itemsPayload.push({ product_name: prod, quantity: q.value, unit_price: p.value });
          }
        });
        if (firstBad) { firstBad.focus(); return; }

        const notesVal = notesInput.value.trim() || null;
        const sig = JSON.stringify({ buyer, notes: notesVal, items: itemsPayload });
        if (state.txDraftSig !== sig || !state.txDraftKey) {
          state.txDraftSig = sig;
          state.txDraftKey = H.generateUuid();
        }
        state.modalBusy = true;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Menyimpan...';
        try {
          const { data, error } = await state.client.rpc('create_transaction', {
            p_idempotency_key: state.txDraftKey,
            p_buyer_name: buyer,
            p_items: itemsPayload,
            p_notes: notesVal
          });
          if (error) {
            const mapped = H.mapRpcError(error);
            alertBox.textContent = mapped.message;
            alertBox.hidden = false;
            return;
          }
          state.txDraftKey = null;
          state.txDraftSig = null;
          state.modalBusy = false;
          showToast('Transaksi ' + data.transaction_number + ' tersimpan.');
          state.selectedDate = H.todayWib();
          state.dashWorkerTab = 'all';
          state.dashPage = 0;
          switchSection('dash');
          openDetailModal(data.id);
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus. Tekan simpan lagi — transaksi tidak akan ganda.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          saveBtn.disabled = false;
          saveBtn.textContent = 'Simpan Transaksi';
        }
      }
    });

    openModal(
      'Catat Transaksi (Admin)',
      [
        alertBox,
        H.el('div', { className: 'field' }, [H.el('label', { for: 'admNewBuyer', text: 'Nama pembeli' }), buyerInput, buyerErr]),
        itemsStack,
        H.el('button', { type: 'button', className: 'btn-secondary', style: { width: '100%', marginBottom: '12px' }, text: '+ Tambah Item Lain', onClick: addRow }),
        H.el('div', { className: 'field' }, [H.el('label', { for: 'admNewNotes', text: 'Catatan (opsional)' }), notesInput])
      ],
      [
        H.el('div', { className: 'total-bar' }, [H.el('span', { className: 'total-bar-label', text: 'Total' }), totalValEl]),
        saveBtn
      ]
    );
  }

  function openConfirmFullPayModal(tx) {
    state.payDraftKey = null;
    state.payDraftSig = null;
    const rem = Number(tx.remaining_amount);
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const methodSel = createMethodSelector('cash', () => { alertBox.hidden = true; });
    const backBtn = H.el('button', { type: 'button', className: 'btn-secondary', text: 'Batal', onClick: () => openDetailModal(tx.id) });
    const okBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      text: 'Ya, Lunas',
      onClick: async () => {
        if (state.modalBusy) return;
        const method = methodSel.getValue();
        const sig = JSON.stringify({ txId: tx.id, amount: rem, note: null, method });
        if (state.payDraftSig !== sig || !state.payDraftKey) {
          state.payDraftSig = sig;
          state.payDraftKey = H.generateUuid();
        }
        state.modalBusy = true;
        okBtn.disabled = true;
        backBtn.disabled = true;
        methodSel.setDisabled(true);
        okBtn.textContent = 'Memproses...';
        try {
          const { error } = await state.client.rpc('record_payment', {
            p_idempotency_key: state.payDraftKey,
            p_transaction_id: tx.id,
            p_amount: rem,
            p_note: null,
            p_payment_method: method
          });
          if (error) {
            alertBox.textContent = H.mapRpcError(error).message;
            alertBox.hidden = false;
            return;
          }
          state.payDraftKey = null;
          state.payDraftSig = null;
          state.modalBusy = false;
          showToast('Transaksi ditandai Lunas.');
          refreshCurrentSection();
          openDetailModal(tx.id);
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus. Coba ulang — tidak akan tercatat ganda.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          okBtn.disabled = false;
          backBtn.disabled = false;
          methodSel.setDisabled(false);
          okBtn.textContent = 'Ya, Lunas';
        }
      }
    });

    openModal('Konfirmasi Pelunasan', [
      alertBox,
      H.el('div', { className: 'field' }, [H.el('label', { text: 'Metode pembayaran' }), methodSel.node]),
      H.el('div', { className: 'detail-box' }, [
        H.el('div', { className: 'detail-row' }, [H.el('span', { className: 'info-label', text: 'Nota' }), H.el('span', { className: 'detail-row-val', text: tx.transaction_number })]),
        H.el('div', { className: 'detail-row' }, [H.el('span', { className: 'info-label', text: 'Pembeli' }), H.el('span', { className: 'detail-row-val', text: tx.buyer_name })]),
        H.el('div', { className: 'detail-row' }, [H.el('span', { className: 'info-label', text: 'Nominal Lunas' }), H.el('span', { className: 'detail-row-val', style: { color: '#047857' }, text: H.formatRupiah(rem) })])
      ])
    ], [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, okBtn])]);
  }

  function qrisReadableError(error, fallback) {
    const raw = String((error && error.message) || '');
    const m = raw.match(/^(UNAUTHORIZED|FORBIDDEN|INVALID_INPUT|INVALID_STATE|OVERPAYMENT|NOT_FOUND|IDEMPOTENCY_CONFLICT|QRIS_CODE_FULL):\s*(.+)$/);
    if (m && m[2]) return m[2];
    const mapped = H.mapSupabaseError(error);
    return (mapped && mapped.message) || fallback;
  }

  function openQrisShareModal(resData) {
    const qrisWa = global.BKQrisWa;
    const remAfter = Math.trunc(Number(resData.remaining_amount) || 0);
    const baseAmt = Math.trunc(Number(resData.amount) || 0);
    const uniqueCode = Math.trunc(Number(resData.qris_unique_code) || 0);
    const totalPaid = Math.trunc(Number(resData.qris_total_amount) || (baseAmt + uniqueCode));
    const txTotal = Math.trunc(Number(resData.total_amount) || 0);
    const nominalLabel = typeof qrisWa.getNominalLabel === 'function'
      ? qrisWa.getNominalLabel(baseAmt, remAfter, txTotal)
      : (remAfter > 0 ? 'Nominal Cicilan' : 'Nominal Nota');
    const showTotalNota = txTotal > 0 && (remAfter > 0 || (baseAmt > 0 && baseAmt < txTotal));

    const waMessage = qrisWa.buildQrisWaMessage({
      transactionNumber: resData.transaction_number,
      baseAmount: baseAmt,
      uniqueCode: uniqueCode,
      totalAmount: totalPaid,
      remainingAmount: remAfter,
      totalTxAmount: txTotal,
      baristaName: resData.barista_name,
      receivedAt: resData.received_at
    });
    const waUrl = qrisWa.buildOwnerWaUrl(waMessage);

    const statusInfo = H.el('div', {
      className: 'alert is-info',
      text: 'Pembayaran QRIS tersimpan. ' + (remAfter > 0 ? 'Sisa tagihan: ' + qrisWa.formatRupiah(remAfter) + '.' : 'Status nota: Lunas.')
    });

    const summaryBox = H.el('div', {
      style: {
        border: '1px solid #d7e3dc',
        borderRadius: '10px',
        padding: '12px',
        marginBottom: '12px',
        background: '#f7fbf8',
        fontSize: '13.5px',
        lineHeight: '1.6'
      }
    }, [
      H.el('div', { text: 'Nota: ' + (resData.transaction_number || '-') }),
      showTotalNota ? H.el('div', { text: 'Total Nota: ' + qrisWa.formatRupiah(txTotal) }) : null,
      H.el('div', { text: nominalLabel + ': ' + qrisWa.formatRupiah(baseAmt) }),
      H.el('div', { text: 'Kode Unik: +' + qrisWa.formatRupiah(uniqueCode) }),
      H.el('div', { style: { fontWeight: '700' }, text: 'Total Dibayar (QRIS): ' + qrisWa.formatRupiah(totalPaid) })
    ].filter(Boolean));

    const previewMsg = H.el('pre', {
      style: {
        margin: '0 0 10px 0',
        padding: '10px 12px',
        borderRadius: '8px',
        background: '#f3f4f6',
        border: '1px solid #e5e7eb',
        fontSize: '12.5px',
        lineHeight: '1.5',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontFamily: 'inherit'
      },
      text: waMessage
    });

    const copyNote = H.el('p', {
      style: { margin: '0 0 8px 0', fontSize: '12.5px', color: '#4b5563' },
      text: 'Lampirkan foto SS bukti pembayaran langsung di chat WhatsApp sebelum menekan Kirim.'
    });

    const copyBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { width: '100%', minHeight: '44px' },
      text: 'Salin Pesan',
      onClick: async () => {
        const ok = await qrisWa.copyText(waMessage);
        copyBtn.textContent = ok ? 'Pesan Tersalin' : 'Gagal Menyalin — Salin Manual';
        showToast(ok ? 'Pesan laporan disalin' : 'Gagal menyalin pesan', ok ? 'success' : 'error');
      }
    });

    const actionNodes = [];
    if (waUrl) {
      actionNodes.push(
        H.el('a', {
          className: 'btn-qris',
          href: waUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          style: {
            width: '100%',
            minHeight: '44px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            textDecoration: 'none',
            boxSizing: 'border-box'
          },
          text: 'Bagikan ke WA Owner'
        })
      );
    } else {
      actionNodes.push(
        H.el('div', {
          className: 'alert is-error',
          role: 'alert',
          text: 'Nomor WA owner belum diisi di assets/js/qris-wa.js (ganti 628XXXXXXXXXX). Sementara gunakan tombol Salin Pesan.'
        })
      );
    }
    actionNodes.push(copyBtn);

    const doneBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { width: '100%', minHeight: '44px' },
      text: 'Selesai',
      onClick: () => closeModal(true)
    });

    openModal(
      'Kirim Bukti WA · ' + (resData.transaction_number || ''),
      [
        statusInfo,
        summaryBox,
        previewMsg,
        copyNote,
        H.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, actionNodes)
      ],
      [doneBtn]
    );
  }

  function openQrisModal(tx) {
    state.payDraftKey = null;
    state.payDraftSig = null;

    const remRaw = Number(tx && tx.remaining_amount);
    const rem = Number.isSafeInteger(remRaw) && remRaw > 0 ? remRaw : 0;
    let activeTicket = null;
    let reserveBusy = false;
    let reserveSeq = 0;
    let confirmed = false;
    let closed = false;
    let qrisTimer = null;
    let qrisExpiredOnce = false;
    let saveAttempted = false;

    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });

    const lockedAmtValue = H.el('div', {
      style: {
        fontSize: '22px',
        fontWeight: '700',
        color: '#0f172a',
        letterSpacing: '0.2px',
        fontVariantNumeric: 'tabular-nums',
        lineHeight: '1.25'
      },
      text: rem > 0 ? H.formatRupiah(rem) : 'Rp0'
    });

    const lockedAmtBox = H.el('div', {
      'aria-label': 'Nominal nota terkunci sebesar ' + (rem > 0 ? H.formatRupiah(rem) : 'Rp0'),
      style: {
        border: '1px solid #cbd5e1',
        borderRadius: '10px',
        padding: '12px 14px',
        background: '#f8fafc',
        marginBottom: '12px',
        userSelect: 'none'
      }
    }, [
      H.el('div', {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          marginBottom: '4px'
        }
      }, [
        H.el('span', {
          style: { fontSize: '12.5px', fontWeight: '600', color: '#475569' },
          text: 'Nominal Nota (Sisa Tagihan)'
        }),
        H.el('span', {
          style: {
            fontSize: '11px',
            fontWeight: '700',
            color: '#334155',
            background: '#e2e8f0',
            borderRadius: '999px',
            padding: '2px 8px'
          },
          text: 'Terkunci'
        })
      ]),
      lockedAmtValue,
      H.el('div', {
        style: { fontSize: '11.5px', color: '#64748b', marginTop: '4px', lineHeight: '1.4' },
        text: 'Tidak bisa diubah manual. Untuk pembayaran sebagian, gunakan tombol Bayar Cicil.'
      })
    ]);

    const canvas = H.el('canvas', { className: 'qris-canvas', 'aria-label': 'Kode QRIS pembayaran' });
    const amtDisplay = H.el('div', { className: 'qris-amount', text: '' });
    const breakdownDisplay = H.el('div', {
      style: { fontSize: '13px', fontWeight: '600', marginBottom: '4px', color: '#1f2937' },
      text: ''
    });
    const expiryDisplay = H.el('div', {
      className: 'qris-timer',
      role: 'status',
      'aria-live': 'off'
    }, [
      H.el('span', { className: 'qris-timer-value', text: '' }),
      H.el('span', { className: 'qris-timer-meta', text: '' })
    ]);
    const previewBox = H.el('div', { className: 'qris-preview', hidden: true }, [
      H.el('div', { className: 'qris-label', text: 'Total yang harus dibayar (sudah termasuk kode unik)' }),
      amtDisplay,
      breakdownDisplay,
      expiryDisplay,
      canvas,
      H.el('div', {
        className: 'alert is-info',
        style: { marginTop: '10px', marginBottom: '0', textAlign: 'left' },
        text: 'Pastikan pembeli menunjukkan SS bukti bayar dengan nominal unik di atas sebelum menekan "Sudah Masuk, Simpan Bayar".'
      })
    ]);

    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      style: { minHeight: '44px' },
      text: 'Sudah Masuk, Simpan Bayar',
      disabled: true
    });
    const backBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { minHeight: '44px' },
      text: 'Kembali',
      onClick: () => {
        closed = true;
        reserveSeq += 1;
        stopQrisTimer();
        openDetailModal(tx.id);
      }
    });

    const showBtn = H.el('button', {
      type: 'button',
      className: 'btn-qris',
      style: { width: '100%', minHeight: '44px' },
      text: 'Tampilkan QRIS & Kode Unik',
      disabled: rem <= 0
    });

    function stopQrisTimer() {
      if (qrisTimer) {
        qrisTimer.stop();
        qrisTimer = null;
      }
    }

    function enterGraceRetry(serverIso) {
      previewBox.hidden = true;
      previewBox.style.display = 'none';
      showBtn.hidden = true;
      showBtn.style.display = 'none';
      showBtn.disabled = true;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Coba Konfirmasi Lagi';
      const batas = serverIso && global.BKQrisWa && typeof global.BKQrisWa.formatJamWib === 'function'
        ? global.BKQrisWa.formatJamWib(serverIso)
        : '';
      alertBox.textContent = 'Waktu tampil QRIS habis, tetapi simpan sebelumnya sempat terputus. Tekan "Coba Konfirmasi Lagi"' + (batas ? ' sebelum pukul ' + batas : '') + ' (tidak akan tercatat ganda) atau cek riwayat nota.';
      alertBox.hidden = false;
    }

    function getIdleShowLabel() {
      return qrisExpiredOnce ? 'Buat QRIS Baru' : 'Tampilkan QRIS & Kode Unik';
    }

    function hidePreview(resetDraft) {
      stopQrisTimer();
      activeTicket = null;
      saveAttempted = false;
      if (resetDraft) {
        state.payDraftKey = null;
        state.payDraftSig = null;
      }
      previewBox.hidden = true;
      previewBox.style.display = 'none';
      showBtn.hidden = false;
      showBtn.style.display = '';
      showBtn.textContent = getIdleShowLabel();
      showBtn.disabled = rem <= 0;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
    }

    function handleTimerExpire(info) {
      if (confirmed || closed) return;
      if (state.modalBusy) {
        if (qrisTimer) qrisTimer.setWaitingText('Sisa waktu: 00:00 (Menunggu server...)');
        return;
      }
      if (saveAttempted && info && info.serverExpiresAt && qrisTimer && !qrisTimer.isServerExpired()) {
        enterGraceRetry(info.serverExpiresAt);
        return;
      }
      qrisExpiredOnce = true;
      hidePreview(true);
      alertBox.textContent = saveAttempted
        ? 'Waktu QRIS habis setelah simpan sempat terputus. Cek riwayat nota dulu — jika pembeli sudah transfer tetapi belum tercatat, hubungi Admin untuk cek mutasi.'
        : 'Waktu QRIS 15 menit sudah habis. Jika pembeli belum transfer, tekan "Buat QRIS Baru". Jika sudah terlanjur transfer, jangan buat kode baru — hubungi Admin untuk cek mutasi.';
      alertBox.hidden = false;
    }

    showBtn.addEventListener('click', async () => {
      if (reserveBusy || state.modalBusy || confirmed || closed) return;
      alertBox.hidden = true;
      if (rem <= 0) {
        alertBox.textContent = 'Nota ini tidak memiliki sisa tagihan yang bisa dibayar.';
        alertBox.hidden = false;
        hidePreview(true);
        return;
      }
      if (!global.BKQris || typeof global.BKQris.buildDynamicQris !== 'function') {
        alertBox.textContent = 'Modul QRIS belum termuat. Muat ulang halaman.';
        alertBox.hidden = false;
        return;
      }
      if (!global.BKQrisWa || typeof global.BKQrisWa.buildQrisWaMessage !== 'function' || typeof global.BKQrisWa.createQrisTimer !== 'function') {
        alertBox.textContent = 'Modul QRIS belum terbaru. Muat ulang halaman.';
        alertBox.hidden = false;
        return;
      }

      const seq = ++reserveSeq;
      reserveBusy = true;
      showBtn.disabled = true;
      saveBtn.disabled = true;
      showBtn.textContent = 'Membuat Kode Unik...';

      try {
        const { data, error } = await state.client.rpc('reserve_qris_unique_code', {
          p_transaction_id: tx.id,
          p_amount: rem
        });
        if (seq !== reserveSeq || closed || !previewBox.isConnected) return;
        if (error) {
          hidePreview(true);
          alertBox.textContent = qrisReadableError(error, 'Gagal membuat kode unik QRIS.');
          alertBox.hidden = false;
          return;
        }

        const baseAmt = Number(data && data.base_amount);
        const uniqueCode = Number(data && data.unique_code);
        const totalAmt = Number(data && data.total_amount);
        if (
          !data || !data.ticket_id ||
          !Number.isSafeInteger(baseAmt) || baseAmt !== rem ||
          !Number.isSafeInteger(uniqueCode) || uniqueCode < 1 || uniqueCode > 999 ||
          !Number.isSafeInteger(totalAmt) || totalAmt !== baseAmt + uniqueCode
        ) {
          hidePreview(true);
          alertBox.textContent = 'Data kode unik dari server tidak sesuai. Muat ulang nota lalu coba lagi.';
          alertBox.hidden = false;
          return;
        }

        if (global.BKPaymentSettings && typeof global.BKPaymentSettings.ensureLoaded === 'function') {
          const psRes = await global.BKPaymentSettings.ensureLoaded(state.client);
          if (!psRes.ok && !psRes.usedCache) {
            alertBox.textContent = psRes.error || 'Pengaturan QRIS gagal dimuat dari server.';
            alertBox.hidden = false;
            return;
          }
        }
        const payload = global.BKQris.buildDynamicQris(totalAmt);
        global.BKQris.renderQrToCanvas(canvas, payload, 240);

        if (!activeTicket || activeTicket.ticket_id !== data.ticket_id) {
          state.payDraftKey = null;
          state.payDraftSig = null;
        }
        stopQrisTimer();
        saveAttempted = false;
        qrisExpiredOnce = false;
        activeTicket = {
          ticket_id: data.ticket_id,
          base_amount: baseAmt,
          unique_code: uniqueCode,
          total_amount: totalAmt,
          expires_at: data.expires_at,
          display_expires_at: data.display_expires_at || data.expires_at,
          server_now: data.server_now || null
        };

        amtDisplay.textContent = global.BKQrisWa.formatRupiah(totalAmt);
        breakdownDisplay.textContent = 'Nominal Nota: ' + global.BKQrisWa.formatRupiah(baseAmt) + ' • Kode Unik: +' + global.BKQrisWa.formatRupiah(uniqueCode);
        previewBox.removeAttribute('hidden');
        previewBox.hidden = false;
        previewBox.style.display = 'block';
        showBtn.hidden = true;
        showBtn.style.display = 'none';
        showBtn.disabled = true;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
        qrisTimer = global.BKQrisWa.createQrisTimer({
          element: expiryDisplay,
          expiresAt: activeTicket.expires_at,
          displayExpiresAt: activeTicket.display_expires_at,
          serverNow: activeTicket.server_now,
          onExpire: handleTimerExpire
        });
      } catch (err) {
        if (seq !== reserveSeq || closed || !previewBox.isConnected) return;
        hidePreview(true);
        alertBox.textContent = err && err.message ? err.message : 'Koneksi terputus saat membuat kode unik QRIS.';
        alertBox.hidden = false;
      } finally {
        reserveBusy = false;
        if (!closed && !confirmed) {
          showBtn.textContent = getIdleShowLabel();
          if (!activeTicket) {
            showBtn.hidden = false;
            showBtn.style.display = '';
            showBtn.disabled = rem <= 0;
            saveBtn.disabled = true;
          } else {
            showBtn.hidden = true;
            showBtn.style.display = 'none';
            showBtn.disabled = true;
          }
        }
      }
    });

    saveBtn.addEventListener('click', async () => {
      if (state.modalBusy || reserveBusy || !activeTicket || confirmed || closed) return;
      alertBox.hidden = true;
      const sig = JSON.stringify({ ticketId: activeTicket.ticket_id, note: null });
      if (!state.payDraftKey || state.payDraftSig !== sig) {
        state.payDraftKey = H.generateUuid();
        state.payDraftSig = sig;
      }

      saveAttempted = true;
      state.modalBusy = true;
      saveBtn.disabled = true;
      backBtn.disabled = true;
      showBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';

      let savedData = null;
      let gotNetworkErr = false;
      try {
        const { data, error } = await state.client.rpc('confirm_qris_payment', {
          p_idempotency_key: state.payDraftKey,
          p_ticket_id: activeTicket.ticket_id,
          p_note: null
        });
        if (error) {
          saveAttempted = false;
          const msg = qrisReadableError(error, 'Gagal menyimpan pembayaran QRIS.');
          if (/kedaluwarsa|dibatalkan|sudah dikonfirmasi|sudah lunas|tidak valid|tidak ditemukan/i.test(msg)) {
            if (/kedaluwarsa/i.test(msg)) qrisExpiredOnce = true;
            hidePreview(true);
          }
          alertBox.textContent = msg;
          alertBox.hidden = false;
          return;
        }

        savedData = data || {
          transaction_number: tx.transaction_number,
          amount: activeTicket.base_amount,
          qris_unique_code: activeTicket.unique_code,
          qris_total_amount: activeTicket.total_amount,
          remaining_amount: Math.max(0, rem - activeTicket.base_amount),
          barista_name: 'Super Admin',
          received_at: new Date().toISOString()
        };

        confirmed = true;
        closed = true;
        stopQrisTimer();
        state.payDraftKey = null;
        state.payDraftSig = null;
      } catch (_err) {
        gotNetworkErr = true;
        alertBox.textContent = 'Koneksi terputus. Coba ulang — tidak akan tercatat ganda.';
        alertBox.hidden = false;
        return;
      } finally {
        state.modalBusy = false;
        if (!confirmed && !closed) {
          backBtn.disabled = false;
          const dispExp = Boolean(qrisTimer && qrisTimer.isDisplayExpired());
          const srvExp = Boolean(qrisTimer && qrisTimer.isServerExpired());
          if (!activeTicket) {
            showBtn.hidden = false;
            showBtn.style.display = '';
            showBtn.textContent = getIdleShowLabel();
            showBtn.disabled = rem <= 0;
            saveBtn.disabled = true;
            saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
          } else if (dispExp) {
            if (srvExp) {
              qrisExpiredOnce = true;
              hidePreview(true);
              alertBox.textContent = gotNetworkErr
                ? 'Waktu QRIS habis dan koneksi terputus saat menyimpan. Cek riwayat nota dulu — jika pembeli sudah transfer tetapi belum tercatat, hubungi Admin untuk cek mutasi.'
                : 'Waktu QRIS sudah habis. Cek riwayat nota atau hubungi Admin jika pembeli sudah transfer.';
              alertBox.hidden = false;
            } else {
              enterGraceRetry(qrisTimer ? qrisTimer.getServerExpiresAtIso() : '');
            }
          } else {
            showBtn.hidden = true;
            showBtn.style.display = 'none';
            showBtn.disabled = true;
            saveBtn.disabled = false;
            saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
          }
        }
      }

      if (!savedData) return;

      try {
        showToast('Pembayaran QRIS tersimpan', 'success');
      } catch (_toastErr) {
        // Toast opsional
      }
      try {
        if (typeof refreshCurrentSection === 'function') {
          Promise.resolve(refreshCurrentSection()).catch(() => {});
        }
      } catch (_refreshErr) {
        // Refresh latar tidak boleh membatalkan status sukses
      }
      try {
        openQrisShareModal(savedData);
      } catch (_uiErr) {
        backBtn.disabled = false;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Sudah Tersimpan';
        alertBox.textContent = 'Pembayaran QRIS sudah tersimpan, tetapi layar bukti WA gagal dibuka. Tutup modal lalu segarkan halaman.';
        alertBox.hidden = false;
      }
    });

    if (rem <= 0) {
      alertBox.textContent = 'Nota ini tidak memiliki sisa tagihan yang bisa dibayar.';
      alertBox.hidden = false;
    }

    openModal(
      'QRIS · ' + tx.transaction_number,
      [
        alertBox,
        lockedAmtBox,
        showBtn,
        previewBox
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, saveBtn])]
    );
  }

  function openInstallmentModal(tx) {
    // qris-cicil-v1
    state.payDraftKey = null;
    state.payDraftSig = null;

    const remRaw = Number(tx && tx.remaining_amount);
    const rem = Number.isSafeInteger(remRaw) && remRaw > 0 ? remRaw : 0;
    let activeTicket = null;
    let reserveBusy = false;
    let reserveSeq = 0;
    let confirmed = false;
    let closed = false;
    let qrisTimer = null;
    let qrisExpiredOnce = false;
    let saveAttempted = false;

    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const amtInput = H.el('input', {
      id: 'admPayAmt',
      type: 'text',
      inputmode: 'numeric',
      className: 'input',
      placeholder: 'Nominal bayar',
      disabled: rem <= 0
    });
    const amtErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
    const noteInput = H.el('input', {
      id: 'admPayNote',
      type: 'text',
      className: 'input',
      maxlength: '200',
      placeholder: 'Opsional',
      disabled: rem <= 0
    });
    const previewEl = H.el('div', {
      className: 'hint-text',
      style: { fontWeight: '700', color: '#3730A3' },
      text: 'Sisa tagihan saat ini: ' + H.formatRupiah(rem)
    });

    const canvas = H.el('canvas', { className: 'qris-canvas', 'aria-label': 'Kode QRIS cicilan' });
    const qrisAmtDisplay = H.el('div', { className: 'qris-amount', text: '' });
    const qrisBreakdownDisplay = H.el('div', {
      style: { fontSize: '13px', fontWeight: '600', marginBottom: '4px', color: '#1f2937' },
      text: ''
    });
    const qrisExpiryDisplay = H.el('div', {
      className: 'qris-timer',
      role: 'status',
      'aria-live': 'off'
    }, [
      H.el('span', { className: 'qris-timer-value', text: '' }),
      H.el('span', { className: 'qris-timer-meta', text: '' })
    ]);
    const qrisPreviewBox = H.el('div', { className: 'qris-preview', hidden: true, style: { display: 'none', marginTop: '10px' } }, [
      H.el('div', { className: 'qris-label', text: 'Total yang harus dibayar (sudah termasuk kode unik)' }),
      qrisAmtDisplay,
      qrisBreakdownDisplay,
      qrisExpiryDisplay,
      canvas,
      H.el('div', {
        className: 'alert is-info',
        style: { marginTop: '10px', marginBottom: '0', textAlign: 'left' },
        text: 'Pastikan pembeli menunjukkan SS bukti bayar dengan nominal unik di atas sebelum menekan "Sudah Masuk, Simpan Bayar".'
      })
    ]);

    const showQrisBtn = H.el('button', {
      type: 'button',
      className: 'btn-qris',
      hidden: true,
      style: { width: '100%', minHeight: '44px', marginTop: '10px', display: 'none' },
      text: 'Tampilkan QRIS & Kode Unik',
      disabled: rem <= 0
    });

    const backBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { minHeight: '44px' },
      text: 'Kembali',
      onClick: () => {
        if (state.modalBusy) return;
        closed = true;
        reserveSeq += 1;
        stopQrisTimer();
        openDetailModal(tx.id);
      }
    });
    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      style: { minHeight: '44px' },
      text: 'Simpan Bayar',
      disabled: rem <= 0
    });

    const methodSel = createMethodSelector('cash', () => {
      alertBox.hidden = true;
      amtErr.hidden = true;
      amtInput.removeAttribute('aria-invalid');
      syncMethodUi();
    });

    function setInputsDisabled(flag) {
      amtInput.disabled = flag || rem <= 0;
      noteInput.disabled = flag || rem <= 0;
      methodSel.setDisabled(flag || rem <= 0);
    }

    function stopQrisTimer() {
      if (qrisTimer) {
        qrisTimer.stop();
        qrisTimer = null;
      }
    }

    function getIdleShowLabel() {
      return qrisExpiredOnce ? 'Buat QRIS Baru' : 'Tampilkan QRIS & Kode Unik';
    }

    function enterGraceRetry(serverIso) {
      qrisPreviewBox.hidden = true;
      qrisPreviewBox.style.display = 'none';
      showQrisBtn.hidden = true;
      showQrisBtn.style.display = 'none';
      showQrisBtn.disabled = true;
      setInputsDisabled(true);
      saveBtn.disabled = false;
      saveBtn.textContent = 'Coba Konfirmasi Lagi';
      const batas = serverIso && global.BKQrisWa && typeof global.BKQrisWa.formatJamWib === 'function'
        ? global.BKQrisWa.formatJamWib(serverIso)
        : '';
      alertBox.textContent = 'Waktu tampil QRIS habis, tetapi simpan sebelumnya sempat terputus. Tekan "Coba Konfirmasi Lagi"' + (batas ? ' sebelum pukul ' + batas : '') + ' (tidak akan tercatat ganda) atau cek riwayat nota.';
      alertBox.hidden = false;
    }

    function hideQrisPreview(resetDraft) {
      stopQrisTimer();
      activeTicket = null;
      saveAttempted = false;
      if (resetDraft) {
        state.payDraftKey = null;
        state.payDraftSig = null;
      }
      qrisPreviewBox.hidden = true;
      qrisPreviewBox.style.display = 'none';
      const isQris = methodSel.getValue() === 'qris';
      if (isQris && !confirmed) {
        showQrisBtn.hidden = false;
        showQrisBtn.style.display = '';
        showQrisBtn.textContent = getIdleShowLabel();
        showQrisBtn.disabled = rem <= 0 || reserveBusy || state.modalBusy;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
      } else {
        showQrisBtn.hidden = true;
        showQrisBtn.style.display = 'none';
        showQrisBtn.disabled = true;
        saveBtn.disabled = rem <= 0 || state.modalBusy || confirmed;
        saveBtn.textContent = 'Simpan Bayar';
      }
    }

    function handleTimerExpire(info) {
      if (confirmed || closed) return;
      if (state.modalBusy) {
        if (qrisTimer) qrisTimer.setWaitingText('Sisa waktu: 00:00 (Menunggu server...)');
        return;
      }
      if (saveAttempted && info && info.serverExpiresAt && qrisTimer && !qrisTimer.isServerExpired()) {
        enterGraceRetry(info.serverExpiresAt);
        return;
      }
      qrisExpiredOnce = true;
      hideQrisPreview(true);
      setInputsDisabled(false);
      alertBox.textContent = saveAttempted
        ? 'Waktu QRIS habis setelah simpan sempat terputus. Cek riwayat nota dulu — jika pembeli sudah transfer tetapi belum tercatat, hubungi Admin untuk cek mutasi.'
        : 'Waktu QRIS 15 menit sudah habis. Jika pembeli belum transfer, tekan "Buat QRIS Baru". Jika sudah terlanjur transfer, jangan buat kode baru — hubungi Admin untuk cek mutasi.';
      alertBox.hidden = false;
    }

    function syncMethodUi() {
      reserveSeq += 1;
      reserveBusy = false;
      qrisExpiredOnce = false;
      showQrisBtn.textContent = 'Tampilkan QRIS & Kode Unik';
      const isQris = methodSel.getValue() === 'qris';
      saveBtn.textContent = isQris ? 'Sudah Masuk, Simpan Bayar' : 'Simpan Bayar';
      hideQrisPreview(true);
    }

    function updatePreview() {
      const parsed = H.parseRupiahInput(amtInput.value, 1, rem);
      if (parsed.valid) {
        const after = rem - parsed.value;
        previewEl.textContent =
          after === 0
            ? 'Setelah pembayaran ini: LUNAS (Sisa Rp0).'
            : 'Sisa setelah bayar: ' + H.formatRupiah(after);
        previewEl.style.color = after === 0 ? '#047857' : '#3730A3';
      } else {
        previewEl.textContent = 'Sisa tagihan saat ini: ' + H.formatRupiah(rem);
        previewEl.style.color = '#3730A3';
      }
    }

    amtInput.addEventListener('input', () => {
      amtErr.hidden = true;
      amtInput.removeAttribute('aria-invalid');
      alertBox.hidden = true;
      updatePreview();
      if (methodSel.getValue() === 'qris') {
        reserveSeq += 1;
        reserveBusy = false;
        qrisExpiredOnce = false;
        showQrisBtn.textContent = 'Tampilkan QRIS & Kode Unik';
        hideQrisPreview(true);
      }
    });
    noteInput.addEventListener('input', () => {
      alertBox.hidden = true;
    });

    showQrisBtn.addEventListener('click', async () => {
      if (reserveBusy || state.modalBusy || confirmed || closed) return;
      alertBox.hidden = true;
      amtErr.hidden = true;
      amtInput.removeAttribute('aria-invalid');

      const parsed = H.parseRupiahInput(amtInput.value, 1, rem);
      if (!parsed.valid) {
        amtInput.setAttribute('aria-invalid', 'true');
        amtErr.textContent = parsed.error;
        amtErr.hidden = false;
        amtInput.focus();
        hideQrisPreview(true);
        return;
      }
      if (!global.BKQris || typeof global.BKQris.buildDynamicQris !== 'function') {
        alertBox.textContent = 'Modul QRIS belum termuat. Muat ulang halaman.';
        alertBox.hidden = false;
        return;
      }
      if (!global.BKQrisWa || typeof global.BKQrisWa.buildQrisWaMessage !== 'function' || typeof global.BKQrisWa.createQrisTimer !== 'function') {
        alertBox.textContent = 'Modul QRIS belum terbaru. Muat ulang halaman.';
        alertBox.hidden = false;
        return;
      }

      const targetAmount = parsed.value;
      const seq = ++reserveSeq;
      reserveBusy = true;
      showQrisBtn.disabled = true;
      saveBtn.disabled = true;
      setInputsDisabled(true);
      showQrisBtn.textContent = 'Membuat Kode Unik...';

      try {
        const { data, error } = await state.client.rpc('reserve_qris_unique_code', {
          p_transaction_id: tx.id,
          p_amount: targetAmount
        });
        if (seq !== reserveSeq || closed || !qrisPreviewBox.isConnected) return;
        if (error) {
          hideQrisPreview(true);
          alertBox.textContent = qrisReadableError(error, 'Gagal membuat kode unik QRIS.');
          alertBox.hidden = false;
          return;
        }

        const baseAmt = Number(data && data.base_amount);
        const uniqueCode = Number(data && data.unique_code);
        const totalAmt = Number(data && data.total_amount);
        if (
          !data || !data.ticket_id ||
          !Number.isSafeInteger(baseAmt) || baseAmt !== targetAmount ||
          !Number.isSafeInteger(uniqueCode) || uniqueCode < 1 || uniqueCode > 999 ||
          !Number.isSafeInteger(totalAmt) || totalAmt !== baseAmt + uniqueCode
        ) {
          hideQrisPreview(true);
          alertBox.textContent = 'Data kode unik dari server tidak sesuai. Muat ulang nota lalu coba lagi.';
          alertBox.hidden = false;
          return;
        }

        if (global.BKPaymentSettings && typeof global.BKPaymentSettings.ensureLoaded === 'function') {
          const psRes = await global.BKPaymentSettings.ensureLoaded(state.client);
          if (!psRes.ok && !psRes.usedCache) {
            alertBox.textContent = psRes.error || 'Pengaturan QRIS gagal dimuat dari server.';
            alertBox.hidden = false;
            return;
          }
        }
        const payload = global.BKQris.buildDynamicQris(totalAmt);
        global.BKQris.renderQrToCanvas(canvas, payload, 240);

        if (!activeTicket || activeTicket.ticket_id !== data.ticket_id) {
          state.payDraftKey = null;
          state.payDraftSig = null;
        }
        stopQrisTimer();
        saveAttempted = false;
        qrisExpiredOnce = false;
        activeTicket = {
          ticket_id: data.ticket_id,
          base_amount: baseAmt,
          unique_code: uniqueCode,
          total_amount: totalAmt,
          expires_at: data.expires_at,
          display_expires_at: data.display_expires_at || data.expires_at,
          server_now: data.server_now || null
        };

        const lbl = baseAmt === rem ? 'Nominal Pelunasan: ' : 'Nominal Cicilan: ';
        qrisAmtDisplay.textContent = global.BKQrisWa.formatRupiah(totalAmt);
        qrisBreakdownDisplay.textContent = lbl + global.BKQrisWa.formatRupiah(baseAmt) + ' • Kode Unik: +' + global.BKQrisWa.formatRupiah(uniqueCode);
        qrisPreviewBox.removeAttribute('hidden');
        qrisPreviewBox.hidden = false;
        qrisPreviewBox.style.display = 'block';
        showQrisBtn.hidden = true;
        showQrisBtn.style.display = 'none';
        showQrisBtn.disabled = true;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
        qrisTimer = global.BKQrisWa.createQrisTimer({
          element: qrisExpiryDisplay,
          expiresAt: activeTicket.expires_at,
          displayExpiresAt: activeTicket.display_expires_at,
          serverNow: activeTicket.server_now,
          onExpire: handleTimerExpire
        });
      } catch (err) {
        if (seq !== reserveSeq || closed || !qrisPreviewBox.isConnected) return;
        hideQrisPreview(true);
        alertBox.textContent = String(err && err.message ? err.message : 'Koneksi terputus saat membuat kode unik QRIS.');
        alertBox.hidden = false;
      } finally {
        if (seq === reserveSeq) {
          reserveBusy = false;
          if (!closed && !confirmed) {
            setInputsDisabled(false);
            showQrisBtn.textContent = getIdleShowLabel();
            if (methodSel.getValue() === 'qris') {
              if (!activeTicket) {
                showQrisBtn.hidden = false;
                showQrisBtn.style.display = '';
                showQrisBtn.disabled = rem <= 0;
                saveBtn.disabled = true;
              } else {
                showQrisBtn.hidden = true;
                showQrisBtn.style.display = 'none';
                showQrisBtn.disabled = true;
                saveBtn.disabled = false;
              }
            }
          }
        }
      }
    });

    saveBtn.addEventListener('click', async () => {
      if (state.modalBusy || reserveBusy || confirmed || closed) return;
      alertBox.hidden = true;
      amtErr.hidden = true;
      amtInput.removeAttribute('aria-invalid');
      const parsed = H.parseRupiahInput(amtInput.value, 1, rem);
      if (!parsed.valid) {
        amtInput.setAttribute('aria-invalid', 'true');
        amtErr.textContent = parsed.error;
        amtErr.hidden = false;
        amtInput.focus();
        return;
      }
      const method = methodSel.getValue();
      const noteVal = noteInput.value.trim() || null;
      if (noteVal && noteVal.length > 200) {
        alertBox.textContent = 'Catatan pembayaran maksimal 200 karakter.';
        alertBox.hidden = false;
        return;
      }

      if (method === 'qris') {
        if (!activeTicket || activeTicket.base_amount !== parsed.value) {
          hideQrisPreview(true);
          alertBox.textContent = 'Tekan "Tampilkan QRIS & Kode Unik" terlebih dahulu untuk nominal ini.';
          alertBox.hidden = false;
          return;
        }
        const sig = JSON.stringify({ ticketId: activeTicket.ticket_id, note: noteVal });
        if (state.payDraftSig !== sig || !state.payDraftKey) {
          state.payDraftSig = sig;
          state.payDraftKey = H.generateUuid();
        }
        saveAttempted = true;
        state.modalBusy = true;
        saveBtn.disabled = true;
        backBtn.disabled = true;
        showQrisBtn.disabled = true;
        setInputsDisabled(true);
        saveBtn.textContent = 'Menyimpan...';

        let savedData = null;
        let gotNetworkErr = false;
        try {
          const { data, error } = await state.client.rpc('confirm_qris_payment', {
            p_idempotency_key: state.payDraftKey,
            p_ticket_id: activeTicket.ticket_id,
            p_note: noteVal
          });
          if (error) {
            saveAttempted = false;
            const msg = qrisReadableError(error, 'Gagal menyimpan pembayaran QRIS.');
            if (/kedaluwarsa|dibatalkan|sudah dikonfirmasi|sudah lunas|tidak valid|tidak ditemukan/i.test(msg)) {
              if (/kedaluwarsa/i.test(msg)) qrisExpiredOnce = true;
              hideQrisPreview(true);
            }
            alertBox.textContent = msg;
            alertBox.hidden = false;
            return;
          }
          savedData = data || {
            transaction_number: tx.transaction_number,
            amount: activeTicket.base_amount,
            qris_unique_code: activeTicket.unique_code,
            qris_total_amount: activeTicket.total_amount,
            remaining_amount: Math.max(0, rem - activeTicket.base_amount),
            barista_name: 'Super Admin',
            received_at: new Date().toISOString()
          };
          confirmed = true;
          closed = true;
          stopQrisTimer();
          state.payDraftKey = null;
          state.payDraftSig = null;
        } catch (_err) {
          gotNetworkErr = true;
          alertBox.textContent = 'Koneksi terputus. Coba ulang — tidak akan tercatat ganda.';
          alertBox.hidden = false;
          return;
        } finally {
          state.modalBusy = false;
          if (!confirmed && !closed) {
            backBtn.disabled = false;
            const dispExp = Boolean(qrisTimer && qrisTimer.isDisplayExpired());
            const srvExp = Boolean(qrisTimer && qrisTimer.isServerExpired());
            if (!activeTicket) {
              setInputsDisabled(false);
              showQrisBtn.hidden = false;
              showQrisBtn.style.display = '';
              showQrisBtn.textContent = getIdleShowLabel();
              showQrisBtn.disabled = rem <= 0;
              saveBtn.disabled = true;
              saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
            } else if (dispExp) {
              if (srvExp) {
                qrisExpiredOnce = true;
                hideQrisPreview(true);
                setInputsDisabled(false);
                alertBox.textContent = gotNetworkErr
                  ? 'Waktu QRIS habis dan koneksi terputus saat menyimpan. Cek riwayat nota dulu — jika pembeli sudah transfer tetapi belum tercatat, hubungi Admin untuk cek mutasi.'
                  : 'Waktu QRIS sudah habis. Cek riwayat nota atau hubungi Admin jika pembeli sudah transfer.';
                alertBox.hidden = false;
              } else {
                enterGraceRetry(qrisTimer ? qrisTimer.getServerExpiresAtIso() : '');
              }
            } else {
              setInputsDisabled(false);
              showQrisBtn.hidden = true;
              showQrisBtn.style.display = 'none';
              showQrisBtn.disabled = true;
              saveBtn.disabled = false;
              saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
            }
          }
        }

        if (!savedData) return;

        try {
          showToast(
            savedData.replayed
              ? 'Pembayaran QRIS sudah tercatat sebelumnya (tidak ganda).'
              : savedData.payment_status === 'paid'
                ? 'Cicilan terakhir QRIS diterima — Transaksi Lunas!'
                : 'Cicilan QRIS ' + H.formatRupiah(parsed.value) + ' tersimpan',
            'success'
          );
        } catch (_toastErr) {
          // Toast opsional
        }
        try {
          if (typeof refreshCurrentSection === 'function') {
            Promise.resolve(refreshCurrentSection()).catch(() => {});
          }
        } catch (_refreshErr) {
          // Refresh latar tidak membatalkan status sukses
        }
        try {
          openQrisShareModal(savedData);
        } catch (_uiErr) {
          backBtn.disabled = false;
          saveBtn.disabled = true;
          saveBtn.textContent = 'Sudah Tersimpan';
          alertBox.textContent = 'Pembayaran QRIS sudah tersimpan, tetapi layar bukti WA gagal dibuka. Tutup modal lalu segarkan halaman.';
          alertBox.hidden = false;
        }
        return;
      }

      const sig = JSON.stringify({ txId: tx.id, amount: parsed.value, note: noteVal, method });
      if (state.payDraftSig !== sig || !state.payDraftKey) {
        state.payDraftSig = sig;
        state.payDraftKey = H.generateUuid();
      }
      state.modalBusy = true;
      saveBtn.disabled = true;
      backBtn.disabled = true;
      setInputsDisabled(true);
      saveBtn.textContent = 'Menyimpan...';

      let savedOk = false;
      try {
        const { error } = await state.client.rpc('record_payment', {
          p_idempotency_key: state.payDraftKey,
          p_transaction_id: tx.id,
          p_amount: parsed.value,
          p_note: noteVal,
          p_payment_method: method
        });
        if (error) {
          alertBox.textContent = H.mapRpcError(error).message;
          alertBox.hidden = false;
          return;
        }
        savedOk = true;
        confirmed = true;
        closed = true;
        state.payDraftKey = null;
        state.payDraftSig = null;
      } catch (_err) {
        alertBox.textContent = 'Koneksi terputus. Coba ulang — tidak akan tercatat ganda.';
        alertBox.hidden = false;
        return;
      } finally {
        state.modalBusy = false;
        if (!confirmed && !closed) {
          saveBtn.disabled = rem <= 0;
          backBtn.disabled = false;
          setInputsDisabled(false);
          saveBtn.textContent = 'Simpan Bayar';
        }
      }

      if (!savedOk) return;

      try {
        showToast('Pembayaran tersimpan.');
      } catch (_toastErr) {
        // Toast opsional
      }
      try {
        if (typeof refreshCurrentSection === 'function') {
          Promise.resolve(refreshCurrentSection()).catch(() => {});
        }
      } catch (_refreshErr) {
        // Refresh latar tidak membatalkan status sukses
      }
      openDetailModal(tx.id);
    });

    if (rem <= 0) {
      alertBox.textContent = 'Nota ini tidak memiliki sisa tagihan yang bisa dibayar.';
      alertBox.hidden = false;
    }

    openModal('Bayar Cicil · ' + tx.transaction_number, [
      alertBox,
      H.el('div', { className: 'field' }, [
        H.el('label', { for: 'admPayAmt', text: 'Nominal (maks. ' + H.formatRupiah(rem) + ')' }),
        amtInput,
        amtErr,
        previewEl
      ]),
      H.el('div', { className: 'field' }, [
        H.el('label', { text: 'Metode pembayaran' }),
        methodSel.node,
        showQrisBtn,
        qrisPreviewBox
      ]),
      H.el('div', { className: 'field' }, [H.el('label', { for: 'admPayNote', text: 'Catatan (opsional)' }), noteInput])
    ], [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, saveBtn])]);
  }

  // =========================================================================
  // BIND EVENTS & INIT
  // =========================================================================
  function bindEvents() {
    dom.userAvatar.addEventListener('click', openAccountModal);
    if (dom.accountBtn) dom.accountBtn.addEventListener('click', openAccountModal);
    if (dom.auditBellBtn) {
      dom.auditBellBtn.addEventListener('click', () => {
        state.auditActionFilter = 'all';
        state.auditPage = 0;
        switchSection('audit');
      });
    }
    dom.refreshBtn.addEventListener('click', () => {
      refreshCurrentSection();
      showToast('Data disegarkan.');
    });

    if (dom.dashPrevDate) {
      dom.dashPrevDate.addEventListener('click', () => setSelectedDate(H.shiftDateStr(state.selectedDate, -1)));
    }
    if (dom.dashNextDate) {
      dom.dashNextDate.addEventListener('click', () => setSelectedDate(H.shiftDateStr(state.selectedDate, 1)));
    }
    if (dom.dashTodayBtn) {
      dom.dashTodayBtn.addEventListener('click', () => setSelectedDate(H.todayWib()));
    }
    if (dom.dashDateInput) {
      dom.dashDateInput.addEventListener('change', () => {
        const val = dom.dashDateInput.value;
        if (!H.isValidDateStr(val)) {
          dom.dashDateInput.value = state.selectedDate;
          return;
        }
        setSelectedDate(val);
      });
    }

    if (dom.dashQuickAdd) dom.dashQuickAdd.addEventListener('click', openNewTransactionModal);
    if (dom.dashQuickExport) dom.dashQuickExport.addEventListener('click', () => switchSection('report'));

    dom.dashSubtabTx.addEventListener('click', () => {
      state.dashSubTab = 'transactions';
      state.dashPage = 0;
      syncDashControls();
      loadDashList();
    });
    dom.dashSubtabItems.addEventListener('click', () => {
      state.dashSubTab = 'items';
      state.dashPage = 0;
      syncDashControls();
      loadDashList();
    });

    dom.dashSearch.addEventListener('input', () => {
      dom.dashSearchClear.hidden = dom.dashSearch.value.length === 0;
      clearTimeout(state.dashSearchTimer);
      state.dashSearchTimer = setTimeout(() => {
        state.dashSearch = dom.dashSearch.value;
        state.dashPage = 0;
        loadDashList();
      }, 300);
    });
    dom.dashSearchClear.addEventListener('click', () => {
      dom.dashSearch.value = '';
      dom.dashSearchClear.hidden = true;
      state.dashSearch = '';
      state.dashPage = 0;
      loadDashList();
    });
    dom.dashPrevPage.addEventListener('click', () => {
      if (state.dashPage <= 0) return;
      state.dashPage -= 1;
      loadDashList();
    });
    dom.dashNextPage.addEventListener('click', () => {
      if (!state.dashHasNext) return;
      state.dashPage += 1;
      loadDashList();
    });

    dom.debtSearch.addEventListener('input', () => {
      dom.debtSearchClear.hidden = dom.debtSearch.value.length === 0;
      clearTimeout(state.debtSearchTimer);
      state.debtSearchTimer = setTimeout(() => {
        state.debtSearch = dom.debtSearch.value;
        state.debtPage = 0;
        loadDebtSection();
      }, 300);
    });
    dom.debtSearchClear.addEventListener('click', () => {
      dom.debtSearch.value = '';
      dom.debtSearchClear.hidden = true;
      state.debtSearch = '';
      state.debtPage = 0;
      loadDebtSection();
    });
    dom.debtPrevPage.addEventListener('click', () => {
      if (state.debtPage <= 0) return;
      state.debtPage -= 1;
      loadDebtSection();
    });
    dom.debtNextPage.addEventListener('click', () => {
      if (!state.debtHasNext) return;
      state.debtPage += 1;
      loadDebtSection();
    });

    dom.repPresetMonth.addEventListener('click', () => {
      state.reportStart = startOfMonthWib(H.todayWib());
      state.reportEnd = H.todayWib();
      dom.repStartInput.value = state.reportStart;
      dom.repEndInput.value = state.reportEnd;
      loadPeriodReport();
    });
    dom.repPreset7.addEventListener('click', () => {
      state.reportStart = H.shiftDateStr(H.todayWib(), -6);
      state.reportEnd = H.todayWib();
      dom.repStartInput.value = state.reportStart;
      dom.repEndInput.value = state.reportEnd;
      loadPeriodReport();
    });
    dom.repPresetPrev.addEventListener('click', () => {
      const r = prevMonthRangeWib();
      state.reportStart = r.start;
      state.reportEnd = r.end;
      dom.repStartInput.value = state.reportStart;
      dom.repEndInput.value = state.reportEnd;
      loadPeriodReport();
    });
    dom.repApplyBtn.addEventListener('click', () => {
      state.reportStart = dom.repStartInput.value;
      state.reportEnd = dom.repEndInput.value;
      loadPeriodReport();
    });
    dom.repExportCsvBtn.addEventListener('click', handleExportCsv);
    dom.repExportJsonBtn.addEventListener('click', handleExportJson);

    dom.auditPrevPage.addEventListener('click', () => {
      if (state.auditPage <= 0) return;
      state.auditPage -= 1;
      loadAuditSection();
    });
    dom.auditNextPage.addEventListener('click', () => {
      if (!state.auditHasNext) return;
      state.auditPage += 1;
      loadAuditSection();
    });

    if (dom.navDash) dom.navDash.addEventListener('click', () => switchSection('dash'));
    if (dom.navTx) dom.navTx.addEventListener('click', () => switchSection('tx'));
    if (dom.navAdd) dom.navAdd.addEventListener('click', openNewTransactionModal);
    if (dom.navDebt) dom.navDebt.addEventListener('click', () => switchSection('debt'));
    if (dom.navMenu) dom.navMenu.addEventListener('click', openMenuSheet);
    if (dom.navReport) dom.navReport.addEventListener('click', () => switchSection('report'));
    if (dom.navWorkers) dom.navWorkers.addEventListener('click', () => switchSection('workers'));
    if (dom.navAudit) dom.navAudit.addEventListener('click', () => switchSection('audit'));

    dom.modalClose.addEventListener('click', () => closeModal());
    dom.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === dom.modalBackdrop) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !dom.modalBackdrop.hidden) closeModal();
    });
  }

  function cacheDom() {
    const g = (id) => document.getElementById(id);
    dom = {
      userAvatar: g('userAvatar'),
      userName: g('userName'),
      refreshBtn: g('refreshBtn'),
      accountBtn: g('accountBtn'),
      auditBellBtn: g('auditBellBtn'),
      auditBellBadge: g('auditBellBadge'),
      secDash: g('secDash'),
      secTx: g('secTx'),
      secDebt: g('secDebt'),
      secReport: g('secReport'),
      secWorkers: g('secWorkers'),
      secAudit: g('secAudit'),
      dashTabs: g('dashTabs'),
      dashPrevDate: g('dashPrevDate'),
      dashDateInput: g('dashDateInput'),
      dashNextDate: g('dashNextDate'),
      dashTodayBtn: g('dashTodayBtn'),
      dashBanner: g('dashBanner'),
      txBanner: g('txBanner'),
      dashSummaryCard: g('dashSummaryCard'),
      dashChartCard: g('dashChartCard'),
      dashTopMenuCard: g('dashTopMenuCard'),
      dashQuickAdd: g('dashQuickAdd'),
      dashQuickExport: g('dashQuickExport'),
      dashSubtabTx: g('dashSubtabTx'),
      dashSubtabItems: g('dashSubtabItems'),
      dashToolbar: g('dashToolbar'),
      dashSearch: g('dashSearch'),
      dashSearchClear: g('dashSearchClear'),
      dashFilterChips: g('dashFilterChips'),
      dashList: g('dashList'),
      dashPager: g('dashPager'),
      dashPrevPage: g('dashPrevPage'),
      dashPagerInfo: g('dashPagerInfo'),
      dashNextPage: g('dashNextPage'),
      debtSummaryCard: g('debtSummaryCard'),
      debtSearch: g('debtSearch'),
      debtSearchClear: g('debtSearchClear'),
      debtFilterChips: g('debtFilterChips'),
      debtList: g('debtList'),
      debtPager: g('debtPager'),
      debtPrevPage: g('debtPrevPage'),
      debtPagerInfo: g('debtPagerInfo'),
      debtNextPage: g('debtNextPage'),
      repPresetMonth: g('repPresetMonth'),
      repPreset7: g('repPreset7'),
      repPresetPrev: g('repPresetPrev'),
      repStartInput: g('repStartInput'),
      repEndInput: g('repEndInput'),
      repApplyBtn: g('repApplyBtn'),
      repSummaryCard: g('repSummaryCard'),
      repExportCsvBtn: g('repExportCsvBtn'),
      repExportJsonBtn: g('repExportJsonBtn'),
      repExportStatus: g('repExportStatus'),
      repDailyCard: g('repDailyCard'),
      workersList: g('workersList'),
      auditFilterChips: g('auditFilterChips'),
      auditList: g('auditList'),
      auditPager: g('auditPager'),
      auditPrevPage: g('auditPrevPage'),
      auditPagerInfo: g('auditPagerInfo'),
      auditNextPage: g('auditNextPage'),
      navDash: g('navDash'),
      navTx: g('navTx'),
      navAdd: g('navAdd'),
      navDebt: g('navDebt'),
      navMenu: g('navMenu'),
      navDebtDot: g('navDebtDot'),
      navReport: g('navReport'),
      navWorkers: g('navWorkers'),
      navAudit: g('navAudit'),
      modalBackdrop: g('modalBackdrop'),
      modalTitle: g('modalTitle'),
      modalClose: g('modalClose'),
      modalBody: g('modalBody'),
      modalFooter: g('modalFooter'),
      menuDatalist: g('menuSuggestions'),
      toast: g('toast')
    };
  }

  global.BKAdmin = {
    async start({ client, user, profile }) {
      cacheDom();
      state.client = client;
      state.user = user;
      state.me = profile;

      // Mount kartu Bersihkan Nota Lama (> 90 Hari) setelah state.client siap
      const purgeMountEl = document.getElementById('repPurgeMount');
      if (
        purgeMountEl &&
        purgeMountEl.dataset.purgeMounted !== '1' &&
        window.BKAdminPurge &&
        typeof window.BKAdminPurge.mount === 'function' &&
        state.client &&
        typeof state.client.rpc === 'function'
      ) {
        const purgeMounted = window.BKAdminPurge.mount({
          container: purgeMountEl,
          client: state.client,
          onBackup: () => {
            const btn = document.getElementById('repExportJsonBtn');
            if (btn) btn.click();
          },
          onAfterPurge: () => {
            const btn = document.getElementById('repApplyBtn');
            if (btn) btn.click();
          }
        });
        if (purgeMounted !== null) purgeMountEl.dataset.purgeMounted = '1';
      }

      updateHeaderIdentity();
      updateDatalist();
      bindEvents();

      try {
        await loadProfiles();
      } catch (_err) {
        state.profiles = [profile];
        state.profilesById.set(profile.id, profile);
        renderDashTabs();
        showToast('Daftar profil gagal dimuat sebagian.');
      }

      switchSection('dash');
    }
  };

  document.addEventListener("DOMContentLoaded", function () {
    var btn = document.getElementById("dashQuickBank");
    if (btn) {
      btn.addEventListener("click", function () {
        if (window.BKTransfer && typeof window.BKTransfer.openManageAccountsModal === "function") {
          var isSA = false;
          try { isSA = Boolean(state && state.me && state.me.role === "super_admin"); } catch (_e) {}
          window.BKTransfer.openManageAccountsModal({
            client: (typeof state !== 'undefined' && state.client) || (typeof A !== 'undefined' && (A.client || A.supabase)) || window.supabase,
            isSuperAdmin: isSA,
            onToast: typeof showToast === "function" ? showToast : null
          });
        }
      });
    }
  });

})(window);
