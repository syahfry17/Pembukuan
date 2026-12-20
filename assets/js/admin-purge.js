(function (global) {
  'use strict';

  const PAGE_SIZE = 20;
  const MAX_BATCH = 100;

  const STATUS_FILTERS = [
    { id: 'all', label: 'Semua' },
    { id: 'paid', label: 'Lunas' },
    { id: 'debt', label: 'Hutang' },
    { id: 'unpaid', label: 'Belum Bayar' },
    { id: 'partial', label: 'Cicilan' },
    { id: 'cancelled', label: 'Batal' }
  ];

  function mount(opts) {
    const H = global.BKHelpers;
    if (!H || !opts || !opts.container || !opts.client) return null;

    const state = {
      isOpen: false,
      loading: false,
      purgeBusy: false,
      status: 'all',
      search: '',
      page: 0,
      hasMore: false,
      cutoffDateWib: '',
      eligibleCount: 0,
      eligibleSales: 0,
      eligibleRem: 0,
      rows: [],
      selected: new Map(),
      fetchToken: 0,
      searchTimer: null
    };

    const money = typeof opts.formatMoney === 'function'
      ? opts.formatMoney
      : (v) => H.formatRupiah(v);

    const els = {};

    function refDateLabel(row) {
      if (row.payment_status === 'paid') {
        return 'Lunas: ' + H.formatDateTimeWib(row.paid_at || row.ref_at);
      }
      if (row.payment_status === 'cancelled') {
        return 'Batal: ' + H.formatDateTimeWib(row.cancelled_at || row.created_at);
      }
      if (row.last_payment_at) {
        return 'Cicilan terakhir: ' + H.formatDateTimeWib(row.last_payment_at);
      }
      return 'Dibuat: ' + H.formatDateTimeWib(row.created_at);
    }

    function calcSelectionStats() {
      let countPaid = 0;
      let countUnpaid = 0;
      let countPartial = 0;
      let countCancelled = 0;
      let sumActiveSales = 0;
      let sumPaidDeleted = 0;
      let sumWrittenOff = 0;

      state.selected.forEach((it) => {
        if (it.payment_status === 'paid') countPaid += 1;
        else if (it.payment_status === 'unpaid') countUnpaid += 1;
        else if (it.payment_status === 'partial') countPartial += 1;
        else if (it.payment_status === 'cancelled') countCancelled += 1;

        if (it.payment_status !== 'cancelled') {
          sumActiveSales += Number(it.total_amount) || 0;
        }
        sumPaidDeleted += Number(it.paid_amount) || 0;
        if (it.payment_status === 'unpaid' || it.payment_status === 'partial') {
          sumWrittenOff += Number(it.remaining_amount) || 0;
        }
      });

      return {
        count: state.selected.size,
        countPaid,
        countUnpaid,
        countPartial,
        countCancelled,
        sumActiveSales,
        sumPaidDeleted,
        sumWrittenOff
      };
    }

    function toggleOne(row, checked) {
      if (checked) {
        if (state.selected.has(row.id)) return;
        if (state.selected.size >= MAX_BATCH) {
          opts.showToast('Maksimal ' + MAX_BATCH + ' nota per sekali hapus.');
          renderList();
          return;
        }
        state.selected.set(row.id, {
          id: row.id,
          transaction_number: row.transaction_number,
          buyer_name: row.buyer_name,
          total_amount: Number(row.total_amount) || 0,
          paid_amount: Number(row.paid_amount) || 0,
          remaining_amount: Number(row.remaining_amount) || 0,
          payment_status: row.payment_status
        });
      } else {
        state.selected.delete(row.id);
      }
      renderList();
      renderSelectionBar();
    }

    function selectCurrentPage() {
      let added = 0;
      let skipped = 0;
      state.rows.forEach((row) => {
        if (state.selected.has(row.id)) return;
        if (state.selected.size >= MAX_BATCH) {
          skipped += 1;
          return;
        }
        state.selected.set(row.id, {
          id: row.id,
          transaction_number: row.transaction_number,
          buyer_name: row.buyer_name,
          total_amount: Number(row.total_amount) || 0,
          paid_amount: Number(row.paid_amount) || 0,
          remaining_amount: Number(row.remaining_amount) || 0,
          payment_status: row.payment_status
        });
        added += 1;
      });
      renderList();
      renderSelectionBar();
      if (skipped > 0) {
        opts.showToast('Ditambahkan ' + added + ' nota (batas maks. ' + MAX_BATCH + ' tercapai).');
      } else if (added > 0) {
        opts.showToast(added + ' nota di halaman ini dicentang.');
      } else {
        opts.showToast('Semua nota di halaman ini sudah dicentang.');
      }
    }

    function clearSelection() {
      state.selected.clear();
      renderList();
      renderSelectionBar();
    }

    function renderFilterChips() {
      els.chips.replaceChildren();
      STATUS_FILTERS.forEach((f) => {
        const btn = H.el('button', {
          type: 'button',
          className: 'chip' + (state.status === f.id ? ' is-active' : ''),
          text: f.label,
          'aria-pressed': state.status === f.id ? 'true' : 'false',
          onClick: () => {
            if (state.status === f.id) return;
            state.status = f.id;
            state.page = 0;
            renderFilterChips();
            loadCandidates();
          }
        });
        els.chips.appendChild(btn);
      });
    }

    function renderSelectionBar() {
      const st = calcSelectionStats();
      if (st.count === 0) {
        els.selBar.hidden = true;
        return;
      }
      els.selBar.hidden = false;
      els.selCount.textContent = st.count + ' / ' + MAX_BATCH + ' nota dipilih';
      const parts = ['Omzet: ' + money(st.sumActiveSales)];
      if (st.sumWrittenOff > 0) {
        parts.push('Piutang: ' + money(st.sumWrittenOff));
      }
      els.selSub.textContent = parts.join(' · ');
    }

    function renderList() {
      if (state.loading) {
        els.list.replaceChildren(
          H.el('div', { className: 'purge-empty', text: 'Memuat daftar nota > 90 hari...' })
        );
        els.pager.hidden = true;
        return;
      }

      if (state.rows.length === 0) {
        els.list.replaceChildren(
          H.el('div', {
            className: 'purge-empty',
            text: 'Tidak ada nota berusia lebih dari 90 hari pada filter ini.'
          })
        );
        els.pager.hidden = true;
        return;
      }

      const frag = document.createDocumentFragment();
      state.rows.forEach((row) => {
        const isChecked = state.selected.has(row.id);
        const stInfo = H.statusInfo(row.payment_status);
        const chkId = 'purge-chk-' + row.id;
        const checkbox = H.el('input', {
          type: 'checkbox',
          id: chkId,
          className: 'purge-checkbox',
          checked: isChecked,
          'aria-label': 'Pilih nota ' + row.transaction_number
        });
        checkbox.addEventListener('change', () => toggleOne(row, checkbox.checked));

        const isDebt = row.payment_status === 'unpaid' || row.payment_status === 'partial';
        const remVal = Number(row.remaining_amount) || 0;

        const itemNode = H.el(
          'div',
          { className: 'purge-item' + (isChecked ? ' is-selected' : '') },
          [
            H.el('label', { className: 'purge-check-wrap', for: chkId }, [checkbox]),
            H.el(
              'label',
              { className: 'purge-item-body', for: chkId },
              [
                H.el('div', { className: 'purge-item-top' }, [
                  H.el('span', { className: 'purge-item-no', text: row.transaction_number || '-' }),
                  H.el('span', { className: 'status-badge ' + stInfo.cls, text: stInfo.label })
                ]),
                H.el('div', { className: 'purge-item-buyer', text: row.buyer_name || 'Tanpa nama' }),
                H.el('div', { className: 'purge-item-money' }, [
                  'Total: ' + money(row.total_amount) + ' · Masuk: ' + money(row.paid_amount),
                  isDebt && remVal > 0
                    ? H.el('span', {
                        className: 'purge-item-debt',
                        text: ' · Sisa: ' + money(remVal)
                      })
                    : null
                ]),
                H.el('div', {
                  className: 'tx-meta',
                  text: refDateLabel(row) + ' · ' + (row.creator_name || 'Pekerja')
                })
              ]
            )
          ]
        );
        frag.appendChild(itemNode);
      });

      els.list.replaceChildren(frag);

      const showPager = state.page > 0 || state.hasMore;
      els.pager.hidden = !showPager;
      if (showPager) {
        els.pagerInfo.textContent = 'Halaman ' + (state.page + 1);
        els.prevBtn.disabled = state.page === 0;
        els.nextBtn.disabled = !state.hasMore;
      }
    }

    function renderMeta() {
      if (!state.cutoffDateWib) {
        els.cutoffBox.hidden = true;
        els.metaBar.textContent = '';
        return;
      }
      els.cutoffBox.hidden = false;
      els.cutoffBox.textContent =
        'Batas aman 90 hari WIB: hanya nota sebelum ' +
        H.formatDateLabelWib(state.cutoffDateWib) +
        ' 00:00 WIB (dan tanpa cicilan 90 hari terakhir) yang bisa dicentang. ' +
        'Nota yang dihapus akan mengurangi angka Laporan Periode tanggal lama.';

      const parts = [state.eligibleCount + ' nota layak hapus'];
      if (state.eligibleSales > 0) parts.push('Omzet aktif: ' + money(state.eligibleSales));
      if (state.eligibleRem > 0) parts.push('Piutang: ' + money(state.eligibleRem));
      els.metaBar.textContent = parts.join(' · ');
    }

    async function loadCandidates() {
      if (!state.isOpen) return;
      const token = ++state.fetchToken;
      state.loading = true;
      renderList();

      try {
        const cleanSearch = state.search.trim().slice(0, 100);
        const { data, error } = await opts.client.rpc('get_purge_candidates', {
          p_status: state.status,
          p_search: cleanSearch || null,
          p_limit: PAGE_SIZE,
          p_offset: state.page * PAGE_SIZE
        });

        if (token !== state.fetchToken) return;
        state.loading = false;

        if (error) {
          const mapped = H.mapRpcError(error);
          if (mapped.isAuth) {
            global.location.replace('../index.html?reason=inactive');
            return;
          }
          state.rows = [];
          state.hasMore = false;
          els.list.replaceChildren(
            H.el('div', { className: 'alert is-error', role: 'alert', text: mapped.message })
          );
          els.pager.hidden = true;
          return;
        }

        const payload = data || {};
        state.cutoffDateWib = payload.cutoff_date_wib || '';
        state.eligibleCount = Number(payload.eligible_count) || 0;
        state.eligibleSales = Number(payload.eligible_active_sales_amount) || 0;
        state.eligibleRem = Number(payload.eligible_remaining_amount) || 0;
        state.hasMore = Boolean(payload.has_more);
        state.rows = Array.isArray(payload.items) ? payload.items : [];

        renderMeta();
        renderList();
        renderSelectionBar();
      } catch (_err) {
        if (token !== state.fetchToken) return;
        state.loading = false;
        state.rows = [];
        state.hasMore = false;
        els.list.replaceChildren(
          H.el('div', {
            className: 'alert is-error',
            role: 'alert',
            text: 'Koneksi terputus saat memuat daftar nota lama.'
          })
        );
        els.pager.hidden = true;
      }
    }

    function openConfirmPurgeModal() {
      const stats = calcSelectionStats();
      if (stats.count === 0) return;

      const reasonInput = H.el('textarea', {
        className: 'purge-confirm-input',
        rows: '2',
        maxlength: '300',
        placeholder: 'Contoh: Bersih-bersih data > 3 bulan setelah backup JSON'
      });

      const confirmInput = H.el('input', {
        type: 'text',
        className: 'purge-confirm-input',
        autocomplete: 'off',
        autocapitalize: 'characters',
        placeholder: 'Ketik HAPUS'
      });

      const alertBox = H.el('div', { className: 'alert is-error', role: 'alert', hidden: true });

      const cancelBtn = H.el('button', {
        type: 'button',
        className: 'btn-secondary',
        text: 'Batal',
        onClick: () => opts.closeModal(false)
      });

      const execBtn = H.el('button', {
        type: 'button',
        className: 'btn-danger',
        text: 'Hapus Permanen',
        onClick: async () => {
          if (state.purgeBusy) return;
          alertBox.hidden = true;

          const reason = reasonInput.value.trim();
          const confirmText = confirmInput.value.trim();

          if (reason.length < 3 || reason.length > 300) {
            alertBox.textContent = 'Alasan penghapusan wajib diisi (3–300 karakter).';
            alertBox.hidden = false;
            reasonInput.focus();
            return;
          }
          if (confirmText !== 'HAPUS') {
            alertBox.textContent = 'Ketik kata HAPUS dengan huruf besar untuk konfirmasi.';
            alertBox.hidden = false;
            confirmInput.focus();
            return;
          }

          const ids = Array.from(state.selected.keys());
          if (ids.length < 1 || ids.length > MAX_BATCH) {
            alertBox.textContent = 'Jumlah nota dipilih tidak valid (1–' + MAX_BATCH + ').';
            alertBox.hidden = false;
            return;
          }

          state.purgeBusy = true;
          if (typeof opts.setModalBusy === 'function') opts.setModalBusy(true);
          execBtn.disabled = true;
          cancelBtn.disabled = true;
          execBtn.textContent = 'Menghapus...';

          try {
            const { data, error } = await opts.client.rpc('purge_old_transactions', {
              p_transaction_ids: ids,
              p_reason: reason,
              p_confirm_text: confirmText
            });

            if (error) {
              const mapped = H.mapRpcError(error);
              if (mapped.isAuth) {
                if (typeof opts.setModalBusy === 'function') opts.setModalBusy(false);
                opts.closeModal(true);
                global.location.replace('../index.html?reason=inactive');
                return;
              }
              alertBox.textContent = mapped.message;
              alertBox.hidden = false;
              if (String(error.message || '').startsWith('NOT_FOUND:') ||
                  String(error.message || '').startsWith('INVALID_STATE:')) {
                loadCandidates();
              }
              return;
            }

            const deleted = data && Number(data.deleted_transactions) ? Number(data.deleted_transactions) : ids.length;
            state.selected.clear();
            state.page = 0;
            state.purgeBusy = false;
            if (typeof opts.setModalBusy === 'function') opts.setModalBusy(false);
            opts.closeModal(true);
            opts.showToast(deleted + ' nota lama berhasil dihapus permanen.');
            renderSelectionBar();
            loadCandidates();
            if (typeof opts.onAfterPurge === 'function') opts.onAfterPurge();
          } catch (_err) {
            alertBox.textContent = 'Koneksi terputus. Periksa daftar dulu sebelum mengulang agar tidak bingung.';
            alertBox.hidden = false;
          } finally {
            state.purgeBusy = false;
            if (typeof opts.setModalBusy === 'function') opts.setModalBusy(false);
            execBtn.disabled = false;
            cancelBtn.disabled = false;
            execBtn.textContent = 'Hapus Permanen';
          }
        }
      });

      const statusParts = [];
      if (stats.countPaid > 0) statusParts.push(stats.countPaid + ' Lunas');
      if (stats.countUnpaid > 0) statusParts.push(stats.countUnpaid + ' Belum Bayar');
      if (stats.countPartial > 0) statusParts.push(stats.countPartial + ' Cicilan');
      if (stats.countCancelled > 0) statusParts.push(stats.countCancelled + ' Batal');

      opts.openModal(
        'Konfirmasi Hapus Permanen',
        [
          H.el('div', {
            className: 'purge-warn-note',
            text:
              'Tindakan ini TIDAK BISA dibatalkan. Pastikan kamu sudah menekan Backup JSON jika masih butuh arsip. ' +
              'Angka Laporan Periode lama dan Total Piutang Aktif akan ikut berkurang sesuai nota yang dihapus.'
          }),
          H.el('div', { className: 'detail-box', style: { marginTop: '10px' } }, [
            H.el('div', { className: 'detail-row' }, [
              H.el('span', { className: 'info-label', text: 'Jumlah nota' }),
              H.el('span', { className: 'detail-row-val', text: stats.count + ' nota' })
            ]),
            H.el('div', { className: 'detail-row' }, [
              H.el('span', { className: 'info-label', text: 'Rincian status' }),
              H.el('span', { className: 'detail-row-val', text: statusParts.join(', ') || '-' })
            ]),
            H.el('div', { className: 'detail-row' }, [
              H.el('span', { className: 'info-label', text: 'Omzet aktif terhapus' }),
              H.el('span', { className: 'detail-row-val', text: H.formatRupiah(stats.sumActiveSales) })
            ]),
            H.el('div', { className: 'detail-row' }, [
              H.el('span', { className: 'info-label', text: 'Uang masuk terhapus' }),
              H.el('span', { className: 'detail-row-val', text: H.formatRupiah(stats.sumPaidDeleted) })
            ]),
            stats.sumWrittenOff > 0
              ? H.el('div', { className: 'detail-row' }, [
                  H.el('span', { className: 'info-label', text: 'Piutang terhapus' }),
                  H.el('span', {
                    className: 'detail-row-val',
                    style: { color: '#BE123C' },
                    text: H.formatRupiah(stats.sumWrittenOff)
                  })
                ])
              : null
          ]),
          H.el('div', { className: 'field', style: { marginTop: '12px' } }, [
            H.el('label', { text: 'Alasan penghapusan (wajib, 3–300 karakter)' }),
            reasonInput
          ]),
          H.el('div', { className: 'field', style: { marginTop: '10px' } }, [
            H.el('label', { text: 'Ketik HAPUS untuk konfirmasi' }),
            confirmInput
          ]),
          alertBox
        ],
        [cancelBtn, execBtn]
      );
    }

    // Bangun kerangka DOM di dalam container
    els.toggleBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary btn-compact',
      text: 'Tampilkan Daftar Nota (> 90 Hari)',
      onClick: () => {
        state.isOpen = !state.isOpen;
        els.panel.hidden = !state.isOpen;
        els.toggleBtn.textContent = state.isOpen
          ? 'Tutup Daftar Hapus'
          : 'Tampilkan Daftar Nota (> 90 Hari)';
        if (state.isOpen) loadCandidates();
      }
    });

    els.backupBtn = H.el('button', {
      type: 'button',
      className: 'btn-success btn-compact',
      text: 'Backup JSON Dulu',
      onClick: () => {
        if (typeof opts.onBackup === 'function') opts.onBackup();
      }
    });

    els.cutoffBox = H.el('div', { className: 'purge-cutoff-box', hidden: true });
    els.chips = H.el('div', { className: 'filter-chips', role: 'group', 'aria-label': 'Filter status hapus' });

    els.searchInput = H.el('input', {
      type: 'search',
      className: 'purge-search-input',
      maxlength: '100',
      placeholder: 'Cari no. nota atau nama pembeli...',
      'aria-label': 'Cari nota lama'
    });
    els.searchInput.addEventListener('input', () => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => {
        state.search = els.searchInput.value;
        state.page = 0;
        loadCandidates();
      }, 300);
    });

    els.refreshBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary btn-compact',
      text: 'Muat Ulang',
      onClick: () => loadCandidates()
    });

    els.selectPageBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary btn-compact',
      text: 'Centang Halaman Ini',
      onClick: selectCurrentPage
    });

    els.clearBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary btn-compact',
      text: 'Lepas Semua',
      onClick: clearSelection
    });

    els.metaBar = H.el('div', { className: 'purge-meta-bar' });
    els.list = H.el('div', { className: 'purge-list', 'aria-live': 'polite' });

    els.prevBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary btn-compact',
      text: 'Sebelumnya',
      onClick: () => {
        if (state.page > 0) {
          state.page -= 1;
          loadCandidates();
        }
      }
    });
    els.pagerInfo = H.el('span', { className: 'pager-info', text: 'Halaman 1' });
    els.nextBtn = H.el('button', {
      type: 'button',
      className: 'btn-secondary btn-compact',
      text: 'Berikutnya',
      onClick: () => {
        if (state.hasMore) {
          state.page += 1;
          loadCandidates();
        }
      }
    });
    els.pager = H.el('nav', { className: 'pager', 'aria-label': 'Halaman daftar hapus', hidden: true }, [
      els.prevBtn,
      els.pagerInfo,
      els.nextBtn
    ]);

    els.selCount = H.el('div', { className: 'purge-sel-count' });
    els.selSub = H.el('div', { className: 'purge-sel-sub' });
    els.deleteBtn = H.el('button', {
      type: 'button',
      className: 'btn-danger btn-compact',
      text: 'Hapus Terpilih',
      onClick: openConfirmPurgeModal
    });
    els.selBar = H.el('div', { className: 'purge-sel-bar', hidden: true }, [
      H.el('div', { className: 'purge-sel-info' }, [els.selCount, els.selSub]),
      els.deleteBtn
    ]);

    els.panel = H.el('div', { className: 'purge-panel', hidden: true }, [
      els.cutoffBox,
      els.chips,
      H.el('div', { className: 'purge-search-row' }, [els.searchInput, els.refreshBtn]),
      H.el('div', { className: 'purge-bulk-row' }, [els.selectPageBtn, els.clearBtn]),
      els.metaBar,
      els.list,
      els.pager,
      els.selBar
    ]);

    const card = H.el('div', { className: 'export-card purge-card' }, [
      H.el('div', { className: 'purge-head' }, [
        H.el('div', {}, [
          H.el('div', { className: 'chart-title', text: 'Bersihkan Nota Lama (> 90 Hari)' }),
          H.el('p', {
            className: 'chart-sub',
            text: 'Centang satu-satu nota yang sudah lewat 3 bulan (lunas, belum bayar/cicilan, atau batal) untuk dihapus permanen.'
          })
        ]),
        H.el('span', { className: 'purge-badge', text: 'Manual' })
      ]),
      H.el('div', { className: 'purge-toggle-row' }, [els.toggleBtn, els.backupBtn]),
      els.panel
    ]);

    opts.container.replaceChildren(card);
    renderFilterChips();

    return {
      refresh() {
        if (state.isOpen) loadCandidates();
      },
      refreshMoneyView() {
        if (state.isOpen) {
          renderMeta();
          renderList();
          renderSelectionBar();
        }
      }
    };
  }

  global.BKAdminPurge = { mount };
})(window);
