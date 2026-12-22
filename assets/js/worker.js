(function (global) {
  'use strict';

  const H = global.BKHelpers;
  const A = global.BKAuth;
  const PAGE_SIZE = 20;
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
    selectedTab: 'me', // 'me' | 'debt' | profile.id
    selectedDate: H.todayWib(),
    subTab: 'transactions', // 'transactions' | 'items'
    statusFilter: 'all', // 'all' | 'unpaid' | 'partial' | 'paid' | 'cancelled'
    debtFilter: 'all', // 'all' | 'unpaid' | 'partial' | 'mine'
    search: '',
    page: 0,
    hasNext: false,
    hideAmounts: H.safeStorageGet(HIDE_KEY) === '1',
    openDebtCount: null,
    summaryToken: 0,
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

  function syncBottomNav() {
    dom.navMe.classList.toggle('is-active', state.selectedTab === 'me' && state.subTab === 'transactions');
    dom.navDebt.classList.toggle('is-active', state.selectedTab === 'debt');
    dom.navItems.classList.toggle('is-active', state.selectedTab !== 'debt' && state.subTab === 'items');
    dom.navDebtDot.hidden = !(typeof state.openDebtCount === 'number' && state.openDebtCount > 0);
  }

  function switchTab(tabId) {
    if (state.selectedTab === tabId) return;
    state.selectedTab = tabId;
    state.page = 0;
    if (tabId === 'debt') {
      state.subTab = 'transactions';
    }
    renderWorkerTabs();
    syncToolbarVisibility();
    loadActiveView();
  }

  function switchSubTab(subTab) {
    if (state.selectedTab === 'debt') {
      state.selectedTab = 'me';
    }
    state.subTab = subTab;
    state.page = 0;
    renderWorkerTabs();
    syncToolbarVisibility();
    loadListSection();
  }

  function syncToolbarVisibility() {
    const isDebt = state.selectedTab === 'debt';
    dom.dateBar.hidden = isDebt;
    dom.subtabs.hidden = isDebt;

    dom.subtabTx.classList.toggle('is-active', state.subTab === 'transactions');
    dom.subtabTx.setAttribute('aria-selected', String(state.subTab === 'transactions'));
    dom.subtabItems.classList.toggle('is-active', state.subTab === 'items');
    dom.subtabItems.setAttribute('aria-selected', String(state.subTab === 'items'));

    const showTxControls = isDebt || state.subTab === 'transactions';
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
        document.createTextNode(
          'Menampilkan catatan ' + otherProfile.full_name + ' — Bukan catatan saya.'
        )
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
      // Badge bersifat tambahan; jangan memblokir tampilan utama
    }
  }

  function setSummaryTheme(className) {
    dom.summaryCard.className = 'summary-card' + (className ? ' ' + className : '');
  }

  function renderSummaryLoading(label, themeClass) {
    setSummaryTheme(themeClass);
    dom.summaryCard.replaceChildren(
      H.el('div', { className: 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: label })
      ]),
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
    dom.summaryCard.replaceChildren(
      H.el('div', { className: 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: label })
      ]),
      H.el('div', { className: 'sc-error-row' }, rowChildren)
    );
  }

  function makeEyeButton() {
    return H.el('button', {
      type: 'button',
      className: 'sc-eye-btn',
      'aria-label': state.hideAmounts ? 'Tampilkan nominal' : 'Sembunyikan nominal',
      'aria-pressed': String(state.hideAmounts),
      text: state.hideAmounts ? 'Lihat' : 'Tutup',
      style: { fontSize: '11.5px', fontWeight: '700', width: 'auto', padding: '0 10px' },
      onClick: () => {
        state.hideAmounts = !state.hideAmounts;
        H.safeStorageSet(HIDE_KEY, state.hideAmounts ? '1' : '0');
        if (state.lastSummary && state.lastSummary.mode === 'worker') {
          renderWorkerSummaryCard(state.lastSummary.data);
        } else if (state.lastSummary && state.lastSummary.mode === 'debt') {
          renderDebtSummaryCard(state.lastSummary.count);
        }
      }
    });
  }

  function renderDebtSummaryCard(countVal) {
    state.lastSummary = { mode: 'debt', count: countVal };
    setSummaryTheme('theme-debt');
    dom.summaryCard.replaceChildren(
      H.el('div', { className: 'sc-top' }, [
        H.el('span', { className: 'sc-label', text: 'SEMUA TAGIHAN BELUM LUNAS' })
      ]),
      H.el('div', {
        className: 'sc-amount',
        text: countVal === null ? '—' : countVal + ' nota aktif'
      }),
      H.el('div', {
        className: 'sc-sub',
        style: { marginBottom: '0' },
        text: 'Mencakup seluruh tanggal & semua pekerja agar pelunasan lintas shift mudah dicari.'
      })
    );
  }

  function renderWorkerSummaryCard(data) {
    state.lastSummary = { mode: 'worker', data };
    const isMe = data.worker_id === state.me.id;
    const theme = H.cardThemeClass(A.safeBadgeColor(data.badge_color));
    setSummaryTheme(theme);

    const children = [
      H.el('div', { className: 'sc-top' }, [
        H.el('span', {
          className: 'sc-label',
          text: (isMe ? 'PENJUALAN SAYA · ' : 'PENJUALAN ' + String(data.worker_name).toUpperCase() + ' · ') +
            H.formatDateLabelWib(data.date)
        }),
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
      state.lastUnremitted && state.lastUnremitted.ok && state.lastUnremitted.byWorker[state.lastSummaryWorkerId]
        ? buildUnremittedNode(
            state.lastUnremitted.byWorker[state.lastSummaryWorkerId].unremitted_amount,
            state.lastSummaryWorkerId,
            state.lastUnremitted.byWorker[state.lastSummaryWorkerId].full_name,
            false,
            state.lastUnremitted.byWorker[state.lastSummaryWorkerId],
            () => {
              if (typeof loadSummary === 'function') loadSummary();
            }
          )
        : ''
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

    if (Number(data.receivable_all_time || 0) > 0) {
      children.push(
        H.el('div', { className: 'sc-footer-link' }, [
          H.el('span', {
            text:
              'Total piutang aktif semua hari: ' +
              displayMoney(data.receivable_all_time) +
              ' (' + Number(data.unpaid_count_all_time || 0) + ' nota)'
          }),
          H.el('button', {
            type: 'button',
            className: 'sc-link-btn',
            text: 'Lihat',
            onClick: () => switchTab('debt')
          })
        ])
      );
    }

    dom.summaryCard.replaceChildren(...children);
  }

  async function loadSummarySection() {
    const token = ++state.summaryToken;

    if (state.selectedTab === 'debt') {
      renderSummaryLoading('SEMUA TAGIHAN BELUM LUNAS', 'theme-debt');
      try {
        const { count, error } = await state.client
          .from('transactions')
          .select('id', { count: 'exact', head: true })
          .in('payment_status', ['unpaid', 'partial']);

        if (token !== state.summaryToken) return;
        if (error) {
          renderSummaryError('SEMUA TAGIHAN BELUM LUNAS', 'Gagal memuat jumlah piutang aktif.', 'theme-debt');
          return;
        }
        state.openDebtCount = typeof count === 'number' ? count : 0;
        renderWorkerTabs();
        renderDebtSummaryCard(state.openDebtCount);
      } catch (_err) {
        if (token !== state.summaryToken) return;
        renderSummaryError('SEMUA TAGIHAN BELUM LUNAS', 'Koneksi terputus saat memuat piutang.', 'theme-debt');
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
    try {
      const { data, error } = await client.rpc('get_unremitted_cash_summary');
      if (error || !Array.isArray(data)) {
        return { ok: false, total: 0, byWorker: {} };
      }
      const byWorker = {};
      let total = 0;
      data.forEach((row) => {
        const amt = Number(row.unremitted_amount || 0);
        byWorker[row.worker_id] = {
          worker_id: row.worker_id,
          full_name: row.full_name || 'Pekerja',
          total_cash_received: Number(row.total_cash_received || 0),
          total_deposited: Number(row.total_deposited || 0),
          unremitted_amount: amt
        };
        total += amt;
      });
      return { ok: true, total, byWorker };
    } catch (_e) {
      return { ok: false, total: 0, byWorker: {} };
    }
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

  async function openDepositHistoryModal(client, workerId, titleLabel) {
    const listWrap = H.el('div', {
      style: { display: 'flex', flexDirection: 'column', gap: '8px' }
    }, [
      H.el('div', { text: 'Memuat riwayat setoran...', style: { fontSize: '13px', color: '#64748b' } })
    ]);
    openSimpleOverlay('Riwayat Setoran · ' + titleLabel, [listWrap]);

    try {
      let q = client
        .from('cash_deposits')
        .select('id, worker_id, amount, note, deposited_at')
        .order('deposited_at', { ascending: false })
        .limit(10);
      if (workerId && workerId !== 'all') {
        q = q.eq('worker_id', workerId);
      }
      const { data, error } = await q;
      listWrap.replaceChildren();
      if (error) {
        listWrap.appendChild(H.el('div', { text: 'Gagal memuat riwayat setoran.', style: { fontSize: '13px', color: '#dc2626' } }));
        return;
      }
      if (!data || data.length === 0) {
        listWrap.appendChild(H.el('div', { text: 'Belum ada setoran yang dicatat.', style: { fontSize: '13px', color: '#64748b' } }));
        return;
      }
      data.forEach((d) => {
        listWrap.appendChild(
          H.el('div', {
            style: {
              padding: '10px 12px',
              borderRadius: '12px',
              border: '1px solid #e2e8f0',
              background: '#f8fafc'
            }
          }, [
            H.el('div', {
              style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }
            }, [
              H.el('span', { text: displayMoney(d.amount), style: { fontWeight: '800', color: '#047857', fontSize: '14px' } }),
              H.el('span', { text: H.formatDateTimeWib(d.deposited_at), style: { fontSize: '11px', color: '#64748b' } })
            ]),
            d.note
              ? H.el('div', { text: d.note, style: { fontSize: '12px', color: '#334155', marginTop: '4px' } })
              : null
          ])
        );
      });
    } catch (_e) {
      listWrap.replaceChildren(H.el('div', { text: 'Koneksi gagal saat memuat riwayat.', style: { fontSize: '13px', color: '#dc2626' } }));
    }
  }

  function openRecordDepositModal(client, workerInfo, onDone) {
    const amountInput = H.el('input', {
      type: 'number',
      min: '1',
      step: '100',
      placeholder: 'Contoh: 50000',
      value: workerInfo.unremitted_amount > 0 ? String(workerInfo.unremitted_amount) : '',
      style: {
        width: '100%',
        padding: '10px 12px',
        borderRadius: '10px',
        border: '1px solid #cbd5e1',
        fontSize: '14px',
        boxSizing: 'border-box'
      }
    });
    const noteInput = H.el('input', {
      type: 'text',
      placeholder: 'Catatan (opsional, mis: Setoran mingguan)',
      maxLength: 160,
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
      text: 'Simpan Setoran',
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

    const overlay = openSimpleOverlay('Catat Setoran · ' + workerInfo.full_name, [
      H.el('div', {
        text: 'Saldo belum disetor saat ini: ' + displayMoney(workerInfo.unremitted_amount),
        style: { fontSize: '13px', color: '#334155', marginBottom: '10px' }
      }),
      H.el('div', { style: { marginBottom: '8px' } }, [
        H.el('div', { text: 'Nominal Setoran (Rp)', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
        amountInput
      ]),
      H.el('div', { style: { marginBottom: '8px' } }, [
        H.el('div', { text: 'Catatan', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
        noteInput
      ]),
      errEl,
      saveBtn
    ]);

    saveBtn.addEventListener('click', async () => {
      const amt = Math.round(Number(amountInput.value || 0));
      if (!Number.isFinite(amt) || amt <= 0) {
        errEl.textContent = 'Masukkan nominal setoran lebih dari 0.';
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan...';
      errEl.textContent = '';
      try {
        const { error } = await client.rpc('record_cash_deposit', {
          p_worker_id: workerInfo.worker_id,
          p_amount: amt,
          p_note: noteInput.value.trim() || null
        });
        if (error) {
          errEl.textContent = error.message || 'Gagal menyimpan setoran.';
          saveBtn.disabled = false;
          saveBtn.textContent = 'Simpan Setoran';
          return;
        }
        overlay.remove();
        if (typeof onDone === 'function') onDone();
      } catch (_e) {
        errEl.textContent = 'Koneksi terputus saat menyimpan setoran.';
        saveBtn.disabled = false;
        saveBtn.textContent = 'Simpan Setoran';
      }
    });
  }

  function openDrawerExpenseModal(client, workerInfo, onDone) {
    const accumAmt = Math.max(0, Math.round(Number((workerInfo && workerInfo.unremitted_amount) || 0)));
    const rows = [{ note: '', amount: '' }];

    const itemsWrap = H.el('div', {
      style: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '8px' }
    });

    const summaryEl = H.el('div', {
      style: {
        fontSize: '12px',
        color: '#334155',
        background: '#f1f5f9',
        borderRadius: '10px',
        padding: '8px 10px',
        marginBottom: '8px',
        lineHeight: '1.5'
      }
    });

    const errEl = H.el('div', { style: { fontSize: '12px', color: '#dc2626', minHeight: '16px', marginBottom: '6px' } });

    const addRowBtn = H.el('button', {
      type: 'button',
      text: '+ Tambah Item Belanja',
      style: {
        width: '100%',
        padding: '8px',
        borderRadius: '10px',
        border: '1px dashed #94a3b8',
        background: '#f8fafc',
        color: '#0f172a',
        fontWeight: '700',
        fontSize: '12px',
        cursor: 'pointer',
        marginBottom: '8px'
      }
    });

    const saveBtn = H.el('button', {
      type: 'button',
      text: 'Kirim Ajukan Setoran',
      style: {
        width: '100%',
        padding: '11px',
        borderRadius: '12px',
        border: 'none',
        background: '#0f766e',
        color: '#ffffff',
        fontWeight: '700',
        fontSize: '14px',
        cursor: 'pointer'
      }
    });

    function calcTotalExpense() {
      return rows.reduce((sum, r) => {
        const n = Math.round(Number(r.amount || 0));
        return sum + (Number.isFinite(n) && n > 0 ? n : 0);
      }, 0);
    }

    function updateSummary() {
      const totalExp = calcTotalExpense();
      const estNet = Math.max(0, accumAmt - totalExp);
      summaryEl.textContent =
        'Total Belanja: ' + displayMoney(totalExp) +
        ' · Perkiraan Setor Bersih: ' + displayMoney(estNet);
    }

    function renderRows() {
      itemsWrap.replaceChildren();
      rows.forEach((row, idx) => {
        const noteInp = H.el('input', {
          type: 'text',
          placeholder: idx === 0 ? '1 kg gula' : 'Es batu / Biji kopi / Susu',
          maxLength: 160,
          value: row.note,
          style: {
            flex: '1.6',
            minWidth: '0',
            padding: '8px 10px',
            borderRadius: '9px',
            border: '1px solid #cbd5e1',
            fontSize: '13px',
            boxSizing: 'border-box'
          }
        });
        const amtInp = H.el('input', {
          type: 'number',
          min: '100',
          step: '100',
          placeholder: 'Rp',
          value: row.amount,
          style: {
            flex: '0.9',
            minWidth: '0',
            padding: '8px 10px',
            borderRadius: '9px',
            border: '1px solid #cbd5e1',
            fontSize: '13px',
            boxSizing: 'border-box'
          }
        });

        noteInp.addEventListener('input', () => { rows[idx].note = noteInp.value; });
        amtInp.addEventListener('input', () => {
          rows[idx].amount = amtInp.value;
          updateSummary();
        });

        const line = H.el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [noteInp, amtInp]);

        if (rows.length > 1) {
          const delBtn = H.el('button', {
            type: 'button',
            text: 'x',
            style: {
              border: '1px solid #e2e8f0',
              background: '#fff',
              color: '#dc2626',
              borderRadius: '8px',
              padding: '7px 9px',
              fontWeight: '700',
              cursor: 'pointer'
            }
          });
          delBtn.addEventListener('click', () => {
            rows.splice(idx, 1);
            renderRows();
          });
          line.appendChild(delBtn);
        }

        itemsWrap.appendChild(line);
      });
      updateSummary();
    }

    addRowBtn.addEventListener('click', () => {
      rows.push({ note: '', amount: '' });
      renderRows();
    });

    renderRows();

    const lockedAmountInput = H.el('input', {
      type: 'text',
      readOnly: true,
      value: displayMoney(accumAmt),
      style: {
        width: '100%',
        padding: '10px 12px',
        borderRadius: '10px',
        border: '1px solid #cbd5e1',
        background: '#f1f5f9',
        color: '#0f172a',
        fontWeight: '700',
        fontSize: '14px',
        boxSizing: 'border-box'
      }
    });

    const overlay = openSimpleOverlay('Ajukan Setoran · ' + (workerInfo && workerInfo.full_name ? workerInfo.full_name : 'Barista'), [
      H.el('div', {
        text: 'Jumlah setoran terkunci sesuai akumulasi. Verifikasi & pengesahan final tetap di CEO.',
        style: { fontSize: '12px', color: '#475569', marginBottom: '8px' }
      }),
      H.el('div', { style: { marginBottom: '8px' } }, [
        H.el('div', { text: 'Jumlah Setoran (Terkunci)', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
        lockedAmountInput
      ]),
      H.el('div', { text: 'Catatan Belanja Laci', style: { fontSize: '12px', fontWeight: '700', marginBottom: '4px', color: '#334155' } }),
      itemsWrap,
      addRowBtn,
      summaryEl,
      errEl,
      saveBtn
    ]);

    saveBtn.addEventListener('click', async () => {
      const validRows = rows
        .map((r) => ({
          item_note: String(r.note || '').trim(),
          amount: Math.round(Number(r.amount || 0))
        }))
        .filter((r) => r.item_note.length >= 2 || r.amount > 0);

      if (!validRows.length) {
        errEl.textContent = 'Isi minimal 1 item belanja dan nominalnya.';
        return;
      }

      for (const r of validRows) {
        if (r.item_note.length < 2) {
          errEl.textContent = 'Setiap item belanja harus punya nama/keterangan.';
          return;
        }
        if (!Number.isFinite(r.amount) || r.amount <= 0) {
          errEl.textContent = 'Nominal belanja "' + r.item_note + '" harus lebih dari 0.';
          return;
        }
      }

      saveBtn.disabled = true;
      saveBtn.textContent = 'Mengirim...';
      errEl.textContent = '';

      try {
        const { data: userData, error: userErr } = await client.auth.getUser();
        const uid = userData && userData.user ? userData.user.id : null;
        if (userErr || !uid) {
          errEl.textContent = 'Sesi login tidak valid.';
          saveBtn.disabled = false;
          saveBtn.textContent = 'Kirim Ajukan Setoran';
          return;
        }

        const payload = validRows.map((r) => ({
          worker_id: uid,
          amount: r.amount,
          item_note: r.item_note + ' [Akumulasi ' + accumAmt + ']',
          status: 'pending'
        }));

        const { error } = await client
          .from('drawer_expense_requests')
          .insert(payload);

        if (error) {
          errEl.textContent = error.message || 'Gagal mengirim ajuan setoran.';
          saveBtn.disabled = false;
          saveBtn.textContent = 'Kirim Ajukan Setoran';
          return;
        }

        overlay.remove();
        if (typeof onDone === 'function') onDone();
      } catch (_e) {
        errEl.textContent = 'Koneksi terputus saat mengirim ajuan.';
        saveBtn.disabled = false;
        saveBtn.textContent = 'Kirim Ajukan Setoran';
      }
    });
  }

  function buildUnremittedNode(unremittedAmt, workerId, labelName, isAdmin, workerInfo, onAfterSave) {
    const btns = [
      H.el('button', {
        type: 'button',
        text: 'Riwayat',
        style: {
          border: '1px solid rgba(255,255,255,0.28)',
          background: 'rgba(255,255,255,0.12)',
          color: '#ffffff',
          fontSize: '11px',
          fontWeight: '700',
          padding: '5px 10px',
          borderRadius: '999px',
          cursor: 'pointer'
        }
      })
    ];
    btns[0].addEventListener('click', () => {
      openDepositHistoryModal(state.client, workerId, labelName);
    });

    if (!isAdmin) {
      const expBtn = H.el('button', {
        type: 'button',
        text: 'Ajukan Setoran',
        style: {
          border: 'none',
          background: 'rgba(255,255,255,0.92)',
          color: '#0f172a',
          fontSize: '11px',
          fontWeight: '700',
          padding: '5px 10px',
          borderRadius: '999px',
          cursor: 'pointer'
        }
      });
      expBtn.addEventListener('click', () => {
        openDrawerExpenseModal(state.client, workerInfo || { worker_id: workerId, full_name: labelName }, onAfterSave);
      });
      btns.push(expBtn);
    }

    if (isAdmin && workerInfo) {
      const depBtn = H.el('button', {
        type: 'button',
        text: 'Catat Setoran',
        style: {
          border: 'none',
          background: 'rgba(255,255,255,0.92)',
          color: '#0f172a',
          fontSize: '11px',
          fontWeight: '700',
          padding: '5px 10px',
          borderRadius: '999px',
          cursor: 'pointer'
        }
      });
      depBtn.addEventListener('click', () => {
        openRecordDepositModal(state.client, workerInfo, onAfterSave);
      });
      btns.push(depBtn);
    }

    return H.el('div', {
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        marginTop: '8px',
        padding: '8px 10px',
        borderRadius: '12px',
        background: 'rgba(255, 255, 255, 0.10)',
        border: '1px solid rgba(255, 255, 255, 0.14)'
      }
    }, [
      H.el('div', { style: { minWidth: '0' } }, [
        H.el('div', {
          text: 'Belum Disetor (Akumulasi)',
          style: { fontSize: '11px', opacity: '0.82', lineHeight: '1.2', marginBottom: '2px' }
        }),
        H.el('div', {
          text: displayMoney(unremittedAmt),
          style: { fontSize: '14px', fontWeight: '800', lineHeight: '1.2' }
        })
      ]),
      H.el('div', { style: { display: 'flex', gap: '6px', flexShrink: '0' } }, btns)
    ]);
  }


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
    let selected = initialMethod || 'cash';
    const options = [
      { id: 'cash', label: 'Tunai' },
      { id: 'qris', label: 'QRIS' },
      { id: 'transfer', label: 'Transfer' }
    ];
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
          entry = { methods: new Set(), crossShift: false };
          metaMap.set(p.transaction_id, entry);
        }
        entry.methods.add(p.payment_method || 'cash');
        const creator = creatorByTx.get(p.transaction_id);
        if (p.received_by && creator && p.received_by !== creator) {
          entry.crossShift = true;
        }
      });
    } catch (_err) {
      // Badge tambahan bersifat opsional agar daftar utama tetap tampil
    }
    return metaMap;
  }

  async function loadTransactionsList(token) {
    renderListMessage('Memuat transaksi...', 'Mengambil data dari database.', null);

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

      const wrap = H.el('div', { className: 'list-wrap' });
      visible.forEach((tx) => {
        const color = getWorkerColor(tx.created_by);
        const creator = getWorkerName(tx.created_by);
        const isMine = tx.created_by === state.me.id;
        const st = H.statusInfo(tx.payment_status);
        const isDebt = tx.payment_status === 'unpaid' || tx.payment_status === 'partial';
        const ageDays = isDebt ? H.debtAgeDaysWib(tx.created_at) : 0;
        const isOverdue = isDebt && ageDays >= 30;
        const meta = payMetaByTx.get(tx.id);
        const isCrossShift = Boolean(
          (tx.paid_by && tx.paid_by !== tx.created_by) || (meta && meta.crossShift)
        );

        const cardChildren = [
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
              isMine ? H.el('span', { className: 'me-tag', text: 'Saya' }) : null,
              document.createTextNode(
                '· ' +
                (state.selectedTab === 'debt'
                  ? H.formatDateTimeWib(tx.created_at)
                  : H.formatTimeWib(tx.created_at))
              )
            ]),
            H.el('span', { className: 'status-badge ' + st.cls, text: st.label })
          ])
        ];

        const bottomRow = [
          H.el('span', { className: 'tx-meta', text: tx.transaction_number })
        ];
        if (tx.payment_status === 'partial' || tx.payment_status === 'unpaid') {
          bottomRow.push(
            H.el('span', {
              className: 'tx-remaining',
              text: 'Sisa ' + H.formatRupiah(tx.remaining_amount)
            })
          );
        }
        cardChildren.push(H.el('div', { className: 'tx-meta-row' }, bottomRow));

        const pills = [];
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
            className: 'tx-card' + (isOverdue ? ' tx-card--overdue' : ''),
            style: { borderLeftColor: color },
            onClick: () => openDetailModal(tx.id)
          },
          cardChildren
        );
        wrap.appendChild(card);
      });

      dom.listContainer.replaceChildren(wrap);

      const showPager = state.page > 0 || state.hasNext;
      dom.pager.hidden = !showPager;
      if (showPager) {
        dom.pagerInfo.textContent = 'Halaman ' + (state.page + 1);
        dom.prevPageBtn.disabled = state.page === 0;
        dom.nextPageBtn.disabled = !state.hasNext;
      }
    } catch (_err) {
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

  function loadListSection() {
    const token = ++state.listToken;
    if (state.selectedTab !== 'debt' && state.subTab === 'items') {
      loadItemsSummaryList(token);
    } else {
      loadTransactionsList(token);
    }
  }

  function loadActiveView() {
    loadSummarySection();
    loadListSection();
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
      placeholder: 'Contoh: Budi',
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
      const nameInput = H.el('input', {
        type: 'text',
        className: 'input',
        maxlength: '100',
        placeholder: 'Nama produk (mis. Kopi Gula Aren)',
        list: 'menuSuggestions',
        autocapitalize: 'sentences'
      });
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
        placeholder: 'Contoh: 20000'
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
          text: 'Transaksi baru disimpan dengan status awal Belum Lunas. Jika pembeli langsung bayar, lanjut tekan "QRIS", "Bayar Cicil", atau "Tandai Lunas" di layar berikutnya.'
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
                        ? H.el('span', { className: 'meta-pill meta-pill--cross', style: { marginTop: '4px', display: 'inline-flex' }, text: 'Lintas shift' })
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
          H.el('button', {
            type: 'button',
            className: 'btn-qris',
            style: { width: '100%', marginBottom: '8px' },
            text: 'QRIS',
            onClick: () => openQrisModal(tx)
          })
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
              text: 'Tandai Lunas',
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

  // ===== MODAL 4B: QRIS DINAMIS LOKAL =====
  function openQrisModal(tx) {
    state.payDraftKey = null;
    state.payDraftSig = null;

    const rem = Number(tx.remaining_amount);
    let activeAmount = null;
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const amtInput = H.el('input', {
      id: 'qrisAmtInput',
      type: 'text',
      inputmode: 'numeric',
      className: 'input',
      placeholder: 'Contoh: 45000'
    });
    const amtErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });

    const canvas = H.el('canvas', { className: 'qris-canvas', 'aria-label': 'Kode QRIS pembayaran' });
    const amtDisplay = H.el('div', { className: 'qris-amount', text: '' });
    const previewBox = H.el('div', { className: 'qris-preview', hidden: true }, [
      H.el('div', { className: 'qris-label', text: 'Scan QRIS ini sesuai nominal' }),
      amtDisplay,
      canvas,
      H.el('div', { className: 'alert is-info', style: { marginTop: '10px', marginBottom: '0', textAlign: 'left' }, text: 'Pastikan notifikasi dana masuk benar-benar terlihat sebelum menekan "Sudah Masuk, Simpan Bayar".' })
    ]);

    const saveBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      text: 'Sudah Masuk, Simpan Bayar',
      disabled: true
    });
    const backBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'Kembali',
      onClick: () => openDetailModal(tx.id)
    });

    function hidePreview() {
      activeAmount = null;
      previewBox.hidden = true;
      previewBox.style.display = 'none';
      saveBtn.disabled = true;
    }
    amtInput.addEventListener('input', () => {
      amtErr.hidden = true;
      alertBox.hidden = true;
      hidePreview();
    });

    const fillBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      style: { minHeight: '38px', fontSize: '12.5px', padding: '6px 10px' },
      text: 'Isi Sisa (' + H.formatRupiah(rem) + ')',
      onClick: () => {
        amtInput.value = String(rem);
        amtErr.hidden = true;
        alertBox.hidden = true;
        hidePreview();
      }
    });

    const showBtn = H.el('button', {
      type: 'button',
      className: 'btn-qris',
      style: { width: '100%' },
      text: 'Tampilkan QRIS',
      onClick: () => {
        amtErr.hidden = true;
        alertBox.hidden = true;
        const parsed = H.parseRupiahInput(amtInput.value, 1, rem);
        if (!parsed.valid) {
          amtInput.setAttribute('aria-invalid', 'true');
          amtErr.textContent = parsed.error || 'Nominal tidak valid.';
          amtErr.hidden = false;
          hidePreview();
          return;
        }
        amtInput.removeAttribute('aria-invalid');
        if (!global.BKQris || typeof global.BKQris.buildDynamicQris !== 'function') {
          alertBox.textContent = 'Modul QRIS belum termuat. Muat ulang halaman.';
          alertBox.hidden = false;
          return;
        }
        try {
          const payload = global.BKQris.buildDynamicQris(parsed.value);
          global.BKQris.renderQrToCanvas(canvas, payload, 240);
          activeAmount = parsed.value;
          amtDisplay.textContent = H.formatRupiah(parsed.value);
          previewBox.removeAttribute('hidden');
          previewBox.hidden = false;
          previewBox.style.display = 'block';
          saveBtn.disabled = false;
        } catch (err) {
          hidePreview();
          alertBox.textContent = err && err.message ? err.message : 'Gagal membuat barcode QRIS.';
          alertBox.hidden = false;
        }
      }
    });

    saveBtn.addEventListener('click', async () => {
      if (state.modalBusy || !activeAmount) return;
      alertBox.hidden = true;
      const sig = JSON.stringify({ txId: tx.id, amount: activeAmount, note: null, method: 'qris' });
      if (!state.payDraftKey || state.payDraftSig !== sig) {
        state.payDraftKey = H.generateUuid();
        state.payDraftSig = sig;
      }

      state.modalBusy = true;
      saveBtn.disabled = true;
      backBtn.disabled = true;
      showBtn.disabled = true;
      fillBtn.disabled = true;
      amtInput.disabled = true;
      saveBtn.textContent = 'Menyimpan...';

      try {
        const { error } = await state.client.rpc('record_payment', {
          p_idempotency_key: state.payDraftKey,
          p_transaction_id: tx.id,
          p_amount: activeAmount,
          p_note: null,
          p_payment_method: 'qris'
        });
        if (error) {
          const mapped = H.mapSupabaseError(error);
          if (mapped.code === 'TX_NOT_PAYABLE' || mapped.code === 'AMOUNT_EXCEEDS_REMAINING') {
            alertBox.textContent = mapped.message;
          } else {
            alertBox.textContent = mapped.message;
          }
          alertBox.hidden = false;
          return;
        }
        state.payDraftKey = null;
        state.payDraftSig = null;
        state.modalBusy = false;
        closeModal(true);
        showToast('Pembayaran QRIS tersimpan', 'success');
        loadActiveView();
        loadOpenDebtBadge();
      } catch (_err) {
        alertBox.textContent = 'Koneksi terputus. Coba ulang — tidak akan tercatat ganda.';
        alertBox.hidden = false;
      } finally {
        state.modalBusy = false;
        saveBtn.disabled = !activeAmount;
        backBtn.disabled = false;
        showBtn.disabled = false;
        fillBtn.disabled = false;
        amtInput.disabled = false;
        saveBtn.textContent = 'Sudah Masuk, Simpan Bayar';
      }
    });

    openModal(
      'QRIS · ' + tx.transaction_number,
      [
        alertBox,
        H.el('div', { className: 'field' }, [
          H.el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' } }, [
            H.el('label', { for: 'qrisAmtInput', style: { marginBottom: '0' }, text: 'Nominal (maks. ' + H.formatRupiah(rem) + ')' }),
            fillBtn
          ]),
          amtInput,
          amtErr
        ]),
        showBtn,
        previewBox
      ],
      [H.el('div', { className: 'btn-row', style: { marginTop: '0' } }, [backBtn, saveBtn])]
    );

    amtInput.value = String(rem);
    if (global.BKQris && typeof global.BKQris.hasStaticQris === 'function' && global.BKQris.hasStaticQris()) {
      showBtn.click();
    }
  }

  // ===== MODAL 4: BAYAR CICIL =====
  function openInstallmentModal(tx) {
    state.payDraftKey = null;
    state.payDraftSig = null;

    const rem = Number(tx.remaining_amount);
    const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });
    const methodSel = createMethodSelector('cash', () => { alertBox.hidden = true; });
    const amtInput = H.el('input', {
      id: 'payAmtInput',
      type: 'text',
      inputmode: 'numeric',
      className: 'input',
      placeholder: 'Masukkan nominal bayar'
    });
    const amtErr = H.el('p', { className: 'field-error', role: 'alert', hidden: true });
    const noteInput = H.el('input', {
      id: 'payNoteInput',
      type: 'text',
      className: 'input',
      maxlength: '200',
      placeholder: 'Contoh: Cicilan ke-1 (opsional)'
    });
    const previewEl = H.el('div', {
      className: 'hint-text',
      style: { fontWeight: '700', color: '#3730A3' },
      text: 'Sisa tagihan saat ini: ' + H.formatRupiah(rem)
    });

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
    });
    noteInput.addEventListener('input', () => {
      alertBox.hidden = true;
    });

    const quickRow = H.el('div', { className: 'quick-nominal-row' });
    [10000, 20000, 50000].forEach((val) => {
      if (val < rem) {
        quickRow.appendChild(
          H.el('button', {
            type: 'button',
            className: 'chip',
            text: H.formatRupiah(val),
            onClick: () => {
              amtInput.value = String(val);
              amtErr.hidden = true;
              amtInput.removeAttribute('aria-invalid');
              updatePreview();
            }
          })
        );
      }
    });
    quickRow.appendChild(
      H.el('button', {
        type: 'button',
        className: 'chip',
        text: 'Sisa Penuh',
        onClick: () => {
          amtInput.value = String(rem);
          amtErr.hidden = true;
          amtInput.removeAttribute('aria-invalid');
          updatePreview();
        }
      })
    );

    const backBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary',
      text: 'Kembali',
      onClick: () => openDetailModal(tx.id)
    });

    const submitBtn = H.el('button', {
      type: 'button',
      className: 'btn-success',
      text: 'Simpan Bayar',
      onClick: async () => {
        if (state.modalBusy) return;
        alertBox.hidden = true;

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
        const sig = JSON.stringify({ txId: tx.id, amount: parsed.value, note: noteVal || null, method });
        if (state.payDraftSig !== sig || !state.payDraftKey) {
          state.payDraftSig = sig;
          state.payDraftKey = H.generateUuid();
        }

        state.modalBusy = true;
        submitBtn.disabled = true;
        backBtn.disabled = true;
        methodSel.setDisabled(true);
        submitBtn.textContent = 'Menyimpan...';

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

          state.payDraftKey = null;
          state.payDraftSig = null;
          state.modalBusy = false;

          showToast(
            data && data.replayed
              ? 'Pembayaran sudah tercatat sebelumnya (tidak ganda).'
              : data && data.payment_status === 'paid'
                ? 'Cicilan terakhir diterima — Transaksi Lunas!'
                : 'Cicilan ' + H.formatRupiah(parsed.value) + ' berhasil dicatat.'
          );
          loadActiveView();
          loadOpenDebtBadge();
          openDetailModal(tx.id);
        } catch (_err) {
          alertBox.textContent =
            'Koneksi terputus. Tekan "Simpan Bayar" lagi — pembayaran tidak akan tercatat ganda.';
          alertBox.hidden = false;
        } finally {
          state.modalBusy = false;
          submitBtn.disabled = false;
          backBtn.disabled = false;
          methodSel.setDisabled(false);
          submitBtn.textContent = 'Simpan Bayar';
        }
      }
    });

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
          methodSel.node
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
          text: 'Untuk koreksi transaksi, pembatalan, atau reset kata sandi, hubungi Super Admin GANTI NAMA JADI NAMA WARKOP.'
        })
      ],
      [logoutModalBtn]
    );
  }

  function bindEvents() {
    dom.refreshBtn.addEventListener('click', () => {
      loadActiveView();
      loadOpenDebtBadge();
      showToast('Data disegarkan.');
    });

    dom.prevDateBtn.addEventListener('click', () => {
      state.selectedDate = H.shiftDateStr(state.selectedDate, -1);
      state.page = 0;
      syncToolbarVisibility();
      loadActiveView();
    });

    dom.nextDateBtn.addEventListener('click', () => {
      const next = H.shiftDateStr(state.selectedDate, 1);
      const today = H.todayWib();
      if (next > today) return;
      state.selectedDate = next;
      state.page = 0;
      syncToolbarVisibility();
      loadActiveView();
    });

    dom.todayBtn.addEventListener('click', () => {
      const today = H.todayWib();
      if (state.selectedDate === today) return;
      state.selectedDate = today;
      state.page = 0;
      syncToolbarVisibility();
      loadActiveView();
    });

    dom.dateInput.addEventListener('change', () => {
      const val = dom.dateInput.value;
      const today = H.todayWib();
      if (!H.isValidDateStr(val)) {
        dom.dateInput.value = state.selectedDate;
        return;
      }
      state.selectedDate = val > today ? today : val;
      state.page = 0;
      syncToolbarVisibility();
      loadActiveView();
    });

    dom.quickAddBtn.addEventListener('click', openNewTransactionModal);
    dom.quickDebtBtn.addEventListener('click', () => switchTab('debt'));
    dom.quickItemsBtn.addEventListener('click', () => switchSubTab('items'));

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

    dom.navMe.addEventListener('click', () => {
      state.selectedTab = 'me';
      state.subTab = 'transactions';
      state.page = 0;
      renderWorkerTabs();
      syncToolbarVisibility();
      loadActiveView();
    });
    dom.navDebt.addEventListener('click', () => switchTab('debt'));
    dom.navFab.addEventListener('click', openNewTransactionModal);
    dom.navItems.addEventListener('click', () => switchSubTab('items'));
    dom.navAccount.addEventListener('click', openAccountModal);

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
      quickAddBtn: document.getElementById('quickAddBtn'),
      quickDebtBtn: document.getElementById('quickDebtBtn'),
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
      loadOpenDebtBadge();
    }
  };
})(window);
