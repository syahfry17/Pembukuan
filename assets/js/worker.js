(function (global) {
  'use strict';

  const H = global.BKHelpers;
  const A = global.BKAuth;
  const PAGE_SIZE = 5;
  const HIDE_KEY = 'bk_hide_amounts';

  const DEFAULT_MENU_SUGGESTIONS = [
    'Kopi Gula Aren',
    'Kopi Sanger',
    'Kopi Hitam',
    'Kopi Susu',
    'Americano',
    'Es Teh'
  ];

  const state = {
    client: null,
    user: null,
    me: null,
    profilesById: new Map(),
    activeWorkers: [],
    menuSuggestions: new Set(DEFAULT_MENU_SUGGESTIONS),
    view: 'home', // 'home' | 'tx' | 'debt'
    selectedTab: 'me', // 'me' | 'debt' | profile.id
    selectedDate: H.todayWib(),
    subTab: 'transactions', // 'transactions' | 'items'
    statusFilter: 'all', // 'all' | 'unpaid' | 'partial' | 'paid' | 'cancelled'
    debtFilter: 'all', // 'all' | 'unpaid' | 'partial' | 'mine'
    search: '',
    page: 0,
    hasNext: false,
    isLoadingMore: false,
    hideAmounts: H.safeStorageGet(HIDE_KEY) === '1',
    openDebtCount: null,
    openDebtTotal: null,
    summaryToken: 0,
    homeCupsToken: 0,
    lastHomeCups: null,
    listToken: 0,
    detailToken: 0,
    badgeToken: 0,
    searchTimer: null,
    toastTimer: null,
    modalBusy: false,
    txDraftKey: null,
    txDraftSig: null,
    payDraftKey: null,
    payDraftSig: null,
    lastSummary: null,
    currentDetailTx: null,
    currentDetailItems: []
  };

  let dom = {};

  function showToast(msg) {
    if (!dom.toast) return;
    dom.toast.textContent = msg;
    dom.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2600);
  }

  function displayMoney(val) {
    return state.hideAmounts ? 'Rp ••••••' : H.formatRupiah(val);
  }

  function getActiveTabProfile() {
    if (state.selectedTab === 'me') return state.me;
    if (state.selectedTab === 'debt') return null;
    return state.profilesById.get(state.selectedTab) || state.me;
  }

  function getWorkerName(id) {
    const p = state.profilesById.get(id);
    return p ? p.full_name : 'Pengguna';
  }

  function getWorkerColor(id) {
    const p = state.profilesById.get(id);
    return A.safeBadgeColor(p ? p.badge_color : '#4F46E5');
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
      .select('id, full_name, role, badge_color, is_active')
      .order('role', { ascending: false })
      .order('full_name', { ascending: true });

    if (error) throw error;

    state.profilesById = new Map();
    state.activeWorkers = [];

    (data || []).forEach((p) => {
      state.profilesById.set(p.id, p);
      if (p.is_active === true && p.id !== state.me.id && p.role === 'worker') {
        state.activeWorkers.push(p);
      }
    });

    // Pastikan jika ada super_admin aktif lain tetap bisa terbaca namanya di transaksi
    if (!state.profilesById.has(state.me.id)) {
      state.profilesById.set(state.me.id, state.me);
    }

    renderWorkerTabs();
  }

  function renderWorkerTabs() {
    dom.workerTabs.replaceChildren();

    const makeTab = (id, label, dotColor, isDebt) => {
      const btn = H.el('button', {
        type: 'button',
        className:
          'worker-tab' +
          (isDebt ? ' is-danger-tab' : '') +
          (state.selectedTab === id ? ' is-active' : ''),
        'aria-pressed': String(state.selectedTab === id),
        onClick: () => switchTab(id)
      });

      if (dotColor) {
        btn.appendChild(
          H.el('span', { className: 'tab-dot', style: { backgroundColor: dotColor } })
        );
      }
      btn.appendChild(document.createTextNode(label));

      if (isDebt && typeof state.openDebtCount === 'number' && state.openDebtCount > 0) {
        btn.appendChild(
          H.el('span', { className: 'tab-count', text: String(state.openDebtCount) })
        );
      }
      return btn;
    };

    dom.workerTabs.appendChild(
      makeTab('me', 'Saya (' + state.me.full_name + ')', A.safeBadgeColor(state.me.badge_color), false)
    );

    state.activeWorkers.forEach((p) => {
      dom.workerTabs.appendChild(
        makeTab(p.id, p.full_name, A.safeBadgeColor(p.badge_color), false)
      );
    });

    dom.workerTabs.appendChild(makeTab('debt', 'Belum Lunas', null, true));
    syncBottomNav();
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
      if (dom.dateInput) dom.dateInput.value = state.selectedDate;
      return;
    }
    state.selectedDate = clamped;
    state.page = 0;
    syncToolbarVisibility();
    loadActiveView();
  }

  function buildCardDatePill(dateStr) {
    const current = H.isValidDateStr(dateStr) ? dateStr : state.selectedDate;
    const today = H.todayWib();
    const picker = H.el('input', {
      type: 'date',
      className: 'w-sc-date-native',
      value: current,
      max: today,
      'aria-label': 'Pilih tanggal penjualan'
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
      className: 'w-sc-date-arrow',
      'aria-label': 'Hari sebelumnya',
      text: '‹',
      onClick: (e) => {
        e.stopPropagation();
        setSelectedDate(H.shiftDateStr(state.selectedDate, -1));
      }
    });

    const nextBtn = H.el('button', {
      type: 'button',
      className: 'w-sc-date-arrow',
      'aria-label': 'Hari berikutnya',
      text: '›',
      disabled: current >= today,
      onClick: (e) => {
        e.stopPropagation();
        setSelectedDate(H.shiftDateStr(state.selectedDate, 1));
      }
    });

    return H.el('div', { className: 'w-sc-date-pill', role: 'group', 'aria-label': 'Ubah tanggal' }, [
      prevBtn,
      H.el('div', { className: 'w-sc-date-center' }, [
        H.el('span', { className: 'w-sc-date-text', text: formatPillDate(current) }),
        H.el('span', { className: 'w-sc-date-caret', 'aria-hidden': 'true', text: '▾' }),
        picker
      ]),
      nextBtn
    ]);
  }

  function renderDepositStatusBanner() {
    if (!dom.depositStatusBanner) return;
    if (state.view !== 'home') {
      dom.depositStatusBanner.hidden = true;
      dom.depositStatusBanner.replaceChildren();
      return;
    }
    const targetId = state.lastSummaryWorkerId;
    const info =
      state.lastUnremitted &&
      state.lastUnremitted.ok &&
      targetId &&
      state.lastUnremitted.byWorker
        ? state.lastUnremitted.byWorker[targetId]
        : null;

    if (!info || !info.pending_request_id) {
      dom.depositStatusBanner.hidden = true;
      dom.depositStatusBanner.replaceChildren();
      return;
    }

    const isMe = targetId === state.me.id;
    const netText =
      info.pending_request_net !== null && info.pending_request_net !== undefined
        ? ' (' + displayMoney(info.pending_request_net) + ')'
        : '';

    const nodes = [
      H.el('span', { className: 'w-dep-status-dot', 'aria-hidden': 'true' }),
      H.el('span', {
        className: 'w-dep-status-text',
        text: 'Ajuan setoran' + netText + ' menunggu disetujui CEO.'
      })
    ];

    if (isMe && global.BKDeposit && typeof global.BKDeposit.openWorkerPendingModal === 'function') {
      nodes.push(
        H.el('button', {
          type: 'button',
          className: 'w-dep-status-btn',
          text: 'Lihat',
          onClick: () => {
            global.BKDeposit.openWorkerPendingModal({
              client: state.client,
              requestId: info.pending_request_id,
              onDone: () => {
                loadSummarySection();
              },
              onToast: showToast
            });
          }
        })
      );
    }

    dom.depositStatusBanner.replaceChildren(...nodes);
    dom.depositStatusBanner.hidden = false;
  }

  function renderHomeCupsState(title, desc, retryFn) {
    if (!dom.homeCupsCard) return;
    const children = [
      H.el('div', { className: 'w-cups-head' }, [
        H.el('div', { className: 'w-cups-title-wrap' }, [
          H.el('div', { className: 'w-cups-title', text: 'Gelas & Item Terjual' }),
          H.el('div', { className: 'w-cups-sub', text: formatPillDate(state.selectedDate) + ' · WIB' })
        ]),
        H.el('button', {
          type: 'button',
          className: 'w-cups-more-btn',
          text: 'Lihat semua ›',
          onClick: () => switchSubTab('items')
        })
      ]),
      H.el('div', { className: 'w-cups-empty' }, [
        H.el('div', { className: 'w-cups-empty-title', text: title }),
        desc ? H.el('div', { className: 'w-cups-empty-desc', text: desc }) : null,
        retryFn
          ? H.el('button', {
              type: 'button',
              className: 'btn-secondary btn-compact',
              style: { marginTop: '8px' },
              text: 'Coba lagi',
              onClick: retryFn
            })
          : null
      ].filter(Boolean))
    ];
    dom.homeCupsCard.replaceChildren(...children);
  }

  function renderHomeCupsCard(rows, workerName, dateStr) {
    if (!dom.homeCupsCard) return;
    state.lastHomeCups = { rows, workerName, dateStr };

    const list = Array.isArray(rows) ? rows : [];
    const dateLabel = dateStr === H.todayWib() ? 'Hari ini' : formatPillDate(dateStr);

    if (list.length === 0) {
      renderHomeCupsState(
        'Belum ada item terjual',
        'Belum ada catatan produk oleh ' + workerName + ' (' + dateLabel + ').',
        null
      );
      return;
    }

    let totalQty = 0;
    let totalVal = 0;
    list.forEach((it) => {
      totalQty += Number(it.total_qty || 0);
      totalVal += Number(it.total_subtotal || 0);
    });

    const sorted = [...list].sort((a, b) => Number(b.total_qty || 0) - Number(a.total_qty || 0));
    const topRows = sorted.slice(0, 5);

    const rowEls = topRows.map((it) =>
      H.el('div', { className: 'w-cups-row' }, [
        H.el('span', { className: 'w-cups-name', text: it.product_name }),
        H.el('span', { className: 'w-cups-qty', text: Number(it.total_qty || 0) + ' terjual' })
      ])
    );

    const nodes = [
      H.el('div', { className: 'w-cups-head' }, [
        H.el('div', { className: 'w-cups-title-wrap' }, [
          H.el('div', { className: 'w-cups-title', text: dateStr === H.todayWib() ? 'Gelas & Item Terjual Hari Ini' : 'Gelas & Item Terjual' }),
          H.el('div', {
            className: 'w-cups-sub',
            text: dateLabel + ' · ' + totalQty + ' item · ' + displayMoney(totalVal)
          })
        ]),
        H.el('button', {
          type: 'button',
          className: 'w-cups-more-btn',
          text: 'Lihat semua ›',
          onClick: () => switchSubTab('items')
        })
      ]),
      H.el('div', { className: 'w-cups-list' }, rowEls)
    ];

    if (sorted.length > topRows.length) {
      nodes.push(
        H.el('div', {
          className: 'w-cups-foot',
          text: 'Menampilkan 5 terlaris dari ' + sorted.length + ' menu.'
        })
      );
    }

    dom.homeCupsCard.replaceChildren(...nodes);
  }

  async function loadHomeCupsCard() {
    if (!dom.homeCupsCard || state.view !== 'home') return;
    const target = getActiveTabProfile();
    if (!target) return;

    const token = ++state.homeCupsToken;
    renderHomeCupsState('Memuat rekap terjual...', 'Mengambil jumlah item hari ini.', null);

    try {
      const { data, error } = await state.client.rpc('get_worker_items_summary', {
        p_date: state.selectedDate,
        p_worker_id: target.id
      });
      if (token !== state.homeCupsToken || state.view !== 'home') return;

      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        const isForbidden = String(mapped.message || '').toLowerCase().includes('ringkasan milik sendiri');
        renderHomeCupsState(
          isForbidden ? 'Rekap tidak tersedia' : 'Gagal memuat rekap terjual',
          mapped.message,
          isForbidden ? null : loadHomeCupsCard
        );
        return;
      }

      const rows = Array.isArray(data) ? data : [];
      rows.forEach((it) => {
        if (it.product_name) state.menuSuggestions.add(it.product_name);
      });
      updateDatalist();
      renderHomeCupsCard(rows, target.full_name, state.selectedDate);
    } catch (_err) {
      if (token !== state.homeCupsToken || state.view !== 'home') return;
      renderHomeCupsState('Gagal memuat rekap terjual', 'Koneksi terputus. Coba muat ulang.', loadHomeCupsCard);
    }
  }

  function makeMenuSheetRow(label, subLabel, iconSvgPaths, onClick) {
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
      { type: 'button', className: 'w-menu-item', onClick },
      [
        H.el('span', { className: 'w-menu-ico', 'aria-hidden': 'true' }, [svg]),
        H.el('span', { className: 'w-menu-texts' }, [
          H.el('span', { className: 'w-menu-label', text: label }),
          subLabel ? H.el('span', { className: 'w-menu-sub', text: subLabel }) : null
        ]),
        H.el('span', { className: 'w-menu-arrow', 'aria-hidden': 'true', text: '›' })
      ]
    );
  }

  function openMenuSheet() {
    const body = [];

    if (Array.isArray(state.activeWorkers) && state.activeWorkers.length > 0) {
      const selectWorker = (tabId) => {
        closeModal(true);
        state.selectedTab = tabId;
        state.page = 0;
        if (state.view === 'debt') {
          state.view = 'home';
        }
        renderWorkerTabs();
        syncToolbarVisibility();
        loadActiveView();
      };

      const makeChip = (id, label, dotColor) => {
        const active = state.view !== 'debt' && state.selectedTab === id;
        return H.el(
          'button',
          {
            type: 'button',
            className: 'w-menu-worker-chip' + (active ? ' is-active' : ''),
            'aria-pressed': String(active),
            onClick: () => selectWorker(id)
          },
          [
            dotColor ? H.el('span', { className: 'tab-dot', style: { backgroundColor: dotColor } }) : null,
            document.createTextNode(label)
          ]
        );
      };

      const chips = [makeChip('me', 'Saya (' + state.me.full_name + ')', A.safeBadgeColor(state.me.badge_color))];
      state.activeWorkers.forEach((p) => {
        chips.push(makeChip(p.id, p.full_name, A.safeBadgeColor(p.badge_color)));
      });

      body.push(H.el('div', { className: 'w-menu-section-title', text: 'Lihat Catatan Shift' }));
      body.push(H.el('div', { className: 'w-menu-worker-grid', role: 'group', 'aria-label': 'Pilih pekerja' }, chips));
    }

    body.push(H.el('div', { className: 'w-menu-section-title', text: 'Operasional & Akun' }));
    body.push(
      H.el('div', { className: 'w-menu-list' }, [
        makeMenuSheetRow(
          'Rekap Terjual Harian',
          'Rincian jumlah gelas & item per tanggal',
          [['line', { x1: '6', y1: '20', x2: '6', y2: '12' }], ['line', { x1: '12', y1: '20', x2: '12', y2: '6' }], ['line', { x1: '18', y1: '20', x2: '18', y2: '14' }]],
          () => {
            closeModal(true);
            switchSubTab('items');
          }
        ),
        makeMenuSheetRow(
          'Riwayat Setoran',
          'Cek setoran sah & status ajuan ke CEO',
          [['circle', { cx: '12', cy: '12', r: '9' }], ['polyline', { points: '12 7 12 12 15 15' }]],
          () => {
            closeModal(true);
            if (global.BKDeposit && typeof global.BKDeposit.openHistoryModal === 'function') {
              global.BKDeposit.openHistoryModal({
                client: state.client,
                workerId: state.me.id,
                titleLabel: state.me.full_name,
                fmtMoney: displayMoney,
                isAdmin: false,
                getProfileName: getWorkerName,
                onDone: () => {
                  loadSummarySection();
                }
              });
            } else {
              showToast('Modul setoran belum termuat.');
            }
          }
        ),
        makeMenuSheetRow(
          'Rekening & QRIS',
          'Tampilkan metode bayar transfer / QRIS',
          [['rect', { x: '2', y: '5', width: '20', height: '14', rx: '2' }], ['line', { x1: '2', y1: '10', x2: '22', y2: '10' }]],
          () => {
            closeModal(true);
            if (global.BKTransfer && typeof global.BKTransfer.openAccountsViewer === 'function') {
              global.BKTransfer.openAccountsViewer({
                client: state.client,
                onToast: showToast
              });
            } else {
              showToast('Modul rekening belum termuat.');
            }
          }
        ),
        makeMenuSheetRow(
          'Info Akun Barista',
          state.me ? state.me.full_name : 'Profil akun',
          [['circle', { cx: '12', cy: '8', r: '4' }], ['path', { d: 'M4 21a8 8 0 0 1 16 0' }]],
          () => {
            closeModal(true);
            openAccountModal();
          }
        )
      ])
    );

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

    openModal('Menu Barista', body, [logoutBtn]);
  }

  function syncBottomNav() {
    if (dom.navMe) dom.navMe.classList.toggle('is-active', state.view === 'home');
    if (dom.navTx) dom.navTx.classList.toggle('is-active', state.view === 'tx');
    if (dom.navDebt) dom.navDebt.classList.toggle('is-active', state.view === 'debt');
    if (dom.navItems) dom.navItems.classList.toggle('is-active', state.view === 'tx' && state.subTab === 'items');

    const count = typeof state.openDebtCount === 'number' ? state.openDebtCount : 0;
    if (dom.navDebtDot) {
      if (count > 0) {
        const label = count > 99 ? '99+' : String(count);
        dom.navDebtDot.textContent = label;
        dom.navDebtDot.hidden = false;
        if (dom.navDebt) dom.navDebt.setAttribute('aria-label', 'Piutang, ' + label + ' nota aktif');
      } else {
        dom.navDebtDot.textContent = '0';
        dom.navDebtDot.hidden = true;
        if (dom.navDebt) dom.navDebt.setAttribute('aria-label', 'Piutang');
      }
    }
  }

  function switchView(viewName) {
    if (viewName === 'debt') {
      state.view = 'debt';
      state.selectedTab = 'debt';
      state.subTab = 'transactions';
    } else if (viewName === 'tx') {
      if (state.selectedTab === 'debt') state.selectedTab = 'me';
      state.view = 'tx';
    } else {
      if (state.selectedTab === 'debt') state.selectedTab = 'me';
      state.view = 'home';
    }
    state.page = 0;
    renderWorkerTabs();
    syncToolbarVisibility();
    global.scrollTo({ top: 0, behavior: 'auto' });
    loadActiveView();
  }

  function switchTab(tabId) {
    if (tabId === 'debt') {
      switchView('debt');
      return;
    }
    state.selectedTab = tabId;
    if (state.view === 'debt') state.view = 'home';
    state.page = 0;
    renderWorkerTabs();
    syncToolbarVisibility();
    loadActiveView();
  }

  function switchSubTab(subTab) {
    if (state.selectedTab === 'debt') {
      state.selectedTab = 'me';
    }
    state.view = 'tx';
    state.subTab = subTab;
    state.page = 0;
    renderWorkerTabs();
    syncToolbarVisibility();
    global.scrollTo({ top: 0, behavior: 'auto' });
    loadListSection();
  }

  function syncToolbarVisibility() {
    const isHome = state.view === 'home';
    const isTx = state.view === 'tx';
    const isDebt = state.view === 'debt';

    dom.summaryCard.hidden = isTx;
    if (dom.homeCupsCard) dom.homeCupsCard.hidden = !isHome;
    if (dom.depositStatusBanner && !isHome) {
      dom.depositStatusBanner.hidden = true;
    }

    dom.dateBar.hidden = !isTx;
    dom.subtabs.hidden = !isTx;
    if (dom.listContainer) dom.listContainer.hidden = isHome;
    if (isHome && dom.pager) dom.pager.hidden = true;

    dom.subtabTx.classList.toggle('is-active', state.subTab === 'transactions');
    dom.subtabTx.setAttribute('aria-selected', String(state.subTab === 'transactions'));
    dom.subtabItems.classList.toggle('is-active', state.subTab === 'items');
    dom.subtabItems.setAttribute('aria-selected', String(state.subTab === 'items'));

    const showTxControls = isDebt || (isTx && state.subTab === 'transactions');
    dom.toolbar.hidden = !showTxControls;

    if (showTxControls) {
      renderFilterChips();
    }

    const otherProfile = !isDebt && state.selectedTab !== 'me' ? getActiveTabProfile() : null;
    if (otherProfile && otherProfile.id !== state.me.id) {
      dom.viewBanner.hidden = false;
      dom.viewBanner.replaceChildren(
        H.el('span', {
          className: 'view-banner-dot',
          style: { backgroundColor: A.safeBadgeColor(otherProfile.badge_color) }
        }),
        H.el('span', {
          className: 'w-banner-text',
          text: 'Catatan ' + otherProfile.full_name
        }),
        H.el('button', {
          type: 'button',
          className: 'w-banner-reset-btn',
          text: 'Saya',
          onClick: () => {
            state.selectedTab = 'me';
            state.page = 0;
            renderWorkerTabs();
            syncToolbarVisibility();
            loadActiveView();
          }
        })
      );
    } else {
      dom.viewBanner.hidden = true;
      dom.viewBanner.replaceChildren();
    }

    dom.dateInput.value = state.selectedDate;
    dom.dateInput.max = H.todayWib();
    dom.nextDateBtn.disabled = state.selectedDate >= H.todayWib();
  }

  function renderFilterChips() {
    dom.filterChips.replaceChildren();
    const isDebt = state.selectedTab === 'debt';
    const current = isDebt ? state.debtFilter : state.statusFilter;
    const options = isDebt
      ? [
          { id: 'all', label: 'Semua' },
          { id: 'unpaid', label: 'Belum Lunas' },
          { id: 'partial', label: 'Cicilan' },
          { id: 'mine', label: 'Catatan Saya' }
        ]
      : [
          { id: 'all', label: 'Semua' },
          { id: 'unpaid', label: 'Belum Lunas' },
          { id: 'partial', label: 'Cicilan' },
          { id: 'paid', label: 'Lunas' },
          { id: 'cancelled', label: 'Batal' }
        ];

    options.forEach((opt) => {
      const btn = H.el('button', {
        type: 'button',
        className: 'chip' + (current === opt.id ? ' is-active' : ''),
        text: opt.label,
        'aria-pressed': String(current === opt.id),
        onClick: () => {
          if (isDebt) state.debtFilter = opt.id;
          else state.statusFilter = opt.id;
          state.page = 0;
          renderFilterChips();
          loadListSection();
        }
      });
      dom.filterChips.appendChild(btn);
    });
  }

  async function loadOpenDebtBadge() {
    const token = ++state.badgeToken;
    try {
      const { count, error } = await state.client
        .from('transactions')
        .select('id', { count: 'exact', head: true })
        .in('payment_status', ['unpaid', 'partial']);

      if (token !== state.badgeToken || error) return;
      state.openDebtCount = typeof count === 'number' ? count : 0;
      renderWorkerTabs();
    } catch (_err) {
      console.error("LOAD_LIST_ERR:", _err);
      // Badge bersifat tambahan; jangan memblokir tampilan utama
    }
  }

  function setSummaryTheme(className) {
    dom.summaryCard.className = 'summary-card' + (className ? ' ' + className : '');
  }

  function renderSummaryLoading(label, themeClass) {
    setSummaryTheme(themeClass);
    const showDatePill = state.selectedTab !== 'debt';
    dom.summaryCard.replaceChildren(
      H.el('div', { className: showDatePill ? 'sc-top w-sc-top-has-date' : 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: label }),
        showDatePill ? buildCardDatePill(state.selectedDate) : null
      ].filter(Boolean)),
      H.el('div', { className: 'sc-amount', text: 'Memuat...' }),
      H.el('div', { className: 'sc-sub', text: 'Mengambil angka dari database' })
    );
  }

  function renderSummaryError(label, message, themeClass) {
    setSummaryTheme(themeClass);
    const isForbidden = String(message || '').toLowerCase().includes('ringkasan milik sendiri');
    const rowChildren = [
      H.el('div', { className: 'sc-sub', style: { marginBottom: '0' }, text: message })
    ];
    if (!isForbidden) {
      rowChildren.push(
        H.el('button', {
          type: 'button',
          className: 'sc-retry-btn',
          text: 'Coba lagi',
          onClick: loadSummarySection
        })
      );
    }
    const showDatePill = state.selectedTab !== 'debt';
    dom.summaryCard.replaceChildren(
      H.el('div', { className: showDatePill ? 'sc-top w-sc-top-has-date' : 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: label }),
        showDatePill ? buildCardDatePill(state.selectedDate) : null
      ].filter(Boolean)),
      H.el('div', { className: 'sc-error-row' }, rowChildren)
    );
  }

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

  function makeEyeButton() {
    return H.el('button', {
      type: 'button',
      className: 'sc-eye-btn',
      'aria-label': state.hideAmounts ? 'Tampilkan nominal' : 'Sembunyikan nominal',
      'aria-pressed': String(state.hideAmounts),
      style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', padding: '0' },
      onClick: () => {
        state.hideAmounts = !state.hideAmounts;
        H.safeStorageSet(HIDE_KEY, state.hideAmounts ? '1' : '0');
        if (state.lastSummary && state.lastSummary.mode === 'worker') {
          renderWorkerSummaryCard(state.lastSummary.data);
        } else if (state.lastSummary && state.lastSummary.mode === 'debt') {
          renderDebtSummaryCard(state.lastSummary.count, state.lastSummary.total);
        }
        if (state.view === 'home' && state.lastHomeCups) {
          renderHomeCupsCard(state.lastHomeCups.rows, state.lastHomeCups.workerName, state.lastHomeCups.dateStr);
        }
      }
    }, [makeEyeSvg(state.hideAmounts)]);
  }

  function renderDebtSummaryCard(countVal, totalVal) {
    state.lastSummary = { mode: 'debt', count: countVal, total: totalVal };
    setSummaryTheme('theme-debt');
    dom.summaryCard.replaceChildren(
      H.el('div', { className: 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: 'TOTAL PIUTANG AKTIF' }),
        makeEyeButton()
      ]),
      H.el('div', {
        className: 'sc-amount',
        text: totalVal === null || totalVal === undefined ? '—' : displayMoney(totalVal)
      }),
      H.el('div', {
        className: 'sc-sub',
        style: { marginBottom: '0' },
        text: (countVal === null || countVal === undefined ? '—' : countVal) +
          ' nota belum lunas / cicilan dari semua pekerja & tanggal.'
      })
    );
  }

  function renderWorkerSummaryCard(data) {
    state.lastSummary = { mode: 'worker', data };
    const isMe = data.worker_id === state.me.id;
    const theme = H.cardThemeClass(A.safeBadgeColor(data.badge_color));
    setSummaryTheme(theme);

    const children = [
      H.el('div', { className: 'sc-top w-sc-top-has-date' }, [
        H.el('span', {
          className: 'sc-label',
          text: isMe ? 'PENJUALAN SAYA' : 'PENJUALAN ' + String(data.worker_name).toUpperCase()
        }),
        buildCardDatePill(data.date),
        makeEyeButton()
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
      state.lastUnremitted && state.lastUnremitted.ok && state.lastUnremitted.byWorker[state.lastSummaryWorkerId] && global.BKDeposit
        ? global.BKDeposit.buildSummaryBar({
            client: state.client,
            isAdmin: false,
            isMe: state.lastSummaryWorkerId === state.me.id,
            isAll: false,
            summary: state.lastUnremitted,
            workerInfo: state.lastUnremitted.byWorker[state.lastSummaryWorkerId],
            workerId: state.lastSummaryWorkerId,
            labelName: state.lastUnremitted.byWorker[state.lastSummaryWorkerId].full_name,
            fmtMoney: displayMoney,
            onAfterSave: () => {
              loadSummarySection();
            },
            onToast: showToast
          })
        : null
    ];

    if (Number(data.cash_from_other_notes || 0) > 0 && Array.isArray(data.cross_worker_breakdown)) {
      const parts = data.cross_worker_breakdown.map(
        (b) => b.creator_name + ': ' + displayMoney(b.amount)
      );
      children.push(
        H.el('div', {
          className: 'sc-cross-note',
          text: 'Termasuk terima bayar catatan rekan (' + parts.join(', ') + ').'
        })
      );
    }


    dom.summaryCard.replaceChildren(...children.filter(Boolean));
    renderDepositStatusBanner();
  }

  async function loadSummarySection() {
    const token = ++state.summaryToken;

    if (state.selectedTab === 'debt') {
      renderSummaryLoading('TOTAL PIUTANG AKTIF', 'theme-debt');
      try {
        const { data, error } = await state.client.rpc('get_open_debt_summary');

        if (token !== state.summaryToken) return;
        if (error) {
          const mapped = H.mapRpcError(error);
          if (mapped.isAuth) {
            global.location.replace('../index.html?reason=inactive');
            return;
          }
          renderSummaryError('TOTAL PIUTANG AKTIF', mapped.message || 'Gagal memuat total piutang aktif.', 'theme-debt');
          return;
        }
        const row = Array.isArray(data) ? data[0] : data;
        const openCount = row ? Number(row.open_count) : NaN;
        const totalRem = row ? Number(row.total_remaining) : NaN;
        if (!Number.isFinite(openCount) || !Number.isFinite(totalRem)) {
          renderSummaryError('TOTAL PIUTANG AKTIF', 'Format ringkasan piutang tidak valid.', 'theme-debt');
          return;
        }
        state.openDebtCount = openCount;
        state.openDebtTotal = totalRem;
        renderWorkerTabs();
        renderDebtSummaryCard(state.openDebtCount, state.openDebtTotal);
      } catch (_err) {
        if (token !== state.summaryToken) return;
        renderSummaryError('TOTAL PIUTANG AKTIF', 'Koneksi terputus saat memuat piutang.', 'theme-debt');
      }
      return;
    }

    const target = getActiveTabProfile();
    const theme = H.cardThemeClass(A.safeBadgeColor(target.badge_color));
    const label = target.id === state.me.id ? 'PENJUALAN SAYA' : 'PENJUALAN ' + target.full_name.toUpperCase();
    renderSummaryLoading(label, theme);

    try {
      const { data, error } = await state.client.rpc('get_worker_day_summary', {
        p_date: state.selectedDate,
        p_worker_id: target.id
      });

      if (token !== state.summaryToken) return;
      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        state.lastUnremitted = null;
        renderDepositStatusBanner();
        renderSummaryError(label, mapped.message, theme);
        return;
      }

      state.lastMethodBreakdown = await fetchPaymentMethodBreakdown(state.client, state.selectedDate, target.id);
      state.lastSummaryWorkerId = target.id;
      state.lastUnremitted = await fetchUnremittedCash(state.client);
      if (token !== state.summaryToken) return;
      renderWorkerSummaryCard(data);
    } catch (_err) {
      if (token !== state.summaryToken) return;
      state.lastUnremitted = null;
      renderDepositStatusBanner();
      renderSummaryError(label, 'Gagal terhubung ke server. Periksa koneksi lalu coba lagi.', theme);
    }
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

  function openSimpleOverlay(titleText, bodyNodes) {
    const existing = document.getElementById('bk-custom-overlay');
    if (existing) existing.remove();

    const closeBtn = H.el('button', {
      type: 'button',
      text: '×',
      style: {
        border: 'none',
        background: '#f1f5f9',
        color: '#0f172a',
        width: '32px',
        height: '32px',
        borderRadius: '999px',
        fontSize: '20px',
        lineHeight: '1',
        cursor: 'pointer'
      }
    });

    const overlay = H.el('div', {
      id: 'bk-custom-overlay',
      style: {
        position: 'fixed',
        inset: '0',
        zIndex: '9999',
        background: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px'
      }
    }, [
      H.el('div', {
        style: {
          width: '100%',
          maxWidth: '400px',
          maxHeight: '85vh',
          overflowY: 'auto',
          background: '#ffffff',
          borderRadius: '18px',
          padding: '16px',
          boxShadow: '0 20px 40px rgba(15,23,42,0.22)'
        }
      }, [
        H.el('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '12px'
          }
        }, [
          H.el('div', {
            text: titleText,
            style: { fontSize: '16px', fontWeight: '800', color: '#0f172a' }
          }),
          closeBtn
        ]),
        ...bodyNodes
      ])
    ]);

    closeBtn.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) overlay.remove();
    });
    document.body.appendChild(overlay);
    return overlay;
  }

  // Modul setor & ajuan setoran kini dikelola di assets/js/deposit-flow.js (window.BKDeposit)

  function openAddItemModal(tx) {
    const nameInput = H.el('input', {
      type: 'text',
      placeholder: 'Contoh: Kopi sanger',
      maxLength: 120,
      style: {
        width: '100%',
        padding: '10px 12px',
        borderRadius: '10px',
        border: '1px solid #cbd5e1',
        fontSize: '14px',
        boxSizing: 'border-box'
      }
    });
    const qtyInput = H.el('input', {
      type: 'number',
      min: '1',
      max: '10000',
      value: '1',
      style: {
        width: '100%',
        padding: '10px 12px',
        borderRadius: '10px',
        border: '1px solid #cbd5e1',
        fontSize: '14px',
        boxSizing: 'border-box'
      }
    });
    const priceInput = H.el('input', {
      type: 'number',
      min: '1',
      step: '500',
      placeholder: 'Contoh: 15000',
      style: {
        width: '100%',
        padding: '10px 12px',
        borderRadius: '10px',
        border: '1px solid #cbd5e1',
        fontSize: '14px',
        boxSizing: 'border-box'
      }
    });
    const errEl = H.el('div', { style: { fontSize: '12px', color: '#dc2626', minHeight: '16px' } });
    const saveBtn = H.el('button', {
      type: 'button',
      text: 'Tambahkan ke Nota',
      style: {
        width: '100%',
        padding: '11px',
        borderRadius: '12px',
        border: 'none',
        background: '#059669',
        color: '#ffffff',
        fontWeight: '700',
        fontSize: '14px',
        cursor: 'pointer'
      }
    });

    const overlay = openSimpleOverlay('Tambah Item · ' + (tx.transaction_number || ''), [
      H.el('div', {
        text: 'Pembeli: ' + (tx.buyer_name || '-') + ' (item lama tidak diubah)',
        style: { fontSize: '12px', color: '#64748b', marginBottom: '10px' }
      }),
      H.el('div', { style: { marginBottom: '8px' } }, [
        H.el('div', { text: 'Nama Produk', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
        nameInput
      ]),
      H.el('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: '8px', marginBottom: '8px' } }, [
        H.el('div', {}, [
          H.el('div', { text: 'Jumlah', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
          qtyInput
        ]),
        H.el('div', {}, [
          H.el('div', { text: 'Harga Satuan (Rp)', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
          priceInput
        ])
      ]),
      errEl,
      saveBtn
    ]);

    saveBtn.addEventListener('click', async () => {
      const rawPname = nameInput.value.trim();
      const pname = rawPname ? rawPname.charAt(0).toUpperCase() + rawPname.slice(1) : '';
      const qty = Math.round(Number(qtyInput.value || 0));
      const price = Math.round(Number(priceInput.value || 0));
      if (!pname) {
        errEl.textContent = 'Nama produk wajib diisi.';
        return;
      }
      if (!Number.isFinite(qty) || qty <= 0) {
        errEl.textContent = 'Jumlah minimal 1.';
        return;
      }
      if (!Number.isFinite(price) || price <= 0) {
        errEl.textContent = 'Harga satuan harus lebih dari 0.';
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';
      errEl.textContent = '';
      try {
        const { error } = await state.client.rpc('add_transaction_item', {
          p_transaction_id: tx.id,
          p_product_name: pname,
          p_quantity: qty,
          p_unit_price: price,
          p_expected_version: tx.version
        });
        if (error) {
          errEl.textContent = error.message || 'Gagal menambah item.';
          saveBtn.disabled = false;
          saveBtn.textContent = 'Tambahkan ke Nota';
          return;
        }
        overlay.remove();
        global.location.reload();
      } catch (_e) {
        errEl.textContent = 'Koneksi terputus saat menambah item.';
        saveBtn.disabled = false;
        saveBtn.textContent = 'Tambahkan ke Nota';
      }
    });
  }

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

  function renderListMessage(title, desc, retryFn) {
    dom.listContainer.replaceChildren();
    const children = [
      H.el('div', { className: 'card-title', text: title }),
      H.el('p', { className: 'card-desc', text: desc })
    ];
    if (retryFn) {
      children.push(
        H.el('button', {
          type: 'button',
          className: 'btn-secondary btn-compact',
          text: 'Coba lagi',
          onClick: retryFn
        })
      );
    }
    dom.listContainer.appendChild(H.el('div', { className: 'card state-card' }, children));
    dom.pager.hidden = true;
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

  async function loadTransactionsList(token) {
    if (state.page === 0) { renderListMessage('Memuat transaksi...', 'Mengambil data dari database.', null); }

    const from = state.page * PAGE_SIZE;
    const to = from + PAGE_SIZE; // Ambil PAGE_SIZE + 1 untuk deteksi halaman berikutnya

    let query = state.client
      .from('transactions')
      .select(
        'id, transaction_number, buyer_name, total_amount, paid_amount, remaining_amount, payment_status, version, created_by, paid_by, created_at'
      )
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (state.selectedTab === 'debt') {
      if (state.debtFilter === 'unpaid') {
        query = query.eq('payment_status', 'unpaid');
      } else if (state.debtFilter === 'partial') {
        query = query.eq('payment_status', 'partial');
      } else {
        query = query.in('payment_status', ['unpaid', 'partial']);
        if (state.debtFilter === 'mine') {
          query = query.eq('created_by', state.me.id);
        }
      }
    } else {
      const target = getActiveTabProfile();
      const bounds = H.wibDayBounds(state.selectedDate);
      query = query
        .eq('created_by', target.id)
        .gte('created_at', bounds.start)
        .lt('created_at', bounds.end);

      if (state.statusFilter !== 'all') {
        query = query.eq('payment_status', state.statusFilter);
      }
    }

    const term = H.sanitizeSearchTerm(state.search);
    if (term) {
      query = query.or(
        'buyer_name.ilike."%' + term + '%",transaction_number.ilike."%' + term + '%"'
      );
    }

    try {
      const { data, error } = await query.range(from, to);
      if (token !== state.listToken) return;

      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        renderListMessage('Gagal memuat transaksi', mapped.message, loadListSection);
        return;
      }

      const rows = Array.isArray(data) ? data : [];
      state.hasNext = rows.length > PAGE_SIZE;
      const visible = state.hasNext ? rows.slice(0, PAGE_SIZE) : rows;

      if (visible.length === 0) {
        const emptyMsg = term
          ? 'Tidak ada transaksi yang cocok dengan pencarian "' + term + '".'
          : state.selectedTab === 'debt'
            ? 'Tidak ada tagihan belum lunas saat ini.'
            : 'Belum ada transaksi pada tanggal ' + H.formatDateLabelWib(state.selectedDate) + '.';
        renderListMessage('Belum ada transaksi', emptyMsg, null);
        return;
      }

      const payMetaByTx = await fetchPayMetaByTx(visible);
      if (token !== state.listToken) return;

      ensureInfiniteScrollStyle();
      const existingWrap = dom.listContainer.querySelector('.list-wrap');
      const isAppend = state.page > 0 && Boolean(existingWrap);
      const wrap = isAppend ? existingWrap : H.el('div', { className: 'list-wrap' });
      const oldSentinel = dom.listContainer.querySelector('.infinite-sentinel');
      if (oldSentinel) oldSentinel.remove();
      const frag = document.createDocumentFragment();

      visible.forEach((tx) => {
        const color = getWorkerColor(tx.created_by);
        const creator = getWorkerName(tx.created_by);
        const isMine = tx.created_by === state.me.id;
        const st = H.statusInfo(tx.payment_status);
        const isDebt = tx.payment_status === 'unpaid' || tx.payment_status === 'partial';
        const ageDays = isDebt ? H.debtAgeDaysWib(tx.created_at) : 0;
        const isOverdue = isDebt && ageDays >= 30;
        const meta = payMetaByTx.get(tx.id);
        const paidByProf = tx.paid_by ? state.profilesById.get(tx.paid_by) : null;
        const isViaOwner = Boolean(
          (meta && meta.viaOwner) ||
          (tx.paid_by && tx.paid_by !== tx.created_by && paidByProf && paidByProf.role === 'super_admin')
        );
        const isCrossShift = Boolean(
          (meta && meta.crossShift) ||
          (tx.paid_by && tx.paid_by !== tx.created_by && !(paidByProf && paidByProf.role === 'super_admin'))
        );

        const cardChildren = [
          H.el('div', { className: 'tx-card-top' }, [
            H.el('div', { className: 'tx-buyer', text: tx.buyer_name }),
            H.el('div', {
              className: 'tx-amount' + (tx.payment_status === 'cancelled' ? ' is-cancelled' : ''),
              text: H.formatRupiah(tx.total_amount)
            })
          ]),
          H.el('div', { className: 'tx-meta-row w-tx-mid-row' }, [
            H.el('div', { className: 'w-tx-meta-left' }, [
              H.el('span', { className: 'w-tx-author' }, [
                H.el('span', { className: 'worker-tag' }, [
                  H.el('span', { className: 'worker-tag-dot', style: { backgroundColor: color } }),
                  document.createTextNode(creator)
                ]),
                isMine ? H.el('span', { className: 'me-tag', text: 'Saya' }) : null
              ].filter(Boolean)),
              H.el('span', {
                className: 'w-tx-date',
                text:
                  state.selectedTab === 'debt'
                    ? H.formatDateTimeWib(tx.created_at)
                    : H.formatTimeWib(tx.created_at)
              })
            ]),
            H.el('span', { className: 'status-badge w-tx-status ' + st.cls, text: st.label })
          ])
        ];

        const bottomRow = [
          H.el('span', { className: 'tx-meta w-tx-num', text: tx.transaction_number })
        ];
        if (tx.payment_status === 'partial' || tx.payment_status === 'unpaid') {
          bottomRow.push(
            H.el('span', {
              className: 'tx-remaining',
              text: 'Sisa ' + H.formatRupiah(tx.remaining_amount)
            })
          );
        }
        cardChildren.push(H.el('div', { className: 'tx-meta-row w-tx-bottom-row' }, bottomRow));

        const pills = [];
        if (isViaOwner) {
          pills.push(H.el('span', { className: 'meta-pill meta-pill--owner', text: 'Via Owner' }));
        }
        if (isCrossShift) {
          pills.push(H.el('span', { className: 'meta-pill meta-pill--cross', text: 'Lintas shift' }));
        }
        if (meta && meta.methods.size > 0) {
          meta.methods.forEach((m) => {
            pills.push(H.el('span', { className: 'meta-pill meta-pill--method', text: H.paymentMethodLabel(m) }));
          });
        }
        if (isOverdue) {
          pills.push(H.el('span', { className: 'meta-pill meta-pill--overdue', text: 'Piutang ' + ageDays + ' hari' }));
        }
        if (pills.length > 0) {
          cardChildren.push(H.el('div', { className: 'tx-pills-row' }, pills));
        }

        const card = H.el(
          'button',
          {
            type: 'button',
            className: 'tx-card w-tx-card' + (isOverdue ? ' tx-card--overdue' : ''),
            style: { borderLeftColor: color },
            onClick: () => openDetailModal(tx.id)
          },
          cardChildren
        );
        frag.appendChild(card);
      });

      wrap.appendChild(frag);
      if (!isAppend) {
        if (state.page === 0) { dom.listContainer.replaceChildren(wrap); }
      }
      state.isLoadingMore = false;
      if (state.hasNext) {
        const sentinel = H.el('div', { className: 'infinite-sentinel', 'aria-label': 'Memuat data berikutnya' }, [
          H.el('span', { className: 'infinite-spinner' })
        ]);
        dom.listContainer.appendChild(sentinel);
        observeInfiniteSentinel(sentinel);
      }

      // Sembunyikan pager lama karena sudah pakai infinite scroll
      if (dom.pager) dom.pager.hidden = true;
    } catch (_err) {
      state.isLoadingMore = false;
      if (token !== state.listToken) return;
      renderListMessage(
        'Gagal memuat transaksi',
        'Koneksi terputus. Periksa internet lalu coba lagi.',
        loadListSection
      );
    }
  }

  async function loadItemsSummaryList(token) {
    renderListMessage('Memuat rekap terjual...', 'Menghitung item harian di database.', null);
    const target = getActiveTabProfile();

    try {
      const { data, error } = await state.client.rpc('get_worker_items_summary', {
        p_date: state.selectedDate,
        p_worker_id: target.id
      });

      if (token !== state.listToken) return;
      if (error) {
        const mapped = H.mapRpcError(error);
        if (mapped.isAuth) {
          global.location.replace('../index.html?reason=inactive');
          return;
        }
        renderListMessage('Gagal memuat rekap terjual', mapped.message, loadListSection);
        return;
      }

      const rows = Array.isArray(data) ? data : [];
      if (rows.length === 0) {
        renderListMessage(
          'Belum ada item terjual',
          'Belum ada produk tercatat oleh ' + target.full_name + ' pada ' + H.formatDateLabelWib(state.selectedDate) + '.',
          null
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

      const headerCard = H.el('div', { className: 'card', style: { marginTop: '12px', padding: '14px 16px' } }, [
        H.el('div', { className: 'detail-row' }, [
          H.el('span', { className: 'info-label', text: 'Total item terjual (aktif)' }),
          H.el('span', { className: 'detail-row-val', text: totalQty + ' pcs · ' + H.formatRupiah(totalVal) })
        ])
      ]);

      dom.listContainer.replaceChildren(headerCard, box);
      dom.pager.hidden = true;
    } catch (_err) {
      if (token !== state.listToken) return;
      renderListMessage(
        'Gagal memuat rekap terjual',
        'Koneksi terputus. Periksa internet lalu coba lagi.',
        loadListSection
      );
    }
  }

  let _infiniteObserver = null;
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

  function observeInfiniteSentinel(el) {
    if (_infiniteObserver) _infiniteObserver.disconnect();
    if (!('IntersectionObserver' in window)) return;
    _infiniteObserver = new IntersectionObserver((entries) => {
      if (!entries[0] || !entries[0].isIntersecting) return;
      if (state.isLoadingMore || !state.hasNext) return;
      state.isLoadingMore = true;
      state.page += 1;
      setTimeout(() => {
        loadListSection();
      }, 400);
    }, { rootMargin: '20px' });
    _infiniteObserver.observe(el);
  }

  function loadListSection() {
    if (state.view === 'home') return;
    const token = ++state.listToken;
    if (state.selectedTab !== 'debt' && state.subTab === 'items') {
      loadItemsSummaryList(token);
    } else {
      loadTransactionsList(token);
    }
  }

  function loadActiveView() {
    if (state.view === 'home') {
      loadSummarySection();
      loadHomeCupsCard();
      loadOpenDebtBadge();
    } else if (state.view === 'tx') {
      loadListSection();
      loadOpenDebtBadge();
    } else {
      loadSummarySection();
      loadListSection();
    }
  }

  // ===== MODAL HELPERS =====
  function openModal(title, bodyNodes, footerNodes) {
    dom.modalTitle.textContent = title;
    dom.modalBody.replaceChildren(...(bodyNodes || []));
    if (footerNodes && footerNodes.length > 0) {
      dom.modalFooter.replaceChildren(...footerNodes);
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

  // ===== MODAL 1: TAMBAH TRANSAKSI MULTI-ITEM =====
  function openNewTransactionModal() {
    state.txDraftKey = null;
    state.txDraftSig = null;

    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const buyerInput = H.el('input', {
      id: 'newTxBuyer',
      type: 'text',
      className: 'input',
      maxlength: '100',
      placeholder: 'Nama pembeli',
      autocomplete: 'off',
      autocapitalize: 'words'
    });
    const buyerErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const notesInput = H.el('input', {
      id: 'newTxNotes',
      type: 'text',
      className: 'input',
      maxlength: '300',
      placeholder: 'Catatan singkat (opsional)'
    });
    const notesErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const itemsStack = H.el('div', { className: 'items-stack' });
    const totalValEl = H.el('span', { className: 'total-bar-val', text: 'Rp0' });
    const zeroHint = H.el('p', {
      className: 'hint-text',
      style: { color: '#B45309', marginBottom: '8px' },
      hidden: true,
      text: 'Perhatian: total Rp0 akan otomatis ditandai Lunas (bonus/gratis).'
    });

    const rows = [];

    function recalc() {
      let grand = 0;
      let hasAnyValid = false;
      rows.forEach((r, idx) => {
        r.numEl.textContent = 'Item ' + (idx + 1);
        r.removeBtn.hidden = rows.length <= 1;

        const q = H.parseQtyInput(r.qtyInput.value);
        const p = H.parseRupiahInput(r.priceInput.value, 0, 100000000);
        if (q.valid && p.valid) {
          const sub = q.value * p.value;
          grand += sub;
          hasAnyValid = true;
          r.subEl.textContent = 'Subtotal: ' + H.formatRupiah(sub) + (p.value === 0 ? ' (gratis)' : '');
        } else {
          r.subEl.textContent = 'Subtotal: -';
        }
      });
      totalValEl.textContent = H.formatRupiah(grand);
      zeroHint.hidden = !(hasAnyValid && grand === 0);
    }

    function addItemRow() {
      if (rows.length >= 100) {
        showToast('Maksimal 100 item per transaksi.');
        return;
      }

      const numEl = H.el('span', { className: 'item-editor-num', text: 'Item' });
      const nameInput = (window.ProductMenu && typeof window.ProductMenu.createSelectElement === 'function')
        ? window.ProductMenu.createSelectElement('', 'input')
        : H.el('input', { type: 'text', className: 'input', maxlength: '100', placeholder: 'Nama produk', list: 'menuSuggestions', autocapitalize: 'sentences' });
      const nameErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

      const qtyInput = H.el('input', {
        type: 'text',
        inputmode: 'numeric',
        className: 'input',
        value: '1',
        placeholder: '1'
      });
      const qtyErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

      const priceInput = H.el('input', {
        type: 'text',
        inputmode: 'numeric',
        className: 'input',
        placeholder: 'Masukkan harga'
      });
      const priceErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

      const subEl = H.el('div', { className: 'item-sub-preview', text: 'Subtotal: -' });

      const rowObj = {
        numEl,
        nameInput,
        nameErr,
        qtyInput,
        qtyErr,
        priceInput,
        priceErr,
        subEl,
        removeBtn: null,
        wrap: null
      };

      const removeBtn = H.el('button', {
        type: 'button',
        className: 'item-remove-btn',
        text: 'Hapus',
        onClick: () => {
          if (rows.length <= 1) return;
          const idx = rows.indexOf(rowObj);
          if (idx >= 0) rows.splice(idx, 1);
          rowObj.wrap.remove();
          recalc();
        }
      });
      rowObj.removeBtn = removeBtn;

      const clearAlertAndErr = (errEl, inpEl) => {
        errEl.hidden = true;
        errEl.textContent = '';
        inpEl.removeAttribute('aria-invalid');
        alertBox.hidden = true;
      };

      nameInput.addEventListener('input', () => clearAlertAndErr(nameErr, nameInput));
      qtyInput.addEventListener('input', () => {
        clearAlertAndErr(qtyErr, qtyInput);
        recalc();
      });
      priceInput.addEventListener('input', () => {
        clearAlertAndErr(priceErr, priceInput);
        recalc();
      });

      rowObj.wrap = H.el('div', { className: 'item-editor' }, [
        H.el('div', { className: 'item-editor-head' }, [numEl, removeBtn]),
        H.el('div', { className: 'field', style: { marginBottom: '0' } }, [
          H.el('label', { text: 'Nama produk' }),
          nameInput,
          nameErr
        ]),
        H.el('div', { className: 'item-grid' }, [
          H.el('div', { className: 'field', style: { marginBottom: '0' } }, [
            H.el('label', { text: 'Jumlah' }),
            qtyInput,
            qtyErr
          ]),
          H.el('div', { className: 'field', style: { marginBottom: '0' } }, [
            H.el('label', { text: 'Harga satuan (Rp)' }),
            priceInput,
            priceErr
          ])
        ]),
        subEl
      ]);

      rows.push(rowObj);
      itemsStack.appendChild(rowObj.wrap);
      recalc();
    }

    buyerInput.addEventListener('input', () => {
      buyerErr.hidden = true;
      buyerInput.removeAttribute('aria-invalid');
      alertBox.hidden = true;
    });
    notesInput.addEventListener('input', () => {
      notesErr.hidden = true;
      notesInput.removeAttribute('aria-invalid');
      alertBox.hidden = true;
    });

    addItemRow();

    const addItemBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { width: '100%', marginBottom: '14px' },
      text: '+ Tambah Item Lain',
      onClick: () => {
        addItemRow();
        const last = rows[rows.length - 1];
        if (last) last.nameInput.focus();
      }
    });

    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-primary',
      text: 'Simpan Transaksi',
      onClick: submitNewTx
    });

    function showErr(inputEl, errEl, msg) {
      inputEl.setAttribute('aria-invalid', 'true');
      errEl.textContent = msg;
      errEl.hidden = false;
    }

    async function submitNewTx() {
      if (state.modalBusy) return;
      alertBox.hidden = true;

      let firstBad = null;
      const buyer = buyerInput.value.trim();
      if (!buyer) {
        showErr(buyerInput, buyerErr, 'Nama pembeli wajib diisi.');
        firstBad = buyerInput;
      } else if (buyer.length > 100) {
        showErr(buyerInput, buyerErr, 'Nama pembeli maksimal 100 karakter.');
        firstBad = buyerInput;
      }

      const notesRaw = notesInput.value.trim();
      if (notesRaw.length > 300) {
        showErr(notesInput, notesErr, 'Catatan maksimal 300 karakter.');
        if (!firstBad) firstBad = notesInput;
      }

      const itemsPayload = [];
      rows.forEach((r) => {
        const rawProd = r.nameInput.value.trim();
        const prod = rawProd ? rawProd.charAt(0).toUpperCase() + rawProd.slice(1) : '';
        if (!prod) {
          showErr(r.nameInput, r.nameErr, 'Nama produk wajib diisi.');
          if (!firstBad) firstBad = r.nameInput;
        } else if (prod.length > 100) {
          showErr(r.nameInput, r.nameErr, 'Maksimal 100 karakter.');
          if (!firstBad) firstBad = r.nameInput;
        }

        const q = H.parseQtyInput(r.qtyInput.value);
        if (!q.valid) {
          showErr(r.qtyInput, r.qtyErr, q.error);
          if (!firstBad) firstBad = r.qtyInput;
        }

        const p = H.parseRupiahInput(r.priceInput.value, 0, 100000000);
        if (!p.valid) {
          showErr(r.priceInput, r.priceErr, p.error);
          if (!firstBad) firstBad = r.priceInput;
        }

        if (prod && q.valid && p.valid) {
          itemsPayload.push({
            product_name: prod,
            quantity: q.value,
            unit_price: p.value
          });
        }
      });

      if (firstBad) {
        firstBad.focus();
        return;
      }

      // Idempotency key: pakai ulang HANYA jika isi kiriman sama persis (anti double submit)
      const sig = JSON.stringify({
        buyer,
        notes: notesRaw || null,
        items: itemsPayload
      });
      if (state.txDraftSig !== sig || !state.txDraftKey) {
        state.txDraftSig = sig;
        state.txDraftKey = H.generateUuid();
      }

      state.modalBusy = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';
      addItemBtn.disabled = true;

      try {
        const { data, error } = await state.client.rpc('create_transaction', {
          p_idempotency_key: state.txDraftKey,
          p_buyer_name: buyer,
          p_items: itemsPayload,
          p_notes: notesRaw || null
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

        itemsPayload.forEach((it) => state.menuSuggestions.add(it.product_name));
        updateDatalist();

        const savedTx = data;
        const savedItems = itemsPayload.map((it) => ({
          product_name: it.product_name,
          quantity: it.quantity,
          unit_price: it.unit_price,
          subtotal: it.quantity * it.unit_price
        }));

        state.txDraftKey = null;
        state.txDraftSig = null;

        // Kembali ke tab Saya hari ini supaya transaksi baru langsung terlihat
        state.selectedTab = 'me';
        state.selectedDate = H.todayWib();
        state.subTab = 'transactions';
        state.page = 0;
        renderWorkerTabs();
        syncToolbarVisibility();
        loadActiveView();
        loadOpenDebtBadge();

        state.modalBusy = false;
        showSavedTxSuccess(savedTx, savedItems);
      } catch (_err) {
        alertBox.textContent =
          'Koneksi terputus saat menyimpan. Tekan "Simpan Transaksi" lagi — transaksi tidak akan tercatat ganda.';
        alertBox.hidden = false;
      } finally {
        state.modalBusy = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Simpan Transaksi';
        addItemBtn.disabled = false;
      }
    }

    openModal(
      'Tambah Transaksi',
      [
        alertBox,
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'newTxBuyer', text: 'Nama pembeli' }),
          buyerInput,
          buyerErr
        ]),
        itemsStack,
        addItemBtn,
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'newTxNotes', text: 'Catatan (opsional)' }),
          notesInput,
          notesErr
        ]),
        H.el('p', {
          className: 'hint-text',
          text: 'Transaksi baru disimpan dengan status awal Belum Lunas. Jika pembeli langsung bayar, lanjut tekan "QRIS", "Bayar Cicil", atau "Bayar Lunas" di layar berikutnya.'
        })
      ],
      [
        zeroHint,
        H.el('div', { className: 'total-bar' }, [
          H.el('span', { className: 'total-bar-label', text: 'Total Transaksi' }),
          totalValEl
        ]),
        saveBtn
      ]
    );
  }

  function showSavedTxSuccess(tx, items) {
    const st = H.statusInfo(tx.payment_status);
    const receipt = H.buildReceiptText(tx, items, state.me.full_name);

    const footerButtons = [
      H.el('button', {
        type: 'button',
        className: 'btn-secondary',
        text: 'Salin Struk',
        onClick: async () => {
          const ok = await H.copyText(receipt);
          showToast(ok ? 'Ringkasan struk disalin.' : 'Gagal menyalin teks.');
        }
      })
    ];

    if (tx.payment_status === 'unpaid' || tx.payment_status === 'partial') {
      footerButtons.push(
        H.el('button', {
          type: 'button',
          className: 'btn-success',
          text: 'Catat Bayar',
          onClick: () => openDetailModal(tx.id)
        })
      );
    } else {
      footerButtons.push(
        H.el('button', {
          type: 'button',
          className: 'btn-primary',
          text: 'Selesai',
          onClick: () => closeModal()
        })
      );
    }

    openModal(
      'Transaksi Tersimpan',
      [
        H.el('div', {
          className: 'alert is-success',
          text: tx.replayed
            ? 'Pengiriman ulang terdeteksi — transaksi tidak digandakan.'
            : 'Transaksi berhasil dicatat.'
        }),
        H.el('div', { className: 'detail-box' }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'No. Transaksi' }),
            H.el('span', { className: 'detail-row-val', text: tx.transaction_number })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Pembeli' }),
            H.el('span', { className: 'detail-row-val', text: tx.buyer_name })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Total' }),
            H.el('span', { className: 'detail-row-val', text: H.formatRupiah(tx.total_amount) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Status' }),
            H.el('span', { className: 'status-badge ' + st.cls, text: st.label })
          ])
        ]),
        H.el('div', { className: 'btn-row' }, [
          H.el('a', {
            className: 'btn-wa',
            href: 'https://wa.me/?text=' + encodeURIComponent(receipt),
            target: '_blank',
            rel: 'noopener noreferrer',
            text: 'Kirim WA'
          }),
          H.el('button', {
            type: 'button',
            className: 'btn-secondary',
            text: 'Tutup',
            onClick: () => closeModal()
          })
        ])
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, footerButtons)]
    );
  }

  // ===== MODAL 2: DETAIL TRANSAKSI =====
  async function openDetailModal(txId) {
    const token = ++state.detailToken;
    openModal(
      'Detail Transaksi',
      [
        H.el('div', { className: 'state-card' }, [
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
          .select('id, amount, status, payment_method, received_by, received_at, note, void_reason, voided_at')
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
        openModal(
          'Detail Transaksi',
          [
            H.el('div', { className: 'alert is-error', text: mapped.message }),
            H.el('button', {
              type: 'button',
              className: 'btn-secondary',
              style: { width: '100%' },
              text: 'Coba lagi',
              onClick: () => openDetailModal(txId)
            })
          ],
          []
        );
        return;
      }

      const tx = txRes.data;
      if (!tx) {
        openModal(
          'Detail Transaksi',
          [H.el('div', { className: 'alert is-error', text: 'Transaksi tidak ditemukan.' })],
          []
        );
        return;
      }

      const items = Array.isArray(itemsRes.data) ? itemsRes.data : [];
      const payments = Array.isArray(payRes.data) ? payRes.data : [];
      state.currentDetailTx = tx;
      state.currentDetailItems = items;

      const st = H.statusInfo(tx.payment_status);
      const creatorName = getWorkerName(tx.created_by);
      const creatorColor = getWorkerColor(tx.created_by);
      const receipt = H.buildReceiptText(tx, items, creatorName);

      const body = [
        H.el('div', { className: 'detail-box' }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'No. Nota' }),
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
                document.createTextNode(creatorName + (tx.created_by === state.me.id ? ' (Saya)' : ''))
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
                H.el('span', { className: 'detail-row-val', text: tx.cancellation_reason })
              ])
            : null
        ]),

        H.el('div', {
          className: 'detail-section-title',
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }
        }, [
          H.el('span', { text: 'Rincian Produk' }),
          tx.payment_status !== 'cancelled' && tx.payment_status !== 'paid'
            ? (() => {
                const addBtn = H.el('button', {
                  type: 'button',
                  text: '+ Tambah Item',
                  style: {
                    border: '1px solid #059669',
                    background: '#ecfdf5',
                    color: '#047857',
                    fontSize: '11px',
                    fontWeight: '700',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    cursor: 'pointer'
                  }
                });
                addBtn.addEventListener('click', () => openAddItemModal(tx));
                return addBtn;
              })()
            : null
        ]),
        H.el(
          'div',
          { className: 'detail-box' },
          items.length > 0
            ? items.map((it) =>
                H.el('div', { className: 'detail-row' }, [
                  H.el('div', {}, [
                    H.el('div', { style: { fontWeight: '700' }, text: it.product_name }),
                    H.el('div', {
                      className: 'hint-text',
                      style: { marginTop: '1px' },
                      text: it.quantity + ' × ' + H.formatRupiah(it.unit_price)
                    })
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
            H.el('span', {
              className: 'detail-row-val',
              style: { color: '#047857' },
              text: H.formatRupiah(tx.paid_amount)
            })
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
                  H.el('div', { className: 'detail-row', style: { padding: '0' } }, [
                    H.el('div', {}, [
                      H.el('div', {
                        className: isVoid ? 'pay-voided' : '',
                        style: { fontWeight: '700' },
                        text: H.formatRupiah(p.amount) + (isVoid ? ' (Di-void)' : '')
                      }),
                      H.el('div', {
                        className: 'hint-text',
                        style: { marginTop: '2px' },
                        text:
                          'Diterima ' + getWorkerName(p.received_by) +
                          ' · ' + H.paymentMethodLabel(p.payment_method) +
                          ' · ' + H.formatDateTimeWib(p.received_at)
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
                      p.note
                        ? H.el('div', { className: 'hint-text', text: 'Catatan: ' + p.note })
                        : null,
                      isVoid && p.void_reason
                        ? H.el('div', {
                            className: 'hint-text',
                            style: { color: '#BE123C' },
                            text: 'Alasan void: ' + p.void_reason
                          })
                        : null
                    ]),
                    H.el('span', {
                      className: 'status-badge ' + (isVoid ? 'status-cancelled' : 'status-paid'),
                      text: isVoid ? 'Batal' : 'Sah'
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
              showToast(ok ? 'Ringkasan struk disalin.' : 'Gagal menyalin teks.');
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
      if (tx.payment_status === 'unpaid' || tx.payment_status === 'partial') {
        footer.push(
          H.el('div', { className: 'btn-row', style: { marginTop: '0', marginBottom: '8px' } }, [
            H.el('button', {
              type: 'button',
              className: 'btn-qris',
              text: 'QRIS',
              onClick: () => openQrisModal(tx)
            }),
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
                  baristaName: state.me ? state.me.full_name : "Barista",
                  onToast: showToast,
                  onSaved: () => {
                  if (typeof loadActiveView === "function") loadActiveView();
                  if (typeof loadOpenDebtBadge === "function") loadOpenDebtBadge();
                  if (typeof openDetailModal === "function") openDetailModal(tx.id);
                }
                });
              }
            })
          ])
        );
        footer.push(
          H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [
            H.el('button', {
              type: 'button',
              className: 'btn-secondary',
              text: 'Bayar Cicil',
              onClick: () => openInstallmentModal(tx)
            }),
            H.el('button', {
              type: 'button',
              className: 'btn-success',
              text: 'Bayar Lunas',
              onClick: () => openConfirmFullPayModal(tx)
            })
          ])
        );
      }

      openModal('Detail ' + tx.transaction_number, body, footer);
    } catch (_err) {
      if (token !== state.detailToken) return;
      openModal(
        'Detail Transaksi',
        [
          H.el('div', { className: 'alert is-error', text: 'Koneksi terputus saat memuat detail.' }),
          H.el('button', {
            type: 'button',
            className: 'btn-secondary',
            style: { width: '100%' },
            text: 'Coba lagi',
            onClick: () => openDetailModal(txId)
          })
        ],
        []
      );
    }
  }

  // ===== MODAL 3: KONFIRMASI TANDAI LUNAS ("Yakin lunas?") =====
  function openConfirmFullPayModal(tx) {
    state.payDraftKey = null;
    state.payDraftSig = null;

    const rem = Number(tx.remaining_amount);
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const methodSel = createMethodSelector('cash', () => { alertBox.hidden = true; });

    const cancelBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'Batal',
      onClick: () => openDetailModal(tx.id)
    });

    const confirmBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      text: 'Ya, Lunas',
      onClick: async () => {
        if (state.modalBusy) return;
        alertBox.hidden = true;

        const method = methodSel.getValue();
        const sig = JSON.stringify({ txId: tx.id, amount: rem, note: null, method });
        if (state.payDraftSig !== sig || !state.payDraftKey) {
          state.payDraftSig = sig;
          state.payDraftKey = H.generateUuid();
        }

        state.modalBusy = true;
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        methodSel.setDisabled(true);
        confirmBtn.textContent = 'Memproses...';

        try {
          const { data, error } = await state.client.rpc('record_payment', {
            p_idempotency_key: state.payDraftKey,
            p_transaction_id: tx.id,
            p_amount: rem,
            p_note: null,
            p_payment_method: method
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

          state.payDraftKey = null;
          state.payDraftSig = null;
          state.modalBusy = false;

          showToast(
            data && data.replayed
              ? 'Pembayaran sudah tercatat sebelumnya (tidak ganda).'
              : 'Transaksi ditandai Lunas.'
          );
          loadActiveView();
          loadOpenDebtBadge();
          openDetailModal(tx.id);
        } catch (_err) {
          alertBox.textContent =
            'Koneksi terputus. Tekan "Ya, Lunas" lagi — pembayaran tidak akan tercatat ganda.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          methodSel.setDisabled(false);
          confirmBtn.textContent = 'Ya, Lunas';
        }
      }
    });

    openModal(
      'Konfirmasi Pelunasan',
      [
        alertBox,
        H.el('div', { className: 'alert is-info', text: 'Pastikan pembayaran benar-benar sudah diterima sebelum menekan "Ya, Lunas". Pekerja tidak dapat membatalkan status lunas.' }),
        H.el('div', { className: 'field' }, [
          H.el('label', { text: 'Metode pembayaran' }),
          methodSel.node
        ]),
        H.el('div', { className: 'detail-box' }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'No. Transaksi' }),
            H.el('span', { className: 'detail-row-val', text: tx.transaction_number })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Pembeli' }),
            H.el('span', { className: 'detail-row-val', text: tx.buyer_name })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Dicatat oleh' }),
            H.el('span', { className: 'detail-row-val', text: getWorkerName(tx.created_by) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', style: { fontWeight: '700' }, text: 'Nominal Lunas' }),
            H.el('span', {
              className: 'detail-row-val',
              style: { color: '#047857', fontSize: '16px' },
              text: H.formatRupiah(rem)
            })
          ])
        ])
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [cancelBtn, confirmBtn])]
    );
  }

    // ===== MODAL 4B: QRIS DINAMIS + KODE UNIK + BAGIKAN WA OWNER =====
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

    const showBtn = H.el('button', {
      type: 'button',
      className: 'btn-qris',
      style: { width: '100%', minHeight: '44px' },
      text: 'Tampilkan QRIS & Kode Unik',
      disabled: rem <= 0,
      onClick: async () => {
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

        const resData = data || {
          transaction_number: tx.transaction_number,
          amount: activeTicket.base_amount,
          qris_unique_code: activeTicket.unique_code,
          qris_total_amount: activeTicket.total_amount,
          remaining_amount: Math.max(0, rem - activeTicket.base_amount),
          barista_name: 'Barista',
          received_at: new Date().toISOString()
        };

        confirmed = true;
        closed = true;
        stopQrisTimer();
        state.payDraftKey = null;
        state.payDraftSig = null;
        state.modalBusy = false;
        showToast('Pembayaran QRIS tersimpan', 'success');
        loadActiveView();
        loadOpenDebtBadge();
        openQrisShareModal(resData);
      } catch (_err) {
        gotNetworkErr = true;
        alertBox.textContent = 'Koneksi terputus. Coba ulang — tidak akan tercatat ganda.';
        alertBox.hidden = false;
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

  // ===== MODAL 4: BAYAR CICIL =====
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
      id: 'payAmtInput',
      type: 'text',
      inputmode: 'numeric',
      className: 'input',
      placeholder: 'Masukkan nominal bayar',
      disabled: rem <= 0
    });
    const amtErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
    const noteInput = H.el('input', {
      id: 'payNoteInput',
      type: 'text',
      className: 'input',
      maxlength: '200',
      placeholder: 'Contoh: Cicilan ke-1 (opsional)',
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

    const submitBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      style: { minHeight: '44px' },
      text: 'Simpan Bayar',
      disabled: rem <= 0
    });

    const quickBtns = [];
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
      quickBtns.forEach((b) => { b.disabled = flag || rem <= 0; });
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
      submitBtn.disabled = false;
      submitBtn.textContent = 'Coba Konfirmasi Lagi';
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
        submitBtn.disabled = true;
        submitBtn.textContent = 'Sudah Masuk, Simpan Bayar';
      } else {
        showQrisBtn.hidden = true;
        showQrisBtn.style.display = 'none';
        showQrisBtn.disabled = true;
        submitBtn.disabled = rem <= 0 || state.modalBusy || confirmed;
        submitBtn.textContent = 'Simpan Bayar';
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
      submitBtn.textContent = isQris ? 'Sudah Masuk, Simpan Bayar' : 'Simpan Bayar';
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

    function onAmountChanged() {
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
    }

    amtInput.addEventListener('input', onAmountChanged);
    noteInput.addEventListener('input', () => {
      alertBox.hidden = true;
    });

    const quickRow = H.el('div', { className: 'quick-nominal-row' });
    [10000, 20000, 50000].forEach((val) => {
      if (val < rem) {
        const chip = H.el('button', {
          type: 'button',
          className: 'chip',
          text: H.formatRupiah(val),
          disabled: rem <= 0,
          onClick: () => {
            if (reserveBusy || state.modalBusy || confirmed || closed) return;
            amtInput.value = String(val);
            onAmountChanged();
          }
        });
        quickBtns.push(chip);
        quickRow.appendChild(chip);
      }
    });
    const fullChip = H.el('button', {
      type: 'button',
      className: 'chip',
      text: 'Sisa Penuh',
      disabled: rem <= 0,
      onClick: () => {
        if (reserveBusy || state.modalBusy || confirmed || closed) return;
        amtInput.value = String(rem);
        onAmountChanged();
      }
    });
    quickBtns.push(fullChip);
    quickRow.appendChild(fullChip);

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
      submitBtn.disabled = true;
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
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sudah Masuk, Simpan Bayar';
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
                submitBtn.disabled = true;
              } else {
                showQrisBtn.hidden = true;
                showQrisBtn.style.display = 'none';
                showQrisBtn.disabled = true;
                submitBtn.disabled = false;
              }
            }
          }
        }
      }
    });

    submitBtn.addEventListener('click', async () => {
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

      const noteVal = noteInput.value.trim();
      if (noteVal.length > 200) {
        alertBox.textContent = 'Catatan pembayaran maksimal 200 karakter.';
        alertBox.hidden = false;
        return;
      }

      const method = methodSel.getValue();

      if (method === 'qris') {
        if (!activeTicket || activeTicket.base_amount !== parsed.value) {
          hideQrisPreview(true);
          alertBox.textContent = 'Tekan "Tampilkan QRIS & Kode Unik" terlebih dahulu untuk nominal ini.';
          alertBox.hidden = false;
          return;
        }
        const sig = JSON.stringify({ ticketId: activeTicket.ticket_id, note: noteVal || null });
        if (state.payDraftSig !== sig || !state.payDraftKey) {
          state.payDraftSig = sig;
          state.payDraftKey = H.generateUuid();
        }

        saveAttempted = true;
        state.modalBusy = true;
        submitBtn.disabled = true;
        backBtn.disabled = true;
        showQrisBtn.disabled = true;
        setInputsDisabled(true);
        submitBtn.textContent = 'Menyimpan...';

        let savedData = null;
        let gotNetworkErr = false;
        try {
          const { data, error } = await state.client.rpc('confirm_qris_payment', {
            p_idempotency_key: state.payDraftKey,
            p_ticket_id: activeTicket.ticket_id,
            p_note: noteVal || null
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
            barista_name: 'Barista',
            received_at: new Date().toISOString()
          };
          confirmed = true;
          closed = true;
          stopQrisTimer();
          state.payDraftKey = null;
          state.payDraftSig = null;
        } catch (_err) {
          gotNetworkErr = true;
          alertBox.textContent = 'Koneksi terputus. Tekan "Sudah Masuk, Simpan Bayar" lagi — tidak akan tercatat ganda.';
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
              submitBtn.disabled = true;
              submitBtn.textContent = 'Sudah Masuk, Simpan Bayar';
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
              submitBtn.disabled = false;
              submitBtn.textContent = 'Sudah Masuk, Simpan Bayar';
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
          Promise.resolve(loadActiveView()).catch(() => {});
          Promise.resolve(loadOpenDebtBadge()).catch(() => {});
        } catch (_refreshErr) {
          // Refresh latar tidak membatalkan status sukses
        }
        try {
          openQrisShareModal(savedData);
        } catch (_uiErr) {
          backBtn.disabled = false;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Sudah Tersimpan';
          alertBox.textContent = 'Pembayaran QRIS sudah tersimpan, tetapi layar bukti WA gagal dibuka. Tutup modal lalu segarkan halaman.';
          alertBox.hidden = false;
        }
        return;
      }

      const sig = JSON.stringify({ txId: tx.id, amount: parsed.value, note: noteVal || null, method });
      if (state.payDraftSig !== sig || !state.payDraftKey) {
        state.payDraftSig = sig;
        state.payDraftKey = H.generateUuid();
      }

      state.modalBusy = true;
      submitBtn.disabled = true;
      backBtn.disabled = true;
      setInputsDisabled(true);
      submitBtn.textContent = 'Menyimpan...';

      let savedNormal = null;
      try {
        const { data, error } = await state.client.rpc('record_payment', {
          p_idempotency_key: state.payDraftKey,
          p_transaction_id: tx.id,
          p_amount: parsed.value,
          p_note: noteVal || null,
          p_payment_method: method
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

        savedNormal = data || {};
        confirmed = true;
        closed = true;
        state.payDraftKey = null;
        state.payDraftSig = null;
      } catch (_err) {
        alertBox.textContent =
          'Koneksi terputus. Tekan "Simpan Bayar" lagi — pembayaran tidak akan tercatat ganda.';
        alertBox.hidden = false;
        return;
      } finally {
        state.modalBusy = false;
        if (!confirmed && !closed) {
          submitBtn.disabled = rem <= 0;
          backBtn.disabled = false;
          setInputsDisabled(false);
          submitBtn.textContent = 'Simpan Bayar';
        }
      }

      if (!savedNormal) return;

      try {
        showToast(
          savedNormal.replayed
            ? 'Pembayaran sudah tercatat sebelumnya (tidak ganda).'
            : savedNormal.payment_status === 'paid'
              ? 'Cicilan terakhir diterima — Transaksi Lunas!'
              : 'Cicilan ' + H.formatRupiah(parsed.value) + ' berhasil dicatat.'
        );
      } catch (_toastErr) {
        // Toast opsional
      }
      try {
        Promise.resolve(loadActiveView()).catch(() => {});
        Promise.resolve(loadOpenDebtBadge()).catch(() => {});
      } catch (_refreshErr) {
        // Refresh latar tidak membatalkan status sukses
      }
      openDetailModal(tx.id);
    });

    if (rem <= 0) {
      alertBox.textContent = 'Nota ini tidak memiliki sisa tagihan yang bisa dibayar.';
      alertBox.hidden = false;
    }

    openModal(
      'Bayar Cicil · ' + tx.transaction_number,
      [
        alertBox,
        H.el('div', { className: 'detail-box', style: { marginBottom: '14px' } }, [
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Pembeli' }),
            H.el('span', { className: 'detail-row-val', text: tx.buyer_name })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Total Nota' }),
            H.el('span', { className: 'detail-row-val', text: H.formatRupiah(tx.total_amount) })
          ]),
          H.el('div', { className: 'detail-row' }, [
            H.el('span', { className: 'info-label', text: 'Sudah Dibayar' }),
            H.el('span', { className: 'detail-row-val', text: H.formatRupiah(tx.paid_amount) })
          ])
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'payAmtInput', text: 'Nominal yang dibayar sekarang (Rp)' }),
          amtInput,
          amtErr,
          quickRow,
          previewEl
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { text: 'Metode pembayaran' }),
          methodSel.node,
          showQrisBtn,
          qrisPreviewBox
        ]),
        H.el('div', { className: 'field' }, [
          H.el('label', { for: 'payNoteInput', text: 'Catatan pembayaran (opsional)' }),
          noteInput
        ])
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, submitBtn])]
    );
  }

  // ===== MODAL 5: AKUN & KELUAR =====
  function openAccountModal() {
    const color = A.safeBadgeColor(state.me.badge_color);
    const logoutModalBtn = H.el('button', {
      type: 'button',
      className: 'btn-danger-outline',
      style: { width: '100%' },
      text: 'Keluar dari Aplikasi',
      onClick: async () => {
        logoutModalBtn.disabled = true;
        logoutModalBtn.textContent = 'Keluar...';
        try {
          await state.client.auth.signOut({ scope: 'local' });
        } catch (_err) {
          // Lanjut redirect
        }
        global.location.replace('../index.html?reason=signed_out');
      }
    });

    openModal(
      'Akun Saya',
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
          text: 'Untuk koreksi transaksi, pembatalan, atau reset kata sandi, hubungi Super Admin B & N Coppee.'
        })
      ],
      [logoutModalBtn]
    );
  }

  function bindEvents() {
    if (dom.userAvatar) {
      dom.userAvatar.addEventListener('click', openAccountModal);
    }
    dom.refreshBtn.addEventListener('click', () => {
      loadActiveView();
      showToast('Data disegarkan.');
    });

    dom.prevDateBtn.addEventListener('click', () => setSelectedDate(H.shiftDateStr(state.selectedDate, -1)));
    dom.nextDateBtn.addEventListener('click', () => setSelectedDate(H.shiftDateStr(state.selectedDate, 1)));
    dom.todayBtn.addEventListener('click', () => setSelectedDate(H.todayWib()));
    dom.dateInput.addEventListener('change', () => {
      const val = dom.dateInput.value;
      if (!H.isValidDateStr(val)) {
        dom.dateInput.value = state.selectedDate;
        return;
      }
      setSelectedDate(val);
    });

    if (dom.quickAddBtn) dom.quickAddBtn.addEventListener('click', openNewTransactionModal);
    if (dom.quickItemsBtn) dom.quickItemsBtn.addEventListener('click', () => switchSubTab('items'));

    dom.subtabTx.addEventListener('click', () => switchSubTab('transactions'));
    dom.subtabItems.addEventListener('click', () => switchSubTab('items'));

    dom.searchInput.addEventListener('input', () => {
      dom.searchClear.hidden = dom.searchInput.value.length === 0;
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => {
        state.search = dom.searchInput.value;
        state.page = 0;
        loadListSection();
      }, 300);
    });

    dom.searchClear.addEventListener('click', () => {
      dom.searchInput.value = '';
      dom.searchClear.hidden = true;
      state.search = '';
      state.page = 0;
      loadListSection();
      dom.searchInput.focus();
    });

    dom.prevPageBtn.addEventListener('click', () => {
      if (state.page <= 0) return;
      state.page -= 1;
      loadListSection();
      global.scrollTo({ top: 0, behavior: 'smooth' });
    });

    dom.nextPageBtn.addEventListener('click', () => {
      if (!state.hasNext) return;
      state.page += 1;
      loadListSection();
      global.scrollTo({ top: 0, behavior: 'smooth' });
    });

    if (dom.navMe) dom.navMe.addEventListener('click', () => switchView('home'));
    if (dom.navTx) dom.navTx.addEventListener('click', () => switchView('tx'));
    if (dom.navDebt) dom.navDebt.addEventListener('click', () => switchView('debt'));
    if (dom.navFab) dom.navFab.addEventListener('click', openNewTransactionModal);
    if (dom.navMenu) dom.navMenu.addEventListener('click', openMenuSheet);
    if (dom.navItems) dom.navItems.addEventListener('click', () => switchSubTab('items'));
    if (dom.navAccount) dom.navAccount.addEventListener('click', openAccountModal);

    dom.modalClose.addEventListener('click', () => closeModal());
    dom.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === dom.modalBackdrop) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !dom.modalBackdrop.hidden) closeModal();
    });
  }

  function cacheDom() {
    dom = {
      userAvatar: document.getElementById('userAvatar'),
      userName: document.getElementById('userName'),
      refreshBtn: document.getElementById('refreshBtn'),
      workerTabs: document.getElementById('workerTabs'),
      dateBar: document.getElementById('dateBar'),
      prevDateBtn: document.getElementById('prevDateBtn'),
      nextDateBtn: document.getElementById('nextDateBtn'),
      todayBtn: document.getElementById('todayBtn'),
      dateInput: document.getElementById('dateInput'),
      viewBanner: document.getElementById('viewBanner'),
      summaryCard: document.getElementById('summaryCard'),
      depositStatusBanner: document.getElementById('depositStatusBanner'),
      homeCupsCard: document.getElementById('homeCupsCard'),
      quickAddBtn: document.getElementById('quickAddBtn'),
      quickItemsBtn: document.getElementById('quickItemsBtn'),
      subtabs: document.getElementById('subtabs'),
      subtabTx: document.getElementById('subtabTx'),
      subtabItems: document.getElementById('subtabItems'),
      toolbar: document.getElementById('toolbar'),
      searchInput: document.getElementById('searchInput'),
      searchClear: document.getElementById('searchClear'),
      filterChips: document.getElementById('filterChips'),
      listContainer: document.getElementById('listContainer'),
      pager: document.getElementById('pager'),
      pagerInfo: document.getElementById('pagerInfo'),
      prevPageBtn: document.getElementById('prevPageBtn'),
      nextPageBtn: document.getElementById('nextPageBtn'),
      navMe: document.getElementById('navMe'),
      navTx: document.getElementById('navTx'),
      navMenu: document.getElementById('navMenu'),
      navDebt: document.getElementById('navDebt'),
      navDebtDot: document.getElementById('navDebtDot'),
      navFab: document.getElementById('navFab'),
      navItems: document.getElementById('navItems'),
      navAccount: document.getElementById('navAccount'),
      modalBackdrop: document.getElementById('modalBackdrop'),
      modalTitle: document.getElementById('modalTitle'),
      modalClose: document.getElementById('modalClose'),
      modalBody: document.getElementById('modalBody'),
      modalFooter: document.getElementById('modalFooter'),
      menuDatalist: document.getElementById('menuSuggestions'),
      toast: document.getElementById('toast')
    };
  }

  global.BKWorker = {
    async start({ client, user, profile }) {
      cacheDom();
      state.client = client;
      state.user = user;
      state.me = profile;

      const color = A.safeBadgeColor(profile.badge_color);
      dom.userAvatar.style.backgroundColor = color;
      dom.userAvatar.textContent = A.getInitials(profile.full_name);
      dom.userName.textContent = profile.full_name;

      updateDatalist();
      bindEvents();
      syncToolbarVisibility();

      try {
        await loadProfiles();
      } catch (_err) {
        state.profilesById.set(profile.id, profile);
        renderWorkerTabs();
        showToast('Daftar rekan gagal dimuat. Menampilkan catatan Anda.');
      }

      loadActiveView();
    }
  };

  function bindQuickBankBtn() {
    var btn = document.getElementById("quickBankBtn");
    if (!btn || btn.dataset.bkBound === "1") return;
    btn.dataset.bkBound = "1";
    btn.addEventListener("click", function () {
      var sb = (typeof state !== "undefined" && state.client) || (typeof A !== "undefined" && (A.client || A.supabase)) || window.supabase;
      if (!window.BKTransfer || typeof window.BKTransfer.openAccountsViewer !== "function") {
        if (typeof showToast === "function") showToast("Modul Transfer belum termuat. Muat ulang halaman.");
        return;
      }
      if (!sb) {
        if (typeof showToast === "function") showToast("Koneksi Supabase belum siap.");
        return;
      }
      window.BKTransfer.openAccountsViewer({
        client: sb,
        onToast: typeof showToast === "function" ? showToast : null
      });
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindQuickBankBtn);
  } else {
    bindQuickBankBtn();
  }
})(window);


