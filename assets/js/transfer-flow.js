(function (global) {
  'use strict';

  const H = global.BKHelpers;
  const MAX_ACTIVE_ACCOUNTS = 3;
  const CACHE_TTL_MS = 5 * 60 * 1000;
  const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
  const COMPRESS_THRESHOLD_BYTES = 2.5 * 1024 * 1024;
  const COMPRESS_MAX_EDGE = 1600;

  let activeCache = { ts: 0, list: null };

  function getWa() { return global.BKQrisWa || null; }

  function fmtRupiah(val) {
    const wa = getWa();
    return (wa && typeof wa.formatRupiah === 'function') ? wa.formatRupiah(val) : H.formatRupiah(val);
  }

  function fmtWaktuWib(iso) {
    const wa = getWa();
    return (wa && typeof wa.formatWaktuWib === 'function') ? wa.formatWaktuWib(iso) : H.formatDateTimeWib(iso);
  }

  function getNominalLabel(baseAmt, remAmt, txTotal) {
    const wa = getWa();
    if (wa && typeof wa.getNominalLabel === 'function') return wa.getNominalLabel(baseAmt, remAmt, txTotal);
    const base = Math.trunc(Number(baseAmt) || 0);
    const rem = Math.trunc(Number(remAmt) || 0);
    const total = Math.trunc(Number(txTotal) || 0);
    if (rem > 0) return 'Nominal Cicilan';
    if (total > 0 && base > 0 && base < total) return 'Nominal Pelunasan';
    return 'Nominal Nota';
  }

  async function copyTextSafe(text) {
    const wa = getWa();
    if (wa && typeof wa.copyText === 'function') return wa.copyText(text);
    const value = String(text || '');
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      try { await global.navigator.clipboard.writeText(value); return true; } catch (_e) {}
    }
    try {
      const ta = global.document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      global.document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, value.length);
      const ok = global.document.execCommand('copy');
      global.document.body.removeChild(ta);
      return Boolean(ok);
    } catch (_e2) {
      return false;
    }
  }

  function cleanAccountNumber(raw) {
    return String(raw || '').replace(/[^0-9]/g, '');
  }

  function formatAccountNumber(raw) {
    const digits = cleanAccountNumber(raw);
    return digits ? digits.replace(/(\d{4})(?=\d)/g, '$1 ') : String(raw || '').trim();
  }

  function maskAccountLast4(raw) {
    const digits = cleanAccountNumber(raw);
    if (!digits) return '****';
    return '****' + (digits.length <= 4 ? digits : digits.slice(-4));
  }

  function buildBankLabel(bankName) {
    const name = String(bankName || '').trim() || 'Bank';
    return /^bank\s+/i.test(name) ? name : ('Bank ' + name);
  }

  function buildTransferNote(bank) {
    const holder = String((bank && bank.account_holder) || '').trim();
    let note = 'Transfer ' + buildBankLabel(bank && bank.bank_name);
    if (holder) note += ' a.n. ' + holder;
    note += ' (' + maskAccountLast4(bank && bank.account_number) + ')';
    return note.length > 200 ? (note.slice(0, 197) + '...') : note;
  }

  function buildTransferWaMessage(data) {
    const safe = data || {};
    const base = Math.trunc(Number(safe.amount) || 0);
    const rem = Math.trunc(Number(safe.remainingAmount) || 0);
    const txTotal = Math.trunc(Number(safe.totalTxAmount) || 0);
    const showTotalNota = txTotal > 0 && (rem > 0 || (base > 0 && base < txTotal));
    const lines = [
      'Laporan Bilal Kopi',
      'PEMBAYARAN TRANSFER',
      'Nomor Nota: ' + (safe.transactionNumber || '-')
    ];
    if (showTotalNota) lines.push('Total Nota: ' + fmtRupiah(txTotal));
    lines.push(
      getNominalLabel(base, rem, txTotal) + ': ' + fmtRupiah(base),
      'Bank Tujuan: ' + buildBankLabel(safe.bankName) + ' (' + maskAccountLast4(safe.accountNumber) + ')'
    );
    if (safe.accountHolder) lines.push('Atas Nama: ' + safe.accountHolder);
    lines.push('Metode: Transfer (Tanpa kode unik)');
    if (rem > 0) lines.push('Sisa Tagihan: ' + fmtRupiah(rem));
    else if (showTotalNota) lines.push('Sisa Tagihan: Rp0 (Lunas)');
    lines.push(
      'Barista: ' + (safe.baristaName || 'Barista'),
      'Waktu: ' + fmtWaktuWib(safe.receivedAt),
      'Status: Dikonfirmasi oleh barista.',
      safe.hasPhoto ? 'Bukti transfer (foto) terlampir.' : 'Bukti transfer dikirim menyusul oleh barista.'
    );
    return lines.join('\n');
  }

  function readableError(err, fallback) {
    const raw = String((err && err.message) || '');
    const code = String((err && err.code) || '');
    if (code === '23505') return 'Rekening dengan nama bank dan nomor tersebut sudah terdaftar.';
    if (code === '42501') return 'Akses ditolak. Hanya Super Admin (CEO) yang dapat mengubah data rekening.';
    if (raw.indexOf('Maksimal 3 rekening aktif') !== -1) {
      return 'Maksimal 3 rekening aktif. Nonaktifkan salah satu terlebih dahulu.';
    }
    const m = raw.match(/^(UNAUTHORIZED|FORBIDDEN|INVALID_INPUT|INVALID_STATE|OVERPAYMENT|NOT_FOUND|IDEMPOTENCY_CONFLICT|QRIS_CODE_FULL):\s*(.+)$/);
    if (m && m[2]) return m[2];
    if (H && typeof H.mapRpcError === 'function' && err) {
      const mapped = H.mapRpcError(err);
      if (mapped && mapped.message && mapped.message !== 'Terjadi gangguan saat memproses permintaan. Silakan coba lagi.') {
        return mapped.message;
      }
    }
    return raw || fallback || 'Terjadi gangguan. Silakan coba lagi.';
  }

  function clearCache() { activeCache = { ts: 0, list: null }; }

  async function fetchActiveAccounts(client, forceRefresh) {
    if (!forceRefresh && activeCache.list && (Date.now() - activeCache.ts) < CACHE_TTL_MS) {
      return { ok: true, accounts: activeCache.list.slice() };
    }
    try {
      const { data, error } = await client
        .from('bank_accounts')
        .select('id, bank_name, account_number, account_holder, is_active, sort_order')
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .order('bank_name', { ascending: true })
        .limit(20);
      if (error) return { ok: false, error, accounts: [] };
      const list = Array.isArray(data) ? data : [];
      activeCache = { ts: Date.now(), list };
      return { ok: true, accounts: list.slice() };
    } catch (err) {
      return { ok: false, error: err, accounts: [] };
    }
  }

  async function fetchAllAccounts(client) {
    try {
      const { data, error } = await client
        .from('bank_accounts')
        .select('id, bank_name, account_number, account_holder, is_active, sort_order')
        .order('is_active', { ascending: false })
        .order('sort_order', { ascending: true })
        .order('bank_name', { ascending: true })
        .limit(30);
      if (error) return { ok: false, error, accounts: [] };
      return { ok: true, accounts: Array.isArray(data) ? data : [] };
    } catch (err) {
      return { ok: false, error: err, accounts: [] };
    }
  }

  function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function isValidImageFile(file) {
    if (!file) return false;
    if (String(file.type || '').toLowerCase().indexOf('image/') === 0) return true;
    return /\.(jpe?g|png|webp|heic|heif)$/i.test(String(file.name || ''));
  }

  function maybeCompressPhoto(file) {
    return new Promise((resolve) => {
      const lowerType = String((file && file.type) || '').toLowerCase();
      if (!file || file.size <= COMPRESS_THRESHOLD_BYTES || lowerType.indexOf('heic') !== -1 || lowerType.indexOf('heif') !== -1) {
        resolve(file);
        return;
      }
      if (!global.URL || typeof global.URL.createObjectURL !== 'function' || typeof global.Image !== 'function') {
        resolve(file);
        return;
      }
      const tempUrl = global.URL.createObjectURL(file);
      const img = new global.Image();
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        global.URL.revokeObjectURL(tempUrl);
        resolve(result);
      };
      img.onerror = () => done(file);
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) { done(file); return; }
          const scale = Math.min(1, COMPRESS_MAX_EDGE / Math.max(w, h));
          const canvas = global.document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx || typeof canvas.toBlob !== 'function') { done(file); return; }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            if (!blob || blob.size >= file.size) { done(file); return; }
            try {
              const base = String(file.name || 'bukti-transfer').replace(/\.[^.]+$/, '') || 'bukti-transfer';
              done(new global.File([blob], base + '.jpg', { type: 'image/jpeg', lastModified: Date.now() }));
            } catch (_e) { done(file); }
          }, 'image/jpeg', 0.85);
        } catch (_e2) { done(file); }
      };
      img.src = tempUrl;
    });
  }

  function openSheet(titleText, bodyNodes, opts) {
    const o = opts || {};
    const existing = global.document.getElementById('bk-transfer-overlay');
    if (existing) existing.remove();

    let isLocked = false;
    let closed = false;
    const titleEl = H.el('div', { className: 'tf-sheet-title', text: titleText });
    const closeBtn = H.el('button', { type: 'button', className: 'tf-sheet-close', 'aria-label': 'Tutup jendela', text: '×' });
    const bodyEl = H.el('div', { className: 'tf-sheet-body' }, bodyNodes || []);
    const overlay = H.el('div', {
      id: 'bk-transfer-overlay',
      className: 'tf-overlay',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': titleText
    }, [H.el('div', { className: 'tf-sheet' }, [H.el('div', { className: 'tf-sheet-head' }, [titleEl, closeBtn]), bodyEl])]);

    function onKey(ev) {
      if (ev.key === 'Escape' && !isLocked && !global.document.getElementById('bk-transfer-show-overlay')) close();
    }
    function close() {
      if (closed || isLocked) return;
      closed = true;
      global.document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (typeof o.onClose === 'function') o.onClose();
    }

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay && !isLocked) close(); });
    global.document.addEventListener('keydown', onKey);
    global.document.body.appendChild(overlay);

    return {
      overlay,
      bodyEl,
      close,
      isConnected: () => !closed && overlay.isConnected,
      setLocked(flag) { isLocked = Boolean(flag); closeBtn.disabled = isLocked; },
      setTitle(text) { titleEl.textContent = text; overlay.setAttribute('aria-label', text); }
    };
  }

  function openShowAccountOverlay(bank, amountToPay, onToast) {
    const existing = global.document.getElementById('bk-transfer-show-overlay');
    if (existing) existing.remove();

    const bankLabel = buildBankLabel(bank && bank.bank_name);
    const numClean = cleanAccountNumber(bank && bank.account_number);
    const numFormatted = formatAccountNumber(bank && bank.account_number);
    const holder = String((bank && bank.account_holder) || '').trim();
    const amt = Math.trunc(Number(amountToPay) || 0);

    const copyBtn = H.el('button', { type: 'button', className: 'tf-btn is-primary', text: 'Salin No. Rekening' });
    copyBtn.addEventListener('click', async () => {
      const ok = await copyTextSafe(numClean);
      copyBtn.textContent = ok ? 'No. Rekening Tersalin ✓' : 'Gagal Menyalin';
      if (ok && typeof onToast === 'function') onToast('No. rekening disalin.', 'success');
      global.setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Salin No. Rekening'; }, 1800);
    });

    const copyAmtBtn = amt > 0
      ? H.el('button', { type: 'button', className: 'tf-btn is-soft', text: 'Salin Nominal (' + fmtRupiah(amt) + ')' })
      : null;
    if (copyAmtBtn) {
      copyAmtBtn.addEventListener('click', async () => {
        const ok = await copyTextSafe(String(amt));
        copyAmtBtn.textContent = ok ? 'Nominal Tersalin ✓' : 'Gagal Menyalin';
        if (ok && typeof onToast === 'function') onToast('Nominal transfer disalin.', 'success');
        global.setTimeout(() => { if (copyAmtBtn.isConnected) copyAmtBtn.textContent = 'Salin Nominal (' + fmtRupiah(amt) + ')'; }, 1800);
      });
    }

    const closeBtn = H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Kembali' });
    const overlay = H.el('div', {
      id: 'bk-transfer-show-overlay',
      className: 'tf-show-overlay',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Tunjukkan nomor rekening ' + bankLabel
    }, [
      H.el('div', { className: 'tf-show-card' }, [
        H.el('div', { className: 'tf-show-kicker', text: 'Rekening Pembayaran Bilal Kopi' }),
        H.el('div', { className: 'tf-show-bank', text: bankLabel }),
        H.el('div', { className: 'tf-show-num', text: numFormatted }),
        holder ? H.el('div', { className: 'tf-show-holder-label', text: 'Atas Nama' }) : null,
        holder ? H.el('div', { className: 'tf-show-holder', text: holder }) : null,
        amt > 0 ? H.el('div', { className: 'tf-show-amount-box' }, [
          H.el('div', { className: 'tf-show-amount-label', text: 'Nominal Transfer (Pas)' }),
          H.el('div', { className: 'tf-show-amount', text: fmtRupiah(amt) })
        ]) : null,
        H.el('div', { className: 'tf-show-note', text: 'Tanpa kode unik · Transfer sesuai nominal di atas.' }),
        H.el('div', { className: 'tf-show-actions' }, [copyBtn, copyAmtBtn, closeBtn])
      ])
    ]);

    function onKey(ev) { if (ev.key === 'Escape') close(); }
    function close() { global.document.removeEventListener('keydown', onKey); overlay.remove(); }

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (ev) => { if (ev.target === overlay) close(); });
    global.document.addEventListener('keydown', onKey);
    global.document.body.appendChild(overlay);
  }

  function makeBankCardNode(bank, opts) {
    const o = opts || {};
    const bankLabel = buildBankLabel(bank.bank_name);
    const numClean = cleanAccountNumber(bank.account_number);
    const isSelected = Boolean(o.selected);
    const selectable = Boolean(o.selectable);

    const copyBtn = H.el('button', {
      type: 'button',
      className: 'tf-mini-btn',
      text: 'Salin No. Rek',
      onClick: async (ev) => {
        ev.stopPropagation();
        const ok = await copyTextSafe(numClean);
        copyBtn.textContent = ok ? 'Tersalin ✓' : 'Gagal';
        if (ok && typeof o.onToast === 'function') o.onToast('No. rekening ' + bankLabel + ' disalin.', 'success');
        global.setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Salin No. Rek'; }, 1600);
      }
    });

    const showBtn = H.el('button', {
      type: 'button',
      className: 'tf-mini-btn is-show',
      text: 'Tunjukkan',
      onClick: (ev) => {
        ev.stopPropagation();
        const amt = typeof o.getShowAmount === 'function' ? o.getShowAmount() : 0;
        openShowAccountOverlay(bank, amt, o.onToast);
      }
    });

    const infoBlock = H.el('div', { className: 'tf-bank-info' }, [
      H.el('div', { className: 'tf-bank-name', text: bankLabel }),
      H.el('div', { className: 'tf-bank-num', text: formatAccountNumber(bank.account_number) }),
      H.el('div', { className: 'tf-bank-holder', text: 'a.n. ' + String(bank.account_holder || '') })
    ]);

    const headNode = selectable
      ? H.el('button', {
          type: 'button',
          className: 'tf-bank-select',
          'aria-pressed': isSelected ? 'true' : 'false',
          disabled: Boolean(o.disabled),
          onClick: () => { if (typeof o.onSelect === 'function') o.onSelect(bank); }
        }, [infoBlock, H.el('span', { className: 'tf-bank-radio', 'aria-hidden': 'true', text: isSelected ? '✓' : '' })])
      : H.el('div', { className: 'tf-bank-select', style: { cursor: 'default' } }, [infoBlock]);

    return H.el('div', { className: 'tf-bank-card' + (isSelected ? ' is-selected' : '') }, [
      headNode,
      H.el('div', { className: 'tf-bank-actions' }, [copyBtn, showBtn])
    ]);
  }

  function openAccountsViewer(opts) {
    const o = opts || {};
    const client = o.client;
    const onToast = typeof o.onToast === 'function' ? o.onToast : null;
    if (!client) return;

    const listWrap = H.el('div', { className: 'tf-bank-list' });
    const refreshBtn = H.el('button', { type: 'button', className: 'tf-mini-btn is-compact', text: 'Muat Ulang' });
    let loadSeq = 0;

    const sheet = openSheet('No. Rekening Owner', [
      H.el('div', { className: 'tf-sec-head' }, [
        H.el('span', { className: 'tf-hint', text: 'Tekan "Tunjukkan" agar mudah dibaca pembeli.' }),
        refreshBtn
      ]),
      listWrap,
      H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Tutup', onClick: () => sheet.close() })
    ]);

    async function load(force) {
      const seq = ++loadSeq;
      refreshBtn.disabled = true;
      listWrap.replaceChildren(H.el('div', { className: 'tf-box tf-hint', text: 'Memuat rekening aktif...' }));
      const res = await fetchActiveAccounts(client, force);
      if (seq !== loadSeq || !sheet.isConnected()) return;
      refreshBtn.disabled = false;
      if (!res.ok) {
        listWrap.replaceChildren(
          H.el('div', { className: 'tf-alert', text: readableError(res.error, 'Gagal memuat daftar rekening.') }),
          H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Coba lagi', onClick: () => load(true) })
        );
        return;
      }
      if (res.accounts.length === 0) {
        listWrap.replaceChildren(H.el('div', { className: 'tf-box is-warn tf-hint', text: 'Belum ada rekening aktif. Hubungi Super Admin (CEO).' }));
        return;
      }
      listWrap.replaceChildren(...res.accounts.map((b) => makeBankCardNode(b, { selectable: false, onToast, getShowAmount: () => 0 })));
    }

    refreshBtn.addEventListener('click', () => load(true));
    load(false);
  }

  function openTransferShareModal(opts) {
    const o = opts || {};
    const resData = o.result || {};
    const bank = o.bank || {};
    const onToast = typeof o.onToast === 'function' ? o.onToast : null;
    const txNum = resData.transaction_number || o.transactionNumber || '-';
    const amt = Math.trunc(Number(resData.amount) || Number(o.amount) || 0);
    const remAfter = Math.trunc(Number(resData.remaining_amount) || 0);
    const txTotal = Math.trunc(Number(resData.total_amount) || Number(o.totalTxAmount) || 0);
    const baristaName = o.baristaName || 'Barista';
    const receivedAt = resData.received_at || new Date().toISOString();
    const replayed = Boolean(resData.replayed);
    const nominalLabel = getNominalLabel(amt, remAfter, txTotal);
    const showTotalNota = txTotal > 0 && (remAfter > 0 || (amt > 0 && amt < txTotal));

    let selectedFile = null;
    let previewUrl = null;
    let busyPhoto = false;

    function revokePreview() {
      if (previewUrl && global.URL && typeof global.URL.revokeObjectURL === 'function') {
        global.URL.revokeObjectURL(previewUrl);
      }
      previewUrl = null;
    }

    function currentMessage() {
      return buildTransferWaMessage({
        transactionNumber: txNum,
        totalTxAmount: txTotal,
        amount: amt,
        remainingAmount: remAfter,
        bankName: bank.bank_name,
        accountNumber: bank.account_number,
        accountHolder: bank.account_holder,
        baristaName,
        receivedAt,
        hasPhoto: Boolean(selectedFile)
      });
    }

    const alertBox = H.el('div', { className: 'tf-alert', role: 'alert', hidden: true });
    const fileInput = H.el('input', { type: 'file', style: { display: 'none' } });
    fileInput.accept = 'image/*';

    const pickPhotoBtn = H.el('button', {
      type: 'button',
      className: 'tf-btn is-soft',
      text: 'Pilih / Ambil Foto Bukti',
      onClick: () => { if (!busyPhoto) fileInput.click(); }
    });

    const removePhotoBtn = H.el('button', {
      type: 'button',
      className: 'tf-mini-btn is-danger is-compact',
      text: 'Hapus Foto',
      hidden: true,
      onClick: () => {
        revokePreview();
        selectedFile = null;
        fileInput.value = '';
        renderPhotoArea();
        syncWaLink();
      }
    });

    const previewWrap = H.el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
    const waLink = H.el('a', { className: 'tf-btn is-outline', text: 'Buka WA Owner (Teks)' });
    waLink.href = '#';
    waLink.target = '_blank';
    waLink.rel = 'noopener noreferrer';

    const qrisWa = getWa();
    const hasOwnerWa = Boolean(qrisWa && typeof qrisWa.hasOwnerWaNumber === 'function' && qrisWa.hasOwnerWaNumber());

    function syncWaLink() {
      if (!hasOwnerWa || !qrisWa || typeof qrisWa.buildOwnerWaUrl !== 'function') { waLink.hidden = true; return; }
      const url = qrisWa.buildOwnerWaUrl(currentMessage());
      if (url) { waLink.href = url; waLink.hidden = false; } else { waLink.hidden = true; }
    }

    function renderPhotoArea() {
      if (selectedFile && previewUrl) {
        pickPhotoBtn.textContent = 'Ganti Foto Bukti';
        removePhotoBtn.hidden = false;
        const img = H.el('img', { className: 'tf-photo-preview' });
        img.src = previewUrl;
        img.alt = 'Pratinjau foto bukti transfer';
        previewWrap.replaceChildren(
          img,
          H.el('div', { className: 'tf-photo-meta', text: 'Siap dibagikan: ' + (selectedFile.name || 'bukti-transfer.jpg') + ' (' + formatFileSize(selectedFile.size) + ')' })
        );
      } else {
        pickPhotoBtn.textContent = 'Pilih / Ambil Foto Bukti';
        removePhotoBtn.hidden = true;
        previewWrap.replaceChildren(H.el('div', { className: 'tf-hint', text: 'Ambil foto bukti dari galeri atau langsung jepret pakai kamera HP.' }));
      }
    }

    fileInput.addEventListener('change', async () => {
      alertBox.hidden = true;
      const raw = fileInput.files && fileInput.files[0];
      if (!raw) return;
      if (!isValidImageFile(raw)) {
        fileInput.value = '';
        alertBox.textContent = 'Format file harus berupa gambar (JPG, PNG, WebP, atau HEIC).';
        alertBox.hidden = false;
        return;
      }
      if (raw.size > MAX_PHOTO_BYTES) {
        fileInput.value = '';
        alertBox.textContent = 'Ukuran foto terlalu besar (maksimal 20 MB).';
        alertBox.hidden = false;
        return;
      }
      busyPhoto = true;
      pickPhotoBtn.disabled = true;
      pickPhotoBtn.textContent = 'Menyiapkan foto...';
      try {
        const ready = await maybeCompressPhoto(raw);
        revokePreview();
        selectedFile = ready;
        previewUrl = (global.URL && typeof global.URL.createObjectURL === 'function') ? global.URL.createObjectURL(ready) : null;
        renderPhotoArea();
        syncWaLink();
      } catch (_err) {
        alertBox.textContent = 'Gagal membaca foto. Silakan pilih ulang.';
        alertBox.hidden = false;
      } finally {
        busyPhoto = false;
        pickPhotoBtn.disabled = false;
        if (!selectedFile) pickPhotoBtn.textContent = 'Pilih / Ambil Foto Bukti';
      }
    });

    const shareBtn = H.el('button', {
      type: 'button',
      className: 'tf-btn is-wa',
      text: 'Bagikan ke WA Owner',
      onClick: async () => {
        alertBox.hidden = true;
        const msg = currentMessage();
        const nav = global.navigator;
        if (!nav || typeof nav.share !== 'function') {
          alertBox.textContent = 'Browser HP ini belum mendukung berbagi langsung. Gunakan Salin Pesan + Buka WA Owner dan lampirkan foto manual.';
          alertBox.hidden = false;
          return;
        }
        try {
          if (selectedFile && typeof nav.canShare === 'function' && nav.canShare({ files: [selectedFile] })) {
            await nav.share({ title: 'Bukti Transfer ' + txNum, text: msg, files: [selectedFile] });
            return;
          }
          if (selectedFile) {
            alertBox.textContent = 'Browser ini belum mendukung kirim foto + teks sekaligus. Teks dibagikan — silakan lampirkan foto manual di WA.';
            alertBox.hidden = false;
          }
          await nav.share({ title: 'Bukti Transfer ' + txNum, text: msg });
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          alertBox.textContent = 'Gagal membuka menu bagikan. Gunakan Salin Pesan + Buka WA Owner.';
          alertBox.hidden = false;
        }
      }
    });

    const copyMsgBtn = H.el('button', {
      type: 'button',
      className: 'tf-btn is-outline',
      text: 'Salin Pesan',
      onClick: async () => {
        const ok = await copyTextSafe(currentMessage());
        copyMsgBtn.textContent = ok ? 'Pesan Tersalin ✓' : 'Gagal Menyalin';
        if (ok && onToast) onToast('Pesan laporan transfer disalin.', 'success');
        global.setTimeout(() => { if (copyMsgBtn.isConnected) copyMsgBtn.textContent = 'Salin Pesan'; }, 1800);
      }
    });

    const sheet = openSheet('Kirim Bukti WA', [
      H.el('div', {
        className: 'tf-box is-success',
        text: (replayed ? 'Pembayaran sebelumnya sudah tercatat (tidak ganda). ' : 'Pembayaran Transfer tersimpan. ') +
          (remAfter > 0 ? 'Sisa tagihan: ' + fmtRupiah(remAfter) + '.' : 'Status nota: Lunas.')
      }),
      H.el('div', { className: 'tf-box' }, [
        H.el('div', { className: 'tf-kv' }, [H.el('span', { className: 'tf-kv-label', text: 'Nomor Nota' }), H.el('span', { className: 'tf-kv-val', text: txNum })]),
        H.el('div', { className: 'tf-kv' }, [H.el('span', { className: 'tf-kv-label', text: 'Bank Tujuan' }), H.el('span', { className: 'tf-kv-val', text: buildBankLabel(bank.bank_name) + ' (' + maskAccountLast4(bank.account_number) + ')' })]),
        bank.account_holder ? H.el('div', { className: 'tf-kv' }, [H.el('span', { className: 'tf-kv-label', text: 'Atas Nama' }), H.el('span', { className: 'tf-kv-val', text: bank.account_holder })]) : null,
        showTotalNota ? H.el('div', { className: 'tf-kv' }, [H.el('span', { className: 'tf-kv-label', text: 'Total Nota' }), H.el('span', { className: 'tf-kv-val', text: fmtRupiah(txTotal) })]) : null,
        H.el('div', { className: 'tf-kv is-total' }, [H.el('span', { className: 'tf-kv-label', text: nominalLabel }), H.el('span', { className: 'tf-kv-val', style: { color: '#047857' }, text: fmtRupiah(amt) })])
      ]),
      H.el('div', { className: 'tf-photo-box' }, [
        H.el('div', { className: 'tf-sec-head' }, [H.el('span', { className: 'tf-sec-title', text: 'Foto Bukti Transfer' }), removePhotoBtn]),
        fileInput,
        previewWrap,
        pickPhotoBtn
      ]),
      alertBox,
      shareBtn,
      H.el('div', { className: 'tf-hint', text: 'Tip: jika teks tidak ikut otomatis bersama foto di WA, tekan "Salin Pesan" lalu tempel di caption.' }),
      H.el('div', { className: 'tf-btn-row' }, [copyMsgBtn, waLink]),
      !hasOwnerWa ? H.el('div', { className: 'tf-hint', text: 'Nomor WA owner belum diisi di assets/js/qris-wa.js.' }) : null,
      H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Selesai / Tutup', onClick: () => sheet.close() })
    ], { onClose: revokePreview });

    renderPhotoArea();
    syncWaLink();
    return sheet;
  }

  function openTransferModal(opts) {
    const o = opts || {};
    const client = o.client;
    const tx = o.tx;
    const onToast = typeof o.onToast === 'function' ? o.onToast : null;
    const onSaved = typeof o.onSaved === 'function' ? o.onSaved : null;
    const baristaName = o.baristaName || 'Barista';
    if (!client || !tx) return;

    const rem = Math.trunc(Number(tx.remaining_amount) || 0);
    const txTotal = Math.trunc(Number(tx.total_amount) || 0);
    if (tx.payment_status === 'cancelled') { if (onToast) onToast('Transaksi sudah dibatalkan.', 'error'); return; }
    if (rem <= 0) { if (onToast) onToast('Transaksi ini sudah lunas.', 'info'); return; }

    let accounts = [];
    let selectedBank = null;
    let draftKey = null;
    let draftSig = null;
    let isSubmitting = false;
    let loadSeq = 0;

    const alertBox = H.el('div', { className: 'tf-alert', role: 'alert', hidden: true });
    const bankWrap = H.el('div', { className: 'tf-bank-list' });
    const bankErr = H.el('div', { className: 'tf-field-err', hidden: true });
    const refreshBankBtn = H.el('button', { type: 'button', className: 'tf-mini-btn is-compact', text: 'Muat Ulang' });

    const amountInput = H.el('input', { id: 'tfPayAmount', className: 'tf-input', type: 'text', placeholder: 'Contoh: ' + String(rem) });
    amountInput.setAttribute('inputmode', 'numeric');
    amountInput.setAttribute('autocomplete', 'off');
    const amountErr = H.el('div', { className: 'tf-field-err', hidden: true });

    const fillFullBtn = H.el('button', {
      type: 'button',
      className: 'tf-mini-btn is-compact',
      text: 'Isi Lunas (' + fmtRupiah(rem) + ')',
      onClick: () => { amountInput.value = String(rem); amountErr.hidden = true; alertBox.hidden = true; }
    });

    const saveBtn = H.el('button', { type: 'button', className: 'tf-btn is-primary', text: 'Simpan Bayar', disabled: true });
    const cancelBtn = H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Batal' });

    const sheet = openSheet('Transfer · ' + (tx.transaction_number || 'Nota'), [
      H.el('div', { className: 'tf-box' }, [
        H.el('div', { className: 'tf-kv' }, [H.el('span', { className: 'tf-kv-label', text: 'Pembeli' }), H.el('span', { className: 'tf-kv-val', text: tx.buyer_name || '-' })]),
        txTotal > 0 && txTotal !== rem ? H.el('div', { className: 'tf-kv' }, [H.el('span', { className: 'tf-kv-label', text: 'Total Nota' }), H.el('span', { className: 'tf-kv-val', text: fmtRupiah(txTotal) })]) : null,
        H.el('div', { className: 'tf-kv is-total' }, [H.el('span', { className: 'tf-kv-label', text: 'Sisa Tagihan' }), H.el('span', { className: 'tf-kv-val', style: { color: '#3730A3' }, text: fmtRupiah(rem) })])
      ]),
      H.el('div', { className: 'tf-box is-info tf-hint', text: 'Alur: Tunjukkan nomor rekening → pembeli transfer → foto bukti pakai kamera HP → pilih bank & isi nominal → Simpan Bayar.' }),
      H.el('div', { className: 'tf-sec-head' }, [H.el('span', { className: 'tf-sec-title', text: '1. Pilih & Tunjukkan Rekening' }), refreshBankBtn]),
      bankWrap,
      bankErr,
      H.el('div', null, [
        H.el('div', { className: 'tf-sec-head', style: { marginBottom: '5px' } }, [H.el('label', { for: 'tfPayAmount', className: 'tf-sec-title', text: '2. Nominal Transfer (Pas)' }), fillFullBtn]),
        amountInput,
        H.el('div', { className: 'tf-hint', style: { marginTop: '4px' }, text: 'Tanpa kode unik. Sesuaikan nominal di bukti transfer pembeli.' }),
        amountErr
      ]),
      alertBox,
      saveBtn,
      cancelBtn
    ]);

    function currentParsedAmountOrZero() {
      const p = H.parseRupiahInput(amountInput.value, 1, rem);
      return p && p.valid ? p.value : 0;
    }

    function renderBanks() {
      if (accounts.length === 0) { saveBtn.disabled = true; return; }
      bankWrap.replaceChildren(...accounts.map((b) => makeBankCardNode(b, {
        selectable: true,
        selected: Boolean(selectedBank && selectedBank.id === b.id),
        disabled: isSubmitting,
        onToast,
        getShowAmount: () => currentParsedAmountOrZero() || rem,
        onSelect: (chosen) => {
          if (isSubmitting) return;
          selectedBank = chosen;
          bankErr.hidden = true;
          alertBox.hidden = true;
          renderBanks();
        }
      })));
      saveBtn.disabled = isSubmitting || accounts.length === 0;
    }

    async function loadBanks(force) {
      const seq = ++loadSeq;
      refreshBankBtn.disabled = true;
      saveBtn.disabled = true;
      bankWrap.replaceChildren(H.el('div', { className: 'tf-box tf-hint', text: 'Memuat rekening owner...' }));
      const res = await fetchActiveAccounts(client, force);
      if (seq !== loadSeq || !sheet.isConnected()) return;
      refreshBankBtn.disabled = false;
      if (!res.ok) {
        accounts = []; selectedBank = null;
        bankWrap.replaceChildren(
          H.el('div', { className: 'tf-alert', text: readableError(res.error, 'Gagal memuat daftar rekening owner.') }),
          H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Coba lagi', onClick: () => loadBanks(true) })
        );
        return;
      }
      accounts = res.accounts;
      if (accounts.length === 0) {
        selectedBank = null;
        bankWrap.replaceChildren(H.el('div', { className: 'tf-box is-warn tf-hint', text: 'Belum ada rekening aktif. Minta Super Admin (CEO) menambahkan rekening dulu.' }));
        return;
      }
      selectedBank = (selectedBank && accounts.find((b) => b.id === selectedBank.id)) || accounts[0];
      renderBanks();
    }

    function setBusy(flag) {
      isSubmitting = Boolean(flag);
      sheet.setLocked(isSubmitting);
      saveBtn.disabled = isSubmitting || accounts.length === 0;
      cancelBtn.disabled = isSubmitting;
      refreshBankBtn.disabled = isSubmitting;
      fillFullBtn.disabled = isSubmitting;
      amountInput.disabled = isSubmitting;
      saveBtn.textContent = isSubmitting ? 'Menyimpan...' : 'Simpan Bayar';
      renderBanks();
    }

    amountInput.addEventListener('input', () => { amountErr.hidden = true; alertBox.hidden = true; });
    refreshBankBtn.addEventListener('click', () => { if (!isSubmitting) loadBanks(true); });
    cancelBtn.addEventListener('click', () => { if (!isSubmitting) sheet.close(); });

    saveBtn.addEventListener('click', async () => {
      if (isSubmitting) return;
      alertBox.hidden = true; bankErr.hidden = true; amountErr.hidden = true;

      let hasErr = false;
      if (!selectedBank) { bankErr.textContent = 'Pilih rekening bank tujuan terlebih dahulu.'; bankErr.hidden = false; hasErr = true; }

      const rawVal = String(amountInput.value || '').trim();
      const parsedOk = rawVal === '' ? null : H.parseRupiahInput(rawVal, 1, rem);
      if (rawVal === '') {
        amountErr.textContent = 'Nominal transfer wajib diisi.'; amountErr.hidden = false; hasErr = true;
      } else if (!parsedOk || !parsedOk.valid) {
        const pZero = H.parseRupiahInput(rawVal, 0, 1000000000);
        if (pZero && pZero.valid && pZero.value === 0) amountErr.textContent = 'Nominal transfer harus lebih dari Rp0.';
        else if (pZero && pZero.valid && pZero.value > rem) amountErr.textContent = 'Nominal melebihi sisa tagihan (' + fmtRupiah(rem) + ').';
        else amountErr.textContent = 'Masukkan nominal angka yang valid (Rp1 s/d ' + fmtRupiah(rem) + ').';
        amountErr.hidden = false; hasErr = true;
      }
      if (hasErr) return;

      const amount = parsedOk.value;
      const bankSnap = { id: selectedBank.id, bank_name: selectedBank.bank_name, account_number: selectedBank.account_number, account_holder: selectedBank.account_holder };
      const note = buildTransferNote(bankSnap);
      const sig = JSON.stringify({ txId: tx.id, amount, method: 'transfer', note });
      if (draftSig !== sig || !draftKey) { draftSig = sig; draftKey = H.generateUuid(); }

      setBusy(true);
      try {
        const { data, error } = await client.rpc('record_payment', {
          p_idempotency_key: draftKey,
          p_transaction_id: tx.id,
          p_amount: amount,
          p_note: note,
          p_payment_method: 'transfer'
        });
        if (error) {
          if (String(error.message || '').indexOf('IDEMPOTENCY_CONFLICT') === 0) { draftKey = null; draftSig = null; }
          alertBox.textContent = readableError(error, 'Gagal menyimpan pembayaran transfer.');
          alertBox.hidden = false;
          return;
        }
        const resData = data || {};
        draftKey = null; draftSig = null;
        setBusy(false);
        if (onToast) onToast(resData.replayed ? 'Pembayaran transfer sudah tercatat.' : 'Pembayaran transfer tersimpan.', 'success');
        if (onSaved) { try { onSaved(resData); } catch (_cbErr) {} }
        sheet.close();
        openTransferShareModal({ result: resData, bank: bankSnap, transactionNumber: tx.transaction_number, totalTxAmount: txTotal, amount, baristaName, onToast });
      } catch (_err) {
        alertBox.textContent = 'Koneksi terputus saat menyimpan. Tekan "Simpan Bayar" lagi untuk mengulang (tidak akan tercatat ganda).';
        alertBox.hidden = false;
      } finally {
        if (sheet.isConnected()) setBusy(false);
      }
    });

    loadBanks(false);
  }

  function openManageAccountsModal(opts) {
    const o = opts || {};
    const client = o.client;
    const isSuperAdmin = Boolean(o.isSuperAdmin);
    const onToast = typeof o.onToast === 'function' ? o.onToast : null;
    const onChanged = typeof o.onChanged === 'function' ? o.onChanged : null;
    if (!client) return;

    let rows = [];
    let busy = false;
    let confirmDeleteId = null;
    let loadSeq = 0;

    const sheet = openSheet('Kelola Rekening Owner', []);
    const listAlert = H.el('div', { className: 'tf-alert', role: 'alert', hidden: true });

    function notifyChanged() {
      clearCache();
      if (onChanged) { try { onChanged(); } catch (_e) {} }
    }
    function activeCount() { return rows.filter((r) => r.is_active === true).length; }

    function renderForm(existing) {
      const isEdit = Boolean(existing);
      const canActivate = isEdit ? (existing.is_active === true || activeCount() < MAX_ACTIVE_ACCOUNTS) : (activeCount() < MAX_ACTIVE_ACCOUNTS);
      sheet.setTitle(isEdit ? 'Edit Rekening' : 'Tambah Rekening Baru');

      const alertBox = H.el('div', { className: 'tf-alert', role: 'alert', hidden: true });
      const bankInput = H.el('input', { id: 'tfFormBank', className: 'tf-input', type: 'text', placeholder: 'Contoh: BRI, Mandiri, BCA', value: isEdit ? String(existing.bank_name || '') : '' });
      bankInput.maxLength = 40;
      const bankErr = H.el('div', { className: 'tf-field-err', hidden: true });

      const numInput = H.el('input', { id: 'tfFormNum', className: 'tf-input', type: 'text', placeholder: 'Hanya angka (boleh spasi)', value: isEdit ? cleanAccountNumber(existing.account_number) : '' });
      numInput.maxLength = 40;
      numInput.setAttribute('inputmode', 'numeric');
      const numErr = H.el('div', { className: 'tf-field-err', hidden: true });

      const holderInput = H.el('input', { id: 'tfFormHolder', className: 'tf-input', type: 'text', placeholder: 'Contoh: SYAHFRY', value: isEdit ? String(existing.account_holder || '') : '' });
      holderInput.maxLength = 80;
      const holderErr = H.el('div', { className: 'tf-field-err', hidden: true });

      const orderInput = H.el('input', { id: 'tfFormOrder', className: 'tf-input', type: 'number', value: isEdit ? String(existing.sort_order || 1) : String(Math.min(99, rows.length + 1)) });
      orderInput.min = '1'; orderInput.max = '99';
      const orderErr = H.el('div', { className: 'tf-field-err', hidden: true });

      const activeChk = H.el('input', { type: 'checkbox', checked: isEdit ? Boolean(existing.is_active) : canActivate, disabled: !canActivate });
      const saveBtn = H.el('button', { type: 'button', className: 'tf-btn is-primary', text: isEdit ? 'Simpan Perubahan' : 'Simpan Rekening' });
      const backBtn = H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Kembali ke Daftar', onClick: () => { if (!busy) renderList(); } });

      function clearErrs() { alertBox.hidden = true; bankErr.hidden = true; numErr.hidden = true; holderErr.hidden = true; orderErr.hidden = true; }
      [bankInput, numInput, holderInput, orderInput].forEach((el) => el.addEventListener('input', clearErrs));

      saveBtn.addEventListener('click', async () => {
        if (busy) return;
        clearErrs();
        const bName = String(bankInput.value || '').trim();
        const aNum = cleanAccountNumber(numInput.value);
        const aHolder = String(holderInput.value || '').trim();
        const sOrderRaw = String(orderInput.value || '').trim();
        const sOrder = Number(sOrderRaw);
        let hasErr = false;
        if (bName.length < 2 || bName.length > 40) { bankErr.textContent = 'Nama bank wajib 2–40 karakter.'; bankErr.hidden = false; hasErr = true; }
        if (!/^[0-9]{6,30}$/.test(aNum)) { numErr.textContent = 'Nomor rekening harus 6–30 digit angka.'; numErr.hidden = false; hasErr = true; }
        if (aHolder.length < 2 || aHolder.length > 80) { holderErr.textContent = 'Atas nama wajib 2–80 karakter.'; holderErr.hidden = false; hasErr = true; }
        if (sOrderRaw === '' || !Number.isInteger(sOrder) || sOrder < 1 || sOrder > 99) { orderErr.textContent = 'Urutan harus angka bulat 1–99.'; orderErr.hidden = false; hasErr = true; }
        if (hasErr) return;

        busy = true; sheet.setLocked(true); saveBtn.disabled = true; backBtn.disabled = true; saveBtn.textContent = 'Menyimpan...';
        const payload = { bank_name: bName, account_number: aNum, account_holder: aHolder, sort_order: sOrder, is_active: Boolean(activeChk.checked) };
        try {
          const res = isEdit
            ? await client.from('bank_accounts').update(payload).eq('id', existing.id)
            : await client.from('bank_accounts').insert(payload);
          if (res.error) { alertBox.textContent = readableError(res.error, 'Gagal menyimpan rekening.'); alertBox.hidden = false; return; }
          notifyChanged();
          if (onToast) onToast(isEdit ? 'Rekening diperbarui.' : 'Rekening ditambahkan.', 'success');
          busy = false; sheet.setLocked(false);
          await loadList();
        } catch (_err) {
          alertBox.textContent = 'Koneksi terputus saat menyimpan. Coba lagi.';
          alertBox.hidden = false;
        } finally {
          busy = false;
          if (sheet.isConnected()) {
            sheet.setLocked(false); saveBtn.disabled = false; backBtn.disabled = false;
            saveBtn.textContent = isEdit ? 'Simpan Perubahan' : 'Simpan Rekening';
          }
        }
      });

      sheet.bodyEl.replaceChildren(
        alertBox,
        H.el('div', null, [H.el('label', { for: 'tfFormBank', className: 'tf-label', text: 'Nama Bank' }), bankInput, bankErr]),
        H.el('div', null, [H.el('label', { for: 'tfFormNum', className: 'tf-label', text: 'Nomor Rekening' }), numInput, H.el('div', { className: 'tf-hint', style: { marginTop: '3px' }, text: 'Disimpan sebagai teks angka bersih agar angka 0 di depan tidak hilang.' }), numErr]),
        H.el('div', null, [H.el('label', { for: 'tfFormHolder', className: 'tf-label', text: 'Atas Nama' }), holderInput, holderErr]),
        H.el('div', null, [H.el('label', { for: 'tfFormOrder', className: 'tf-label', text: 'Urutan Tampil (1–99)' }), orderInput, orderErr]),
        H.el('label', { className: 'tf-check-row' }, [activeChk, H.el('span', { text: 'Tampilkan aktif ke barista (maks. ' + MAX_ACTIVE_ACCOUNTS + ' aktif)' })]),
        !canActivate ? H.el('div', { className: 'tf-box is-warn tf-hint', text: 'Slot aktif penuh (3/3). Simpan sebagai nonaktif atau nonaktifkan salah satu dulu.' }) : null,
        saveBtn,
        backBtn
      );
    }

    async function toggleActive(row) {
      if (busy) return;
      listAlert.hidden = true;
      const nextVal = !row.is_active;
      if (nextVal && activeCount() >= MAX_ACTIVE_ACCOUNTS) {
        listAlert.textContent = 'Maksimal 3 rekening aktif. Nonaktifkan salah satu terlebih dahulu.';
        listAlert.hidden = false;
        return;
      }
      busy = true; sheet.setLocked(true);
      try {
        const { error } = await client.from('bank_accounts').update({ is_active: nextVal }).eq('id', row.id);
        if (error) { listAlert.textContent = readableError(error, 'Gagal mengubah status rekening.'); listAlert.hidden = false; return; }
        notifyChanged();
        if (onToast) onToast(nextVal ? 'Rekening diaktifkan.' : 'Rekening dinonaktifkan.', 'success');
        busy = false; sheet.setLocked(false);
        await loadList();
      } catch (_err) {
        listAlert.textContent = 'Koneksi terputus saat mengubah status.'; listAlert.hidden = false;
      } finally {
        busy = false;
        if (sheet.isConnected()) sheet.setLocked(false);
      }
    }

    async function deleteRow(row) {
      if (busy) return;
      listAlert.hidden = true;
      busy = true; sheet.setLocked(true);
      try {
        const { error } = await client.from('bank_accounts').delete().eq('id', row.id);
        if (error) { listAlert.textContent = readableError(error, 'Gagal menghapus rekening.'); listAlert.hidden = false; return; }
        confirmDeleteId = null;
        notifyChanged();
        if (onToast) onToast('Rekening dihapus.', 'success');
        busy = false; sheet.setLocked(false);
        await loadList();
      } catch (_err) {
        listAlert.textContent = 'Koneksi terputus saat menghapus.'; listAlert.hidden = false;
      } finally {
        busy = false;
        if (sheet.isConnected()) sheet.setLocked(false);
      }
    }

    function renderList() {
      sheet.setTitle('Kelola Rekening Owner');
      const count = activeCount();
      const children = [
        listAlert,
        H.el('div', { className: 'tf-sec-head' }, [
          H.el('span', { className: 'tf-badge is-slot', text: 'Aktif: ' + count + ' / ' + MAX_ACTIVE_ACCOUNTS + ' rekening' }),
          H.el('button', { type: 'button', className: 'tf-mini-btn is-compact', text: 'Muat Ulang', onClick: () => { if (!busy) loadList(); } })
        ])
      ];
      if (!isSuperAdmin) {
        children.push(H.el('div', { className: 'tf-box is-warn tf-hint', text: 'Hanya Super Admin (CEO) yang dapat menambah atau mengubah rekening.' }));
      }
      if (rows.length === 0) {
        children.push(H.el('div', { className: 'tf-box tf-hint', text: 'Belum ada rekening terdaftar.' }));
      } else {
        children.push(H.el('div', { className: 'tf-bank-list' }, rows.map((r) => {
          const bankLabel = buildBankLabel(r.bank_name);
          const isDelConfirm = confirmDeleteId === r.id;
          return H.el('div', { className: 'tf-bank-card' + (r.is_active ? '' : ' is-inactive') }, [
            H.el('div', { className: 'tf-sec-head' }, [
              H.el('span', { className: 'tf-bank-name', text: bankLabel }),
              H.el('span', { className: 'tf-badge ' + (r.is_active ? 'is-active' : 'is-inactive'), text: r.is_active ? 'Aktif' : 'Nonaktif' })
            ]),
            H.el('div', { className: 'tf-bank-num', text: formatAccountNumber(r.account_number) }),
            H.el('div', { className: 'tf-bank-holder', text: 'a.n. ' + String(r.account_holder || '') + ' · Urutan #' + String(r.sort_order || 1) }),
            isSuperAdmin ? H.el('div', { className: 'tf-bank-actions' }, [
              H.el('button', { type: 'button', className: 'tf-mini-btn', text: 'Edit', onClick: () => { listAlert.hidden = true; renderForm(r); } }),
              H.el('button', { type: 'button', className: 'tf-mini-btn', text: r.is_active ? 'Nonaktifkan' : 'Aktifkan', disabled: !r.is_active && count >= MAX_ACTIVE_ACCOUNTS, onClick: () => toggleActive(r) }),
              H.el('button', { type: 'button', className: 'tf-mini-btn is-danger is-compact', text: 'Hapus', onClick: () => { confirmDeleteId = r.id; renderList(); } })
            ]) : null,
            isSuperAdmin && isDelConfirm ? H.el('div', { className: 'tf-confirm-bar' }, [
              H.el('span', { text: 'Hapus permanen ' + bankLabel + ' (' + maskAccountLast4(r.account_number) + ')? Riwayat nota lama tidak terpengaruh.' }),
              H.el('div', { className: 'tf-btn-row' }, [
                H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Batal', onClick: () => { confirmDeleteId = null; renderList(); } }),
                H.el('button', { type: 'button', className: 'tf-btn is-danger', text: 'Ya, Hapus', onClick: () => deleteRow(r) })
              ])
            ]) : null
          ]);
        })));
      }
      if (isSuperAdmin) children.push(H.el('button', { type: 'button', className: 'tf-btn is-primary', text: '+ Tambah Rekening', onClick: () => { listAlert.hidden = true; renderForm(null); } }));
      children.push(H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Tutup', onClick: () => sheet.close() }));
      sheet.bodyEl.replaceChildren(...children);
    }

    async function loadList() {
      const seq = ++loadSeq;
      listAlert.hidden = true;
      sheet.bodyEl.replaceChildren(H.el('div', { className: 'tf-box tf-hint', text: 'Memuat daftar rekening...' }));
      const res = isSuperAdmin ? await fetchAllAccounts(client) : await fetchActiveAccounts(client, true);
      if (seq !== loadSeq || !sheet.isConnected()) return;
      if (!res.ok) {
        sheet.bodyEl.replaceChildren(
          H.el('div', { className: 'tf-alert', text: readableError(res.error, 'Gagal memuat daftar rekening.') }),
          H.el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Coba lagi', onClick: loadList })
        );
        return;
      }
      rows = res.accounts;
      renderList();
    }

    loadList();
  }

  global.BKTransfer = {
    MAX_ACTIVE_ACCOUNTS,
    clearCache,
    fetchActiveAccounts,
    cleanAccountNumber,
    formatAccountNumber,
    maskAccountLast4,
    buildTransferNote,
    buildTransferWaMessage,
    openShowAccountOverlay,
    openAccountsViewer,
    openTransferModal,
    openTransferShareModal,
    openManageAccountsModal
  };
})(window);
