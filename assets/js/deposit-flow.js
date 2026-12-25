(function (global) {
  'use strict';

  const H = global.BKHelpers;

  function statusMeta(status) {
    if (status === 'approved') return { label: 'Disetujui', cls: 'is-approved' };
    if (status === 'rejected') return { label: 'Ditolak', cls: 'is-rejected' };
    if (status === 'cancelled') return { label: 'Dibatalkan', cls: 'is-cancelled' };
    return { label: 'Menunggu CEO', cls: 'is-pending' };
  }

  function safeMoney(fmtFn, val) {
    return typeof fmtFn === 'function' ? fmtFn(val) : H.formatRupiah(val);
  }

  function friendlyErr(err, fallback) {
    if (!err) return fallback || 'Terjadi gangguan. Silakan coba lagi.';
    const mapped = H.mapRpcError(err);
    const raw = String(err.message || '');
    if (mapped && mapped.message && mapped.message !== 'Terjadi gangguan saat memproses permintaan. Silakan coba lagi.') {
      return mapped.message;
    }
    return raw || fallback || 'Terjadi gangguan. Silakan coba lagi.';
  }

  function openSheet(titleText, bodyNodes, opts) {
    const o = opts || {};
    const existing = document.getElementById('bk-deposit-overlay');
    if (existing) existing.remove();

    let isLocked = false;
    const closeBtn = H.el('button', {
      type: 'button',
      className: 'dep-sheet-close',
      'aria-label': 'Tutup jendela',
      text: '×'
    });

    const bodyEl = H.el('div', { className: 'dep-sheet-body' }, bodyNodes || []);
    const overlay = H.el('div', {
      id: 'bk-deposit-overlay',
      className: 'dep-overlay',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': titleText
    }, [
      H.el('div', { className: 'dep-sheet' }, [
        H.el('div', { className: 'dep-sheet-head' }, [
          H.el('div', { className: 'dep-sheet-title', text: titleText }),
          closeBtn
        ]),
        bodyEl
      ])
    ]);

    function onKey(ev) {
      if (ev.key === 'Escape' && !isLocked) close();
    }

    function close() {
      if (isLocked) return;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (typeof o.onClose === 'function') o.onClose();
    }

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay && !isLocked) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);

    return {
      overlay,
      bodyEl,
      close,
      setLocked(flag) {
        isLocked = Boolean(flag);
        closeBtn.disabled = isLocked;
      }
    };
  }

  // Ambil ringkasan kas belum disetor + info ajuan pending (1 RPC)
  async function fetchSummary(client) {
    try {
      const { data, error } = await client.rpc('get_unremitted_cash_summary');
      if (error || !Array.isArray(data)) {
        return { ok: false, total: 0, pendingCount: 0, list: [], byWorker: {} };
      }
      const byWorker = {};
      const list = [];
      let total = 0;
      let pendingCount = 0;

      data.forEach((row) => {
        const amt = Number(row.unremitted_amount || 0);
        const entry = {
          worker_id: row.worker_id,
          full_name: row.full_name || 'Pekerja',
          total_cash_received: Number(row.total_cash_received || 0),
          total_deposited: Number(row.total_deposited || 0),
          total_approved_expenses: Number(row.total_approved_expenses || 0),
          unremitted_amount: amt,
          pending_request_id: row.pending_request_id || null,
          pending_request_net:
            row.pending_request_net === null || row.pending_request_net === undefined
              ? null
              : Number(row.pending_request_net)
        };
        byWorker[row.worker_id] = entry;
        list.push(entry);
        total += amt;
        if (entry.pending_request_id) pendingCount += 1;
      });

      return { ok: true, total, pendingCount, list, byWorker };
    } catch (_e) {
      return { ok: false, total: 0, pendingCount: 0, list: [], byWorker: {} };
    }
  }

  async function fetchWorkerFreshBalance(client, workerId) {
    const res = await fetchSummary(client);
    if (!res.ok) return { ok: false, info: null };
    return { ok: true, info: res.byWorker[workerId] || null };
  }

  async function fetchExpensesForRequests(client, reqIds) {
    if (!Array.isArray(reqIds) || reqIds.length === 0) return {};
    const { data, error } = await client
      .from('drawer_expense_requests')
      .select('id, deposit_request_id, amount, item_note, status, created_at')
      .in('deposit_request_id', reqIds)
      .order('created_at', { ascending: true });
    if (error || !Array.isArray(data)) return {};
    const map = {};
    data.forEach((item) => {
      if (!item.deposit_request_id) return;
      if (!map[item.deposit_request_id]) map[item.deposit_request_id] = [];
      map[item.deposit_request_id].push(item);
    });
    return map;
  }

  function makeExpenseListNode(items, fmtMoney) {
    if (!items || items.length === 0) return null;
    const ul = H.el('ul', { className: 'dep-list-mini' });
    items.forEach((it) => {
      const st =
        it.status === 'approved' ? ' (Disetujui)' :
        it.status === 'rejected' ? ' (Ditolak)' : '';
      ul.appendChild(
        H.el('li', {
          text: String(it.item_note || 'Belanja') + ' — ' + safeMoney(fmtMoney, it.amount) + st
        })
      );
    });
    return ul;
  }

    // ---------------------------------------------------------------------------
  // 1. RIWAYAT (2 tab: Setoran Sah & Ajuan Setoran + Infinite Scroll + Lihat rincian)
  // ---------------------------------------------------------------------------
  function openHistoryModal(opts) {
    const { client, workerId, titleLabel, fmtMoney, isAdmin, getProfileName, onDone } = opts;
    const PAGE_SIZE = 15;

    let activeTab = opts.initialTab === 'requests' ? 'requests' : 'deposits';
    let isLoading = false;
    let hasMore = true;
    let cursor = null; // { ts, id }
    let requestSeq = 0;
    let observer = null;

    const listWrap = H.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    const footerEl = H.el('div', { className: 'dep-scroll-footer' });
    const sentinel = H.el('div', { className: 'dep-scroll-sentinel', 'aria-hidden': 'true' });

    const tabDepBtn = H.el('button', { type: 'button', className: 'dep-tab', text: 'Setoran Sah' });
    const tabReqBtn = H.el('button', { type: 'button', className: 'dep-tab', text: 'Ajuan Setoran' });

    function syncTabs() {
      tabDepBtn.classList.toggle('is-active', activeTab === 'deposits');
      tabReqBtn.classList.toggle('is-active', activeTab === 'requests');
      tabDepBtn.setAttribute('aria-pressed', String(activeTab === 'deposits'));
      tabReqBtn.setAttribute('aria-pressed', String(activeTab === 'requests'));
    }

    function stopObserver() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    }

    function setFooter(mode, errText) {
      footerEl.replaceChildren();
      if (mode === 'loading') {
        footerEl.appendChild(H.el('div', { className: 'dep-hint', text: 'Memuat riwayat lainnya...' }));
      } else if (mode === 'end') {
        footerEl.appendChild(H.el('div', { className: 'dep-hint', text: 'Semua riwayat sudah tampil.' }));
      } else if (mode === 'error') {
        footerEl.appendChild(H.el('div', { className: 'dep-err', text: errText || 'Gagal memuat riwayat berikutnya.' }));
        footerEl.appendChild(
          H.el('button', {
            type: 'button',
            className: 'dep-btn is-outline',
            text: 'Coba lagi',
            onClick: () => loadNextPage(false)
          })
        );
      }
    }

    function startObserver(rootEl) {
      stopObserver();
      if (typeof IntersectionObserver !== 'function') return;
      observer = new IntersectionObserver((entries) => {
        if (!entries || !entries[0] || !entries[0].isIntersecting) return;
        if (!isLoading && hasMore) loadNextPage(false);
      }, {
        root: rootEl || null,
        rootMargin: '120px 0px'
      });
      observer.observe(sentinel);
    }

    function buildDepositCard(d) {
      const wName = (workerId === 'all' && typeof getProfileName === 'function')
        ? getProfileName(d.worker_id)
        : '';
      return H.el('div', { className: 'dep-card' }, [
        H.el('div', { className: 'dep-card-head' }, [
          H.el('span', {
            text: safeMoney(fmtMoney, d.amount),
            style: { fontWeight: '800', fontSize: '15px', color: '#047857' }
          }),
          H.el('span', {
            className: 'dep-badge ' + (d.deposit_request_id ? 'is-approved' : 'is-info'),
            text: d.deposit_request_id ? 'Via Ajuan' : 'Catat Manual'
          })
        ]),
        H.el('div', {
          className: 'dep-hint',
          text: (wName ? wName + ' · ' : '') + H.formatDateTimeWib(d.deposited_at)
        }),
        d.note ? H.el('div', { style: { fontSize: '12.5px', color: '#334155' }, text: d.note }) : null
      ]);
    }

    function buildRequestCard(r, expItems) {
      const st = statusMeta(r.status);
      const wName = (workerId === 'all' && typeof getProfileName === 'function')
        ? getProfileName(r.worker_id)
        : '';
      const expList = makeExpenseListNode(expItems, fmtMoney);

      const detailNodes = [];
      if (expList) detailNodes.push(expList);
      if (r.worker_note) {
        detailNodes.push(H.el('div', { className: 'dep-hint', text: 'Catatan barista: ' + r.worker_note }));
      }
      if (r.review_note) {
        detailNodes.push(
          H.el('div', {
            className: 'dep-hint',
            style: { color: r.status === 'rejected' ? '#9F1239' : '#334155', fontWeight: '600' },
            text: (r.status === 'rejected' ? 'Alasan tolak: ' : r.status === 'cancelled' ? 'Alasan batal: ' : 'Catatan CEO: ') + r.review_note
          })
        );
      }

      const cardNodes = [
        H.el('div', { className: 'dep-card-head' }, [
          H.el('span', { className: 'dep-badge ' + st.cls, text: st.label }),
          H.el('span', { className: 'dep-hint', text: H.formatDateTimeWib(r.created_at) })
        ]),
        wName ? H.el('div', { style: { fontWeight: '700', fontSize: '13.5px' }, text: wName }) : null,
        H.el('div', { className: 'dep-kv' }, [
          H.el('span', { className: 'dep-kv-label', text: 'Saldo saat ajuan' }),
          H.el('span', { className: 'dep-kv-val', text: safeMoney(fmtMoney, r.expected_cash_amount) })
        ]),
        Number(r.requested_expense_total || 0) > 0
          ? H.el('div', { className: 'dep-kv' }, [
              H.el('span', { className: 'dep-kv-label', text: 'Belanja laci diajukan' }),
              H.el('span', { className: 'dep-kv-val', text: safeMoney(fmtMoney, r.requested_expense_total) })
            ])
          : null,
        r.status === 'approved'
          ? H.el('div', { className: 'dep-kv is-total' }, [
              H.el('span', { className: 'dep-kv-label', text: 'Uang fisik diterima CEO' }),
              H.el('span', { className: 'dep-kv-val', style: { color: '#047857' }, text: safeMoney(fmtMoney, r.approved_cash_amount || 0) })
            ])
          : H.el('div', { className: 'dep-kv is-total' }, [
              H.el('span', { className: 'dep-kv-label', text: 'Rencana setor bersih' }),
              H.el('span', { className: 'dep-kv-val', text: safeMoney(fmtMoney, r.expected_net_cash) })
            ])
      ];

      if (detailNodes.length > 0) {
        const detailsEl = H.el('details', { className: 'dep-details' }, [
          H.el('summary', { className: 'dep-details-sum', text: 'Lihat rincian' }),
          H.el('div', { className: 'dep-details-body' }, detailNodes)
        ]);
        cardNodes.push(detailsEl);
      }

      if (isAdmin && r.status === 'pending') {
        cardNodes.push(
          H.el('button', {
            type: 'button',
            className: 'dep-btn is-primary',
            text: 'Verifikasi Ajuan Ini',
            onClick: () => {
              sheet.close();
              openReviewModal({
                client,
                requestId: r.id,
                workerName: wName || titleLabel,
                fmtMoney,
                onDone
              });
            }
          })
        );
      }

      return H.el('div', { className: 'dep-card' }, cardNodes);
    }

    async function loadNextPage(isReset) {
      if (isLoading && !isReset) return;
      if (!hasMore && !isReset) return;

      const mySeq = ++requestSeq;
      const myTab = activeTab;
      if (isReset) {
        cursor = null;
        hasMore = true;
        listWrap.replaceChildren();
      }

      isLoading = true;
      setFooter('loading');

      try {
        if (myTab === 'deposits') {
          let q = client
            .from('cash_deposits')
            .select('id, worker_id, amount, note, deposited_at, deposit_request_id')
            .order('deposited_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(PAGE_SIZE + 1);
          if (workerId && workerId !== 'all') q = q.eq('worker_id', workerId);
          if (cursor) {
            q = q.or(`deposited_at.lt.${cursor.ts},and(deposited_at.eq.${cursor.ts},id.lt.${cursor.id})`);
          }

          const { data, error } = await q;
          if (mySeq !== requestSeq) return;
          if (error) {
            setFooter('error', isReset ? 'Gagal memuat riwayat setoran.' : 'Gagal memuat riwayat berikutnya.');
            return;
          }

          const allRows = Array.isArray(data) ? data : [];
          hasMore = allRows.length > PAGE_SIZE;
          const rows = hasMore ? allRows.slice(0, PAGE_SIZE) : allRows;

          if (isReset && rows.length === 0) {
            listWrap.replaceChildren(H.el('div', { className: 'dep-hint', text: 'Belum ada setoran fisik yang dicatat.' }));
            footerEl.replaceChildren();
            stopObserver();
            return;
          }

          const frag = document.createDocumentFragment();
          rows.forEach((d) => frag.appendChild(buildDepositCard(d)));
          listWrap.appendChild(frag);

          const last = rows[rows.length - 1];
          if (last) cursor = { ts: last.deposited_at, id: last.id };
          setFooter(hasMore ? 'idle' : 'end');
          if (!hasMore) stopObserver();
        } else {
          let q = client
            .from('deposit_requests')
            .select('id, worker_id, expected_cash_amount, requested_expense_total, expected_net_cash, approved_cash_amount, approved_expense_total, worker_note, review_note, status, created_at, reviewed_at, cancelled_at')
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(PAGE_SIZE + 1);
          if (workerId && workerId !== 'all') q = q.eq('worker_id', workerId);
          if (cursor) {
            q = q.or(`created_at.lt.${cursor.ts},and(created_at.eq.${cursor.ts},id.lt.${cursor.id})`);
          }

          const { data, error } = await q;
          if (mySeq !== requestSeq) return;
          if (error) {
            setFooter('error', isReset ? 'Gagal memuat riwayat ajuan setoran.' : 'Gagal memuat ajuan berikutnya.');
            return;
          }

          const allRows = Array.isArray(data) ? data : [];
          hasMore = allRows.length > PAGE_SIZE;
          const rows = hasMore ? allRows.slice(0, PAGE_SIZE) : allRows;

          if (isReset && rows.length === 0) {
            listWrap.replaceChildren(H.el('div', { className: 'dep-hint', text: 'Belum ada riwayat ajuan setoran.' }));
            footerEl.replaceChildren();
            stopObserver();
            return;
          }

          const expByReq = await fetchExpensesForRequests(client, rows.map((r) => r.id));
          if (mySeq !== requestSeq) return;

          const frag = document.createDocumentFragment();
          rows.forEach((r) => frag.appendChild(buildRequestCard(r, expByReq[r.id])));
          listWrap.appendChild(frag);

          const last = rows[rows.length - 1];
          if (last) cursor = { ts: last.created_at, id: last.id };
          setFooter(hasMore ? 'idle' : 'end');
          if (!hasMore) stopObserver();
        }
      } catch (_e) {
        if (mySeq !== requestSeq) return;
        setFooter('error', 'Koneksi terputus saat memuat riwayat.');
      } finally {
        if (mySeq === requestSeq) isLoading = false;
      }
    }

    function switchTab(nextTab) {
      if (activeTab === nextTab) return;
      activeTab = nextTab;
      syncTabs();
      startObserver(sheet.bodyEl);
      loadNextPage(true);
    }

    tabDepBtn.addEventListener('click', () => switchTab('deposits'));
    tabReqBtn.addEventListener('click', () => switchTab('requests'));

    const sheet = openSheet('Riwayat Setoran · ' + titleLabel, [
      H.el('div', { className: 'dep-tabs', role: 'tablist' }, [tabDepBtn, tabReqBtn]),
      listWrap,
      footerEl,
      sentinel
    ], {
      onClose: stopObserver
    });

    syncTabs();
    startObserver(sheet.bodyEl);
    loadNextPage(true);
  }


  // ---------------------------------------------------------------------------
  // 2. BARISTA: Form Ajukan Setoran (saldo terkunci dari server, belanja opsional)
  // ---------------------------------------------------------------------------
  async function openSubmitModal(opts) {
    const { client, workerId, workerName, onDone, onToast } = opts;
    const statusBox = H.el('div', { className: 'dep-hint', text: 'Mengambil saldo terbaru dari server...' });
    const sheet = openSheet('Ajukan Setoran · ' + workerName, [statusBox]);

    const fresh = await fetchWorkerFreshBalance(client, workerId);
    if (!fresh.ok || !fresh.info) {
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-err', text: 'Gagal mengambil saldo terbaru dari server. Periksa koneksi.' }),
        H.el('button', {
          type: 'button',
          className: 'dep-btn is-outline',
          text: 'Coba lagi',
          onClick: () => {
            sheet.close();
            openSubmitModal(opts);
          }
        })
      );
      return;
    }

    if (fresh.info.pending_request_id) {
      sheet.close();
      openWorkerPendingModal({ client, requestId: fresh.info.pending_request_id, onDone, onToast });
      return;
    }

    const accumAmt = Math.max(0, Math.round(Number(fresh.info.unremitted_amount || 0)));
    if (accumAmt <= 0) {
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-box' }, [
          H.el('div', { style: { fontWeight: '700' }, text: 'Saldo belum disetor saat ini Rp0.' }),
          H.el('div', { className: 'dep-hint', text: 'Belum ada uang tunai yang perlu diajukan ke CEO.' })
        ]),
        H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
      );
      return;
    }

    const rows = [];
    let draftKey = null;
    let draftSig = null;

    const lockedInput = H.el('input', {
      type: 'text',
      className: 'dep-input',
      readOnly: true,
      value: H.formatRupiah(accumAmt),
      'aria-label': 'Saldo belum disetor terkunci'
    });

    const itemsWrap = H.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    const summaryBox = H.el('div', { className: 'dep-box is-highlight' });
    const noteInput = H.el('textarea', {
      className: 'dep-textarea',
      maxLength: 300,
      placeholder: 'Opsional, mis: Uang dititipkan di laci bawah'
    });
    const errEl = H.el('div', { className: 'dep-err', role: 'alert' });
    const addBtn = H.el('button', { type: 'button', className: 'dep-btn is-dashed', text: '+ Tambah Belanja Laci (Opsional)' });
    const submitBtn = H.el('button', { type: 'button', className: 'dep-btn is-teal', text: 'Kirim Ajuan Setoran' });

    function getParsedExpenseTotal() {
      let sum = 0;
      rows.forEach((r) => {
        const p = H.parseRupiahInput(r.amount, 1, 100000000);
        if (p.valid) sum += p.value;
      });
      return sum;
    }

    function updateSummary() {
      const expTotal = getParsedExpenseTotal();
      const estNet = accumAmt - expTotal;
      summaryBox.className = estNet < 0 ? 'dep-box is-danger' : 'dep-box is-highlight';
      summaryBox.replaceChildren(
        H.el('div', { className: 'dep-kv' }, [
          H.el('span', { className: 'dep-kv-label', text: 'Saldo belum disetor (terkunci)' }),
          H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(accumAmt) })
        ]),
        H.el('div', { className: 'dep-kv' }, [
          H.el('span', { className: 'dep-kv-label', text: 'Total belanja laci' }),
          H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(expTotal) })
        ]),
        H.el('div', { className: 'dep-kv is-total' }, [
          H.el('span', { className: 'dep-kv-label', style: { fontWeight: '700' }, text: 'Uang fisik yang disetor' }),
          H.el('span', {
            className: 'dep-kv-val',
            style: { color: estNet < 0 ? '#9F1239' : '#047857' },
            text: estNet < 0 ? 'Melebihi saldo!' : H.formatRupiah(estNet)
          })
        ])
      );
    }

    function renderRows() {
      itemsWrap.replaceChildren();
      if (rows.length === 0) {
        itemsWrap.appendChild(
          H.el('div', {
            className: 'dep-hint',
            text: 'Tidak ada potongan belanja laci. Seluruh saldo akan disetor tunai.'
          })
        );
      }
      rows.forEach((row, idx) => {
        const noteInp = H.el('input', {
          type: 'text',
          className: 'dep-input dep-item-note',
          placeholder: 'Contoh: 1 kg gula / Es batu',
          maxLength: 300,
          value: row.note,
          'aria-label': 'Nama belanja ' + (idx + 1)
        });
        const amtInp = H.el('input', {
          type: 'text',
          inputMode: 'numeric',
          className: 'dep-input dep-item-amt',
          placeholder: 'Rp (contoh 15000)',
          value: row.amount,
          'aria-label': 'Nominal belanja ' + (idx + 1)
        });
        const delBtn = H.el('button', {
          type: 'button',
          className: 'dep-item-del',
          text: '×',
          'aria-label': 'Hapus item ' + (idx + 1)
        });

        noteInp.addEventListener('input', () => { row.note = noteInp.value; });
        amtInp.addEventListener('input', () => {
          row.amount = amtInp.value;
          updateSummary();
        });
        delBtn.addEventListener('click', () => {
          rows.splice(idx, 1);
          renderRows();
        });

        itemsWrap.appendChild(H.el('div', { className: 'dep-item-row' }, [noteInp, amtInp, delBtn]));
      });
      updateSummary();
    }

    addBtn.addEventListener('click', () => {
      if (rows.length >= 30) {
        errEl.textContent = 'Maksimal 30 item belanja per ajuan.';
        return;
      }
      rows.push({ note: '', amount: '' });
      renderRows();
    });

    submitBtn.addEventListener('click', async () => {
      errEl.textContent = '';
      const payloadItems = [];
      let totalExp = 0;

      for (let i = 0; i < rows.length; i += 1) {
        const rNote = String(rows[i].note || '').trim();
        const rAmtRaw = String(rows[i].amount || '').trim();
        if (rNote === '' && rAmtRaw === '') continue;

        if (rNote.length < 2) {
          errEl.textContent = 'Item belanja #' + (i + 1) + ': isi keterangan minimal 2 huruf.';
          return;
        }
        const parsed = H.parseRupiahInput(rAmtRaw, 1, 100000000);
        if (!parsed.valid) {
          errEl.textContent = 'Item "' + rNote + '": ' + parsed.error;
          return;
        }
        payloadItems.push({ item_note: rNote, amount: parsed.value });
        totalExp += parsed.value;
      }

      if (totalExp > accumAmt) {
        errEl.textContent = 'Total belanja laci (' + H.formatRupiah(totalExp) + ') melebihi saldo belum disetor (' + H.formatRupiah(accumAmt) + ').';
        return;
      }

      const wNote = noteInput.value.trim();
      const sig = JSON.stringify({ items: payloadItems, note: wNote });
      if (!draftKey || draftSig !== sig) {
        draftKey = H.generateUuid();
        draftSig = sig;
      }

      submitBtn.disabled = true;
      addBtn.disabled = true;
      sheet.setLocked(true);
      submitBtn.textContent = 'Mengirim...';

      try {
        const { data, error } = await client.rpc('submit_deposit_request', {
          p_idempotency_key: draftKey,
          p_items: payloadItems,
          p_worker_note: wNote || null
        });
        if (error) {
          errEl.textContent = friendlyErr(error, 'Gagal mengirim ajuan setoran.');
          return;
        }
        draftKey = null;
        draftSig = null;
        sheet.setLocked(false);
        sheet.close();
        if (typeof onToast === 'function') {
          onToast(data && data.duplicate ? 'Ajuan sebelumnya sudah tercatat.' : 'Ajuan setoran terkirim ke CEO.');
        }
        if (typeof onDone === 'function') onDone();
      } catch (_e) {
        errEl.textContent = 'Koneksi terputus. Tekan Kirim lagi — tidak akan tercatat ganda.';
      } finally {
        sheet.setLocked(false);
        submitBtn.disabled = false;
        addBtn.disabled = false;
        submitBtn.textContent = 'Kirim Ajuan Setoran';
      }
    });

    sheet.bodyEl.replaceChildren(
      H.el('div', {
        className: 'dep-hint',
        text: 'Nominal setoran terkunci sesuai saldo tunai saat ini. Tambahkan belanja laci jika ada yang dibayar pakai uang laci. Pengesahan akhir tetap di CEO.'
      }),
      H.el('div', {}, [
        H.el('label', { className: 'dep-label', text: 'Saldo Belum Disetor (Terkunci)' }),
        lockedInput
      ]),
      H.el('div', {}, [
        H.el('label', { className: 'dep-label', text: 'Potongan Belanja Laci (Opsional)' }),
        itemsWrap
      ]),
      addBtn,
      summaryBox,
      H.el('div', {}, [
        H.el('label', { className: 'dep-label', text: 'Catatan untuk CEO (Opsional)' }),
        noteInput
      ]),
      errEl,
      submitBtn
    );

    renderRows();
  }

  // ---------------------------------------------------------------------------
  // 3. BARISTA: Detail Ajuan Pending + Batalkan Ajuan
  // ---------------------------------------------------------------------------
  async function openWorkerPendingModal(opts) {
    const { client, requestId, onDone, onToast } = opts;
    const sheet = openSheet('Ajuan Setoran Menunggu CEO', [
      H.el('div', { className: 'dep-hint', text: 'Memuat detail ajuan...' })
    ]);

    try {
      const { data: req, error } = await client
        .from('deposit_requests')
        .select('id, expected_cash_amount, requested_expense_total, expected_net_cash, worker_note, status, created_at')
        .eq('id', requestId)
        .maybeSingle();

      if (error || !req) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-err', text: 'Gagal memuat detail ajuan setoran.' }),
          H.el('button', {
            type: 'button',
            className: 'dep-btn is-outline',
            text: 'Coba lagi',
            onClick: () => {
              sheet.close();
              openWorkerPendingModal(opts);
            }
          })
        );
        return;
      }

      const expMap = await fetchExpensesForRequests(client, [req.id]);
      const items = expMap[req.id] || [];
      const st = statusMeta(req.status);
      const reasonInput = H.el('input', {
        type: 'text',
        className: 'dep-input',
        maxLength: 300,
        placeholder: 'Alasan batal (opsional, mis: Salah catat belanja)'
      });
      const errEl = H.el('div', { className: 'dep-err', role: 'alert' });
      const cancelBtn = H.el('button', {
        type: 'button',
        className: 'dep-btn is-danger',
        text: 'Batalkan Ajuan'
      });

      const body = [
        H.el('div', { className: 'dep-box is-warn' }, [
          H.el('div', { className: 'dep-card-head' }, [
            H.el('span', { className: 'dep-badge ' + st.cls, text: st.label }),
            H.el('span', { style: { fontSize: '12px' }, text: H.formatDateTimeWib(req.created_at) })
          ]),
          H.el('div', {
            style: { fontSize: '12.5px' },
            text: 'Serahkan uang fisik ke CEO untuk diverifikasi. Saldo akan berkurang setelah disetujui.'
          })
        ]),
        H.el('div', { className: 'dep-box' }, [
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Saldo saat ajuan' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(req.expected_cash_amount) })
          ]),
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Total belanja laci' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(req.requested_expense_total) })
          ]),
          H.el('div', { className: 'dep-kv is-total' }, [
            H.el('span', { className: 'dep-kv-label', style: { fontWeight: '700' }, text: 'Uang fisik disetor' }),
            H.el('span', { className: 'dep-kv-val', style: { color: '#047857' }, text: H.formatRupiah(req.expected_net_cash) })
          ]),
          items.length > 0 ? makeExpenseListNode(items) : null,
          req.worker_note ? H.el('div', { className: 'dep-hint', text: 'Catatan: ' + req.worker_note }) : null
        ])
      ];

      if (req.status === 'pending') {
        cancelBtn.addEventListener('click', async () => {
          errEl.textContent = '';
          const okConfirm = global.confirm('Batalkan ajuan setoran ini agar bisa mengajukan ulang?');
          if (!okConfirm) return;
          cancelBtn.disabled = true;
          sheet.setLocked(true);
          cancelBtn.textContent = 'Membatalkan...';
          try {
            const { error: cErr } = await client.rpc('cancel_deposit_request', {
              p_request_id: req.id,
              p_reason: reasonInput.value.trim() || null
            });
            if (cErr) {
              errEl.textContent = friendlyErr(cErr, 'Gagal membatalkan ajuan.');
              return;
            }
            sheet.setLocked(false);
            sheet.close();
            if (typeof onToast === 'function') onToast('Ajuan setoran dibatalkan.');
            if (typeof onDone === 'function') onDone();
          } catch (_e) {
            errEl.textContent = 'Koneksi terputus saat membatalkan ajuan.';
          } finally {
            sheet.setLocked(false);
            cancelBtn.disabled = false;
            cancelBtn.textContent = 'Batalkan Ajuan';
          }
        });
        body.push(
          H.el('div', {}, [H.el('label', { className: 'dep-label', text: 'Alasan batal (jika ingin ubah)' }), reasonInput]),
          errEl,
          cancelBtn
        );
      } else {
        body.push(H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() }));
      }

      sheet.bodyEl.replaceChildren(...body);
    } catch (_e) {
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-err', text: 'Koneksi gagal saat memuat ajuan.' }),
        H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 4. CEO: Daftar Ajuan Pending & Pilih Pekerja untuk Setor Manual
  // ---------------------------------------------------------------------------
  async function openPendingListModal(opts) {
    const { client, getProfileName, fmtMoney, onDone } = opts;
    const sheet = openSheet('Ajuan Setoran Menunggu Verifikasi', [
      H.el('div', { className: 'dep-hint', text: 'Memuat daftar ajuan pending...' })
    ]);

    try {
      const { data, error } = await client
        .from('deposit_requests')
        .select('id, worker_id, expected_cash_amount, requested_expense_total, expected_net_cash, worker_note, created_at')
        .eq('status', 'pending')
        .order('created_at', { ascending: true });

      if (error) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-err', text: 'Gagal memuat daftar ajuan.' }),
          H.el('button', {
            type: 'button',
            className: 'dep-btn is-outline',
            text: 'Coba lagi',
            onClick: () => {
              sheet.close();
              openPendingListModal(opts);
            }
          })
        );
        return;
      }

      const rows = Array.isArray(data) ? data : [];
      if (rows.length === 0) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-hint', text: 'Tidak ada ajuan setoran yang menunggu verifikasi.' }),
          H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
        );
        return;
      }

      const expMap = await fetchExpensesForRequests(client, rows.map((r) => r.id));
      sheet.bodyEl.replaceChildren();
      rows.forEach((r) => {
        const wName = typeof getProfileName === 'function' ? getProfileName(r.worker_id) : 'Barista';
        const items = expMap[r.id] || [];
        sheet.bodyEl.appendChild(
          H.el('div', { className: 'dep-card' }, [
            H.el('div', { className: 'dep-card-head' }, [
              H.el('strong', { style: { fontSize: '14.5px' }, text: wName }),
              H.el('span', { className: 'dep-badge is-pending', text: 'Menunggu' })
            ]),
            H.el('div', { className: 'dep-hint', text: H.formatDateTimeWib(r.created_at) }),
            H.el('div', { className: 'dep-kv' }, [
              H.el('span', { className: 'dep-kv-label', text: 'Saldo ajuan' }),
              H.el('span', { className: 'dep-kv-val', text: safeMoney(fmtMoney, r.expected_cash_amount) })
            ]),
            H.el('div', { className: 'dep-kv' }, [
              H.el('span', { className: 'dep-kv-label', text: 'Belanja laci' }),
              H.el('span', { className: 'dep-kv-val', text: safeMoney(fmtMoney, r.requested_expense_total) })
            ]),
            H.el('div', { className: 'dep-kv is-total' }, [
              H.el('span', { className: 'dep-kv-label', style: { fontWeight: '700' }, text: 'Uang fisik diajukan' }),
              H.el('span', { className: 'dep-kv-val', style: { color: '#047857' }, text: safeMoney(fmtMoney, r.expected_net_cash) })
            ]),
            items.length > 0 ? makeExpenseListNode(items, fmtMoney) : null,
            r.worker_note ? H.el('div', { className: 'dep-hint', text: 'Catatan: ' + r.worker_note }) : null,
            H.el('button', {
              type: 'button',
              className: 'dep-btn is-primary',
              text: 'Verifikasi Ajuan',
              onClick: () => {
                sheet.close();
                openReviewModal({ client, requestId: r.id, workerName: wName, fmtMoney, onDone, onToast: opts.onToast });
              }
            })
          ])
        );
      });
    } catch (_e) {
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-err', text: 'Koneksi gagal saat memuat daftar ajuan.' }),
        H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
      );
    }
  }

  function openPickWorkerModal(opts) {
    const { client, summaryList, fmtMoney, getProfileName, onDone, onToast } = opts;
    const rows = Array.isArray(summaryList) ? summaryList : [];
    const sheet = openSheet('Pilih Barista · Setoran', []);
    if (rows.length === 0) {
      sheet.bodyEl.appendChild(H.el('div', { className: 'dep-hint', text: 'Tidak ada data pekerja aktif.' }));
      return;
    }
    rows.forEach((w) => {
      const hasPending = Boolean(w.pending_request_id);
      const btnText = hasPending ? 'Verifikasi Ajuan' : 'Catat Setoran';
      sheet.bodyEl.appendChild(
        H.el('div', { className: 'dep-card' }, [
          H.el('div', { className: 'dep-card-head' }, [
            H.el('strong', { style: { fontSize: '14.5px' }, text: w.full_name }),
            hasPending ? H.el('span', { className: 'dep-badge is-pending', text: 'Ada Ajuan' }) : null
          ]),
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Belum disetor' }),
            H.el('span', { className: 'dep-kv-val', text: safeMoney(fmtMoney, w.unremitted_amount) })
          ]),
          H.el('button', {
            type: 'button',
            className: 'dep-btn ' + (hasPending ? 'is-primary' : 'is-outline'),
            text: btnText,
            onClick: () => {
              sheet.close();
              if (hasPending) {
                openReviewModal({
                  client,
                  requestId: w.pending_request_id,
                  workerName: w.full_name || (getProfileName ? getProfileName(w.worker_id) : 'Barista'),
                  fmtMoney,
                  onDone,
                  onToast
                });
              } else {
                openManualDepositModal({ client, workerInfo: w, fmtMoney, onDone, onToast });
              }
            }
          })
        ])
      );
    });
  }

  // ---------------------------------------------------------------------------
  // 5. CEO: Verifikasi Ajuan Setoran (Setujui parsial/penuh atau Tolak)
  // ---------------------------------------------------------------------------
  async function openReviewModal(opts) {
    const { client, requestId, workerName, onDone, onToast } = opts;
    const sheet = openSheet('Verifikasi Setoran · ' + workerName, [
      H.el('div', { className: 'dep-hint', text: 'Memuat rincian ajuan dan saldo terbaru...' })
    ]);

    try {
      const [reqRes, expRes] = await Promise.all([
        client
          .from('deposit_requests')
          .select('id, worker_id, expected_cash_amount, requested_expense_total, expected_net_cash, worker_note, status, created_at')
          .eq('id', requestId)
          .maybeSingle(),
        client
          .from('drawer_expense_requests')
          .select('id, amount, item_note, status, created_at')
          .eq('deposit_request_id', requestId)
          .order('created_at', { ascending: true })
      ]);

      if (reqRes.error || !reqRes.data || expRes.error) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-err', text: expRes.error ? 'Gagal memuat rincian belanja laci.' : 'Gagal memuat ajuan setoran.' }),
          H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Coba lagi', onClick: () => { sheet.close(); openReviewModal(opts); } })
        );
        return;
      }

      const req = reqRes.data;
      if (req.status !== 'pending') {
        const st = statusMeta(req.status);
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-box is-warn' }, [
            H.el('div', { style: { fontWeight: '700' }, text: 'Ajuan ini sudah berstatus: ' + st.label }),
            H.el('div', { className: 'dep-hint', text: 'Muat ulang halaman untuk melihat saldo terbaru.' })
          ]),
          H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => { sheet.close(); if (typeof onDone === 'function') onDone(); } })
        );
        return;
      }

      const fresh = await fetchWorkerFreshBalance(client, req.worker_id);
      if (!fresh.ok || !fresh.info) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-err', text: 'Gagal memeriksa saldo terbaru pekerja.' }),
          H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Coba lagi', onClick: () => { sheet.close(); openReviewModal(opts); } })
        );
        return;
      }

      const currentBalance = Math.round(Number(fresh.info.unremitted_amount || 0));
      const expenses = Array.isArray(expRes.data) ? expRes.data.filter((e) => e.status === 'pending') : [];
      const approvedExpIds = expenses.map((e) => e.id).sort();
      const expTotal = expenses.reduce((acc, e) => {
        const amt = Number(e.amount);
        return acc + (Number.isFinite(amt) && amt > 0 ? Math.round(amt) : 0);
      }, 0);
      let reviewKey = null;
      let reviewSig = null;

      const initRecommended = Math.max(0, Math.min(currentBalance, currentBalance - expTotal));
      const cashInput = H.el('input', {
        type: 'text',
        inputMode: 'numeric',
        className: 'dep-input',
        value: String(initRecommended),
        placeholder: '0 jika seluruhnya belanja laci',
        'aria-label': 'Nominal uang fisik diterima'
      });

      const noteInput = H.el('textarea', {
        className: 'dep-textarea',
        maxLength: 300,
        placeholder: 'Catatan verifikasi (WAJIB diisi min. 3 huruf jika menolak ajuan)'
      });

      const liveBox = H.el('div', { className: 'dep-box is-highlight' });
      const errEl = H.el('div', { className: 'dep-err', role: 'alert' });
      const approveBtn = H.el('button', { type: 'button', className: 'dep-btn is-primary', text: 'Setujui & Simpan Setoran' });
      const rejectBtn = H.el('button', { type: 'button', className: 'dep-btn is-danger', text: 'Tolak Ajuan' });

      function updateLive() {
        const recommended = Math.max(0, currentBalance - expTotal);
        const parsedCash = H.parseRupiahInput(cashInput.value, 0, 1000000000);
        const cashVal = parsedCash.valid ? parsedCash.value : 0;
        const sisa = currentBalance - (cashVal + expTotal);
        const selisihAjuan = cashVal - Math.max(0, Number(req.expected_cash_amount || 0) - expTotal);

        liveBox.className = sisa < 0 ? 'dep-box is-danger' : (selisihAjuan !== 0 ? 'dep-box is-warn' : 'dep-box is-highlight');
        const liveRows = [];
        if (expTotal > 0) {
          liveRows.push(
            H.el('div', { className: 'dep-kv' }, [
              H.el('span', { className: 'dep-kv-label', text: 'Potongan belanja barista' }),
              H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(expTotal) })
            ])
          );
        }
        liveRows.push(
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Rekomendasi uang fisik' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(recommended) })
          ]),
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Selisih dari ajuan barista' }),
            H.el('span', {
              className: 'dep-kv-val',
              text: selisihAjuan === 0 ? 'Pas (Rp0)' : (selisihAjuan < 0 ? 'Kurang ' : 'Lebih ') + H.formatRupiah(Math.abs(selisihAjuan))
            })
          ]),
          H.el('div', { className: 'dep-kv is-total' }, [
            H.el('span', { className: 'dep-kv-label', style: { fontWeight: '700' }, text: 'Sisa belum disetor nanti' }),
            H.el('span', {
              className: 'dep-kv-val',
              style: { color: sisa < 0 ? '#9F1239' : (sisa > 0 ? '#92400E' : '#047857') },
              text: sisa < 0 ? 'Melebihi saldo!' : H.formatRupiah(sisa)
            })
          ])
        );
        liveBox.replaceChildren(...liveRows);
      }

      const expContainer = H.el('div', { className: 'dep-box', style: { padding: '6px 10px', gap: '4px' } });
      if (expenses.length === 0) {
        expContainer.appendChild(H.el('div', { className: 'dep-hint', style: { padding: '4px 0' }, text: 'Tidak ada potongan belanja laci (setoran tunai penuh).' }));
      } else {
        expenses.forEach((item) => {
          expContainer.appendChild(
            H.el('div', { className: 'dep-kv' }, [
              H.el('span', { className: 'dep-kv-label', text: item.item_note || 'Belanja', style: { wordBreak: 'break-word', color: '#0F172A' } }),
              H.el('strong', { text: H.formatRupiah(item.amount), style: { whiteSpace: 'nowrap', fontSize: '13px' } })
            ])
          );
        });
        expContainer.appendChild(
          H.el('div', { className: 'dep-kv is-total' }, [
            H.el('span', { className: 'dep-kv-label', style: { fontWeight: '700' }, text: 'Total belanja laci' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(expTotal) })
          ])
        );
        expContainer.appendChild(
          H.el('div', { className: 'dep-hint', text: 'Dikelola barista. Jika ada catatan belanja yang salah, tekan Tolak Ajuan agar barista perbaiki & ajukan ulang.' })
        );
      }

      cashInput.addEventListener('input', updateLive);

      approveBtn.addEventListener('click', async () => {
        errEl.textContent = '';
        const parsedCash = H.parseRupiahInput(cashInput.value, 0, 1000000000);
        if (!parsedCash.valid) {
          errEl.textContent = 'Uang fisik diterima: ' + (parsedCash.empty ? 'Wajib diisi (isi 0 jika seluruhnya belanja laci).' : parsedCash.error);
          return;
        }
        const cashAmt = parsedCash.value;

        if (cashAmt === 0 && approvedExpIds.length === 0) {
          errEl.textContent = 'Nominal uang fisik diterima harus lebih dari Rp0.';
          return;
        }
        if (cashAmt + expTotal > currentBalance) {
          errEl.textContent = 'Total uang fisik + belanja (' + H.formatRupiah(cashAmt + expTotal) + ') melebihi saldo sekarang (' + H.formatRupiah(currentBalance) + '). Tekan Tolak Ajuan jika saldo berubah.';
          return;
        }

        const rNote = noteInput.value.trim();
        const sig = JSON.stringify({ requestId, cashAmt, approvedIds: approvedExpIds, note: rNote });
        if (!reviewKey || reviewSig !== sig) {
          reviewKey = H.generateUuid();
          reviewSig = sig;
        }

        approveBtn.disabled = true;
        rejectBtn.disabled = true;
        sheet.setLocked(true);
        approveBtn.textContent = 'Menyimpan...';

        try {
          const { data, error } = await client.rpc('approve_deposit_request', {
            p_request_id: requestId,
            p_idempotency_key: reviewKey,
            p_cash_amount: cashAmt,
            p_approved_expense_ids: approvedExpIds,
            p_note: rNote || null
          });
          if (error) {
            errEl.textContent = friendlyErr(error, 'Gagal menyetujui ajuan setoran.');
            return;
          }
          reviewKey = null;
          reviewSig = null;
          sheet.setLocked(false);
          sheet.close();
          if (typeof onToast === 'function') {
            onToast(data && data.duplicate ? 'Setoran sudah disahkan sebelumnya.' : 'Setoran disetujui & saldo diperbarui.');
          }
          if (typeof onDone === 'function') onDone();
        } catch (_e) {
          errEl.textContent = 'Koneksi terputus. Tekan Setujui lagi — tidak akan tercatat ganda.';
        } finally {
          sheet.setLocked(false);
          approveBtn.disabled = false;
          rejectBtn.disabled = false;
          approveBtn.textContent = 'Setujui & Simpan Setoran';
        }
      });

      rejectBtn.addEventListener('click', async () => {
        errEl.textContent = '';
        const reason = noteInput.value.trim();
        if (reason.length < 3) {
          errEl.textContent = 'Isi alasan penolakan minimal 3 karakter di kolom Catatan Verifikasi.';
          noteInput.focus();
          return;
        }
        const okConfirm = global.confirm('Tolak ajuan setoran dari ' + workerName + '? Barista perlu mengajukan ulang.');
        if (!okConfirm) return;

        approveBtn.disabled = true;
        rejectBtn.disabled = true;
        sheet.setLocked(true);
        rejectBtn.textContent = 'Menolak...';

        try {
          const { error } = await client.rpc('reject_deposit_request', {
            p_request_id: requestId,
            p_reason: reason
          });
          if (error) {
            errEl.textContent = friendlyErr(error, 'Gagal menolak ajuan.');
            return;
          }
          sheet.setLocked(false);
          sheet.close();
          if (typeof onToast === 'function') onToast('Ajuan setoran ditolak.');
          if (typeof onDone === 'function') onDone();
        } catch (_e) {
          errEl.textContent = 'Koneksi terputus saat menolak ajuan.';
        } finally {
          sheet.setLocked(false);
          approveBtn.disabled = false;
          rejectBtn.disabled = false;
          rejectBtn.textContent = 'Tolak Ajuan';
        }
      });

      const changedBalance = currentBalance !== Number(req.expected_cash_amount || 0);
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-box ' + (changedBalance ? 'is-warn' : '') }, [
          H.el('div', { className: 'dep-card-head' }, [
            H.el('span', { className: 'dep-badge is-pending', text: 'Menunggu Verifikasi' }),
            H.el('span', { style: { fontSize: '12px' }, text: H.formatDateTimeWib(req.created_at) })
          ]),
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Saldo saat diajukan' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(req.expected_cash_amount) })
          ]),
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Saldo sistem sekarang' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(currentBalance) })
          ]),
          changedBalance
            ? H.el('div', { className: 'dep-hint', style: { color: '#78350F', fontWeight: '600' }, text: 'Saldo berubah sejak ajuan dikirim (mungkin ada transaksi tunai baru). Pastikan uang fisik sesuai perhitungan.' })
            : null,
          req.worker_note ? H.el('div', { className: 'dep-hint', text: 'Catatan barista: ' + req.worker_note }) : null
        ]),
        H.el('div', {}, [
          H.el('label', { className: 'dep-label', text: 'Rincian Belanja Laci (diisi barista)' }),
          expContainer
        ]),
        H.el('div', {}, [
          H.el('label', { className: 'dep-label', text: 'Uang Fisik Diterima (Rp)' }),
          cashInput
        ]),
        liveBox,
        H.el('div', {}, [
          H.el('label', { className: 'dep-label', text: 'Catatan Verifikasi / Alasan Tolak' }),
          noteInput
        ]),
        errEl,
        approveBtn,
        rejectBtn
      );

      updateLive();
    } catch (_e) {
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-err', text: 'Koneksi gagal saat membuka verifikasi.' }),
        H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 6. CEO: Catat Setoran Manual (tanpa ajuan / belanja laci lama standalone)
  // ---------------------------------------------------------------------------
  async function openManualDepositModal(opts) {
    const { client, workerInfo, onDone, onToast } = opts;
    if (!workerInfo || !workerInfo.worker_id) return;

    const sheet = openSheet('Catat Setoran · ' + workerInfo.full_name, [
      H.el('div', { className: 'dep-hint', text: 'Memuat saldo terbaru & belanja laci lama...' })
    ]);

    try {
      const [fresh, legExpRes] = await Promise.all([
        fetchWorkerFreshBalance(client, workerInfo.worker_id),
        client
          .from('drawer_expense_requests')
          .select('id, amount, item_note, created_at')
          .eq('worker_id', workerInfo.worker_id)
          .eq('status', 'pending')
          .is('deposit_request_id', null)
          .order('created_at', { ascending: false })
      ]);

      if (!fresh.ok || !fresh.info) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'dep-err', text: 'Gagal memuat saldo terbaru.' }),
          H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Coba lagi', onClick: () => { sheet.close(); openManualDepositModal(opts); } })
        );
        return;
      }

      if (fresh.info.pending_request_id) {
        sheet.close();
        openReviewModal({
          client,
          requestId: fresh.info.pending_request_id,
          workerName: workerInfo.full_name,
          onDone,
          onToast
        });
        return;
      }

      const baseUnremitted = Math.max(0, Math.round(Number(fresh.info.unremitted_amount || 0)));
      const legacyExpenses = Array.isArray(legExpRes.data) ? legExpRes.data : [];
      const selectedIds = new Set();
      let idemKey = null;
      let idemSig = null;

      const amountInput = H.el('input', {
        type: 'text',
        inputMode: 'numeric',
        className: 'dep-input',
        value: String(baseUnremitted),
        placeholder: 'Contoh: 50000'
      });
      const noteInput = H.el('input', {
        type: 'text',
        className: 'dep-input',
        maxLength: 300,
        placeholder: 'Catatan (opsional, mis: Setoran langsung)'
      });
      const liveBox = H.el('div', { className: 'dep-box is-highlight' });
      const errEl = H.el('div', { className: 'dep-err', role: 'alert' });
      const saveBtn = H.el('button', { type: 'button', className: 'dep-btn is-primary', text: 'Simpan Setoran' });

      function selExpTotal() {
        return legacyExpenses
          .filter((e) => selectedIds.has(e.id))
          .reduce((a, e) => a + Math.round(Number(e.amount || 0)), 0);
      }

      function refreshLive(syncInput) {
        const expSum = selExpTotal();
        const recCash = Math.max(0, baseUnremitted - expSum);
        if (syncInput) amountInput.value = String(recCash);
        const p = H.parseRupiahInput(amountInput.value, 0, 1000000000);
        const cashVal = p.valid ? p.value : 0;
        const sisa = baseUnremitted - (cashVal + expSum);
        liveBox.className = sisa < 0 ? 'dep-box is-danger' : 'dep-box is-highlight';
        liveBox.replaceChildren(
          H.el('div', { className: 'dep-kv' }, [
            H.el('span', { className: 'dep-kv-label', text: 'Saldo belum disetor' }),
            H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(baseUnremitted) })
          ]),
          expSum > 0
            ? H.el('div', { className: 'dep-kv' }, [
                H.el('span', { className: 'dep-kv-label', text: 'Belanja lama dipilih' }),
                H.el('span', { className: 'dep-kv-val', text: H.formatRupiah(expSum) })
              ])
            : null,
          H.el('div', { className: 'dep-kv is-total' }, [
            H.el('span', { className: 'dep-kv-label', style: { fontWeight: '700' }, text: 'Sisa belum disetor nanti' }),
            H.el('span', {
              className: 'dep-kv-val',
              style: { color: sisa < 0 ? '#9F1239' : '#047857' },
              text: sisa < 0 ? 'Melebihi saldo!' : H.formatRupiah(sisa)
            })
          ])
        );
      }

      const nodes = [
        H.el('div', { className: 'dep-hint', text: 'Gunakan ini jika barista menyetor langsung tanpa lewat tombol Ajukan Setoran.' })
      ];

      if (legacyExpenses.length > 0) {
        const expBox = H.el('div', { className: 'dep-box', style: { padding: '4px 10px', gap: '0' } });
        legacyExpenses.forEach((item) => {
          const cb = H.el('input', { type: 'checkbox' });
          cb.addEventListener('change', () => {
            if (cb.checked) selectedIds.add(item.id);
            else selectedIds.delete(item.id);
            refreshLive(true);
          });
          expBox.appendChild(
            H.el('label', { className: 'dep-check-row' }, [
              H.el('span', { className: 'dep-check-left' }, [
                cb,
                H.el('span', { text: item.item_note || 'Belanja laci' })
              ]),
              H.el('strong', { text: H.formatRupiah(item.amount), style: { whiteSpace: 'nowrap' } })
            ])
          );
        });
        nodes.push(H.el('div', {}, [H.el('label', { className: 'dep-label', text: 'Belanja Laci Lama (pending tanpa ajuan)' }), expBox]));
      }

      amountInput.addEventListener('input', () => refreshLive(false));

      saveBtn.addEventListener('click', async () => {
        errEl.textContent = '';
        const parsed = H.parseRupiahInput(amountInput.value, 0, 1000000000);
        if (!parsed.valid) {
          errEl.textContent = 'Nominal setoran: ' + (parsed.empty ? 'Wajib diisi.' : parsed.error);
          return;
        }
        const cashAmt = parsed.value;
        const expIds = Array.from(selectedIds).sort();
        const expSum = selExpTotal();
        if (cashAmt === 0 && expIds.length === 0) {
          errEl.textContent = 'Isi nominal setoran lebih dari Rp0 atau centang belanja lama.';
          return;
        }
        if (cashAmt + expSum > baseUnremitted) {
          errEl.textContent = 'Melebihi saldo belum disetor (' + H.formatRupiah(baseUnremitted) + ').';
          return;
        }

        const noteVal = noteInput.value.trim();
        const sig = JSON.stringify({ workerId: workerInfo.worker_id, cashAmt, expIds, noteVal });
        if (!idemKey || idemSig !== sig) {
          idemKey = H.generateUuid();
          idemSig = sig;
        }

        saveBtn.disabled = true;
        sheet.setLocked(true);
        saveBtn.textContent = 'Menyimpan...';
        try {
          const { data, error } = await client.rpc('settle_worker_drawer', {
            p_worker_id: workerInfo.worker_id,
            p_cash_amount: cashAmt,
            p_expense_ids: expIds,
            p_note: noteVal || null,
            p_idempotency_key: idemKey
          });
          if (error) {
            errEl.textContent = friendlyErr(error, 'Gagal menyimpan setoran.');
            return;
          }
          idemKey = null;
          idemSig = null;
          sheet.setLocked(false);
          sheet.close();
          if (typeof onToast === 'function') {
            onToast(data && data.duplicate ? 'Setoran sudah tercatat sebelumnya.' : 'Setoran tersimpan.');
          }
          if (typeof onDone === 'function') onDone();
        } catch (_e) {
          errEl.textContent = 'Koneksi terputus. Tekan Simpan lagi — tidak akan tercatat ganda.';
        } finally {
          sheet.setLocked(false);
          saveBtn.disabled = false;
          saveBtn.textContent = 'Simpan Setoran';
        }
      });

      nodes.push(
        H.el('div', {}, [H.el('label', { className: 'dep-label', text: 'Nominal Setoran Fisik (Rp)' }), amountInput]),
        liveBox,
        H.el('div', {}, [H.el('label', { className: 'dep-label', text: 'Catatan (Opsional)' }), noteInput]),
        errEl,
        saveBtn
      );

      sheet.bodyEl.replaceChildren(...nodes);
      refreshLive(false);
    } catch (_e) {
      sheet.bodyEl.replaceChildren(
        H.el('div', { className: 'dep-err', text: 'Koneksi gagal saat memuat form setoran.' }),
        H.el('button', { type: 'button', className: 'dep-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Komponen Strip "Belum Disetor" untuk Kartu Ringkasan (Worker & Admin)
  // ---------------------------------------------------------------------------
  function buildSummaryBar(opts) {
    const {
      client,
      isAdmin,
      isMe,
      isAll,
      summary,
      workerInfo,
      workerId,
      labelName,
      fmtMoney,
      getProfileName,
      onAfterSave,
      onToast
    } = opts;

    const amt = isAll
      ? Number((summary && summary.total) || 0)
      : Number((workerInfo && workerInfo.unremitted_amount) || 0);
    const approvedExp = !isAll && workerInfo ? Number(workerInfo.total_approved_expenses || 0) : 0;
    const pendingCount = isAll && summary ? Number(summary.pendingCount || 0) : 0;
    const pendingReqId = !isAll && workerInfo ? workerInfo.pending_request_id : null;
    const pendingNet = !isAll && workerInfo ? workerInfo.pending_request_net : null;

    const btns = [
      H.el('button', {
        type: 'button',
        className: 'dep-pill-btn is-ghost',
        text: 'Riwayat',
        onClick: () => openHistoryModal({
          client,
          workerId: isAll ? 'all' : workerId,
          titleLabel: isAll ? 'Semua Toko' : labelName,
          fmtMoney,
          isAdmin,
          getProfileName,
          onDone: onAfterSave
        })
      })
    ];

    if (isAdmin && isAll) {
      if (pendingCount > 0) {
        btns.push(
          H.el('button', {
            type: 'button',
            className: 'dep-pill-btn is-amber',
            text: 'Tinjau (' + pendingCount + ')',
            onClick: () => openPendingListModal({
              client,
              getProfileName,
              fmtMoney,
              onDone: onAfterSave,
              onToast
            })
          })
        );
      }
    } else if (isAdmin && !isAll && workerInfo) {
      if (pendingReqId) {
        btns.push(
          H.el('button', {
            type: 'button',
            className: 'dep-pill-btn is-amber',
            text: 'Verifikasi',
            onClick: () => openReviewModal({
              client,
              requestId: pendingReqId,
              workerName: labelName,
              fmtMoney,
              onDone: onAfterSave,
              onToast
            })
          })
        );
      }
    } else if (!isAdmin && isMe) {
      if (pendingReqId) {
        btns.push(
          H.el('button', {
            type: 'button',
            className: 'dep-pill-btn is-amber',
            text: 'Lihat Ajuan',
            onClick: () => openWorkerPendingModal({
              client,
              requestId: pendingReqId,
              onDone: onAfterSave,
              onToast
            })
          })
        );
      } else {
        btns.push(
          H.el('button', {
            type: 'button',
            className: 'dep-pill-btn is-solid',
            text: 'Ajukan Setoran',
            disabled: amt <= 0,
            onClick: () => openSubmitModal({
              client,
              workerId,
              workerName: labelName,
              onDone: onAfterSave,
              onToast
            })
          })
        );
      }
    }

    const barSubText = approvedExp > 0
      ? 'Sudah dikurangi belanja sah: ' + safeMoney(fmtMoney, approvedExp)
      : (isAdmin && isAll && pendingCount === 0)
        ? 'Belum ada ajuan setoran dari barista.'
        : (isAdmin && !isAll && !pendingReqId && amt > 0)
          ? 'Menunggu barista mengajukan setoran.'
          : '';

    const barChildren = [
      H.el('div', { className: 'dep-bar-top' }, [
        H.el('div', { style: { minWidth: '0' } }, [
          H.el('div', { className: 'dep-bar-label', text: isAll ? 'Belum Disetor (Semua Toko)' : 'Belum Disetor (Akumulasi)' }),
          H.el('div', { className: 'dep-bar-val', text: safeMoney(fmtMoney, amt) }),
          barSubText
            ? H.el('div', { className: 'dep-bar-sub', text: barSubText })
            : null
        ]),
        H.el('div', { className: 'dep-bar-actions' }, btns)
      ])
    ];

    if (pendingReqId && !isAll) {
      barChildren.push(
        H.el('div', { className: 'dep-pending-banner' }, [
          H.el('span', {
            text: isAdmin
              ? 'Ada ajuan menunggu · Bersih ' + safeMoney(fmtMoney, pendingNet || 0)
              : 'Menunggu verifikasi CEO · Bersih ' + safeMoney(fmtMoney, pendingNet || 0)
          })
        ])
      );
    } else if (isAdmin && isAll && pendingCount > 0) {
      barChildren.push(
        H.el('div', { className: 'dep-pending-banner' }, [
          H.el('span', { text: pendingCount + ' ajuan setoran barista menunggu verifikasi.' })
        ])
      );
    }

    return H.el('div', { className: 'dep-bar' }, barChildren);
  }

  global.BKDeposit = {
    fetchSummary,
    buildSummaryBar,
    openHistoryModal,
    openSubmitModal,
    openWorkerPendingModal,
    openPendingListModal,
    openPickWorkerModal,
    openReviewModal,
    openManualDepositModal
  };
})(window);
