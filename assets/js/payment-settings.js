(function (global) {
  'use strict';

  const TABLE = 'payment_settings';
  const COLUMNS = 'id, qris_static_payload, qris_merchant_name, qris_merchant_city, owner_wa_number, updated_at';
  const CACHE_TTL_MS = 60000;

  let cache = { ts: 0, settings: null };
  let inFlight = null;
  let fetchSeq = 0;

  function el(tag, attrs, children) {
    const node = global.document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        const v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'className') {
          node.className = String(v);
        } else if (k === 'text') {
          node.textContent = String(v);
        } else if (k === 'style' && typeof v === 'object') {
          Object.keys(v).forEach((sk) => {
            node.style[sk] = v[sk];
          });
        } else if (k === 'onClick' && typeof v === 'function') {
          node.addEventListener('click', v);
        } else if (k === 'disabled' || k === 'hidden' || k === 'readOnly' || k === 'checked') {
          node[k] = Boolean(v);
        } else {
          node.setAttribute(k, String(v));
        }
      });
    }
    if (Array.isArray(children)) {
      children.forEach((c) => {
        if (c !== null && c !== undefined && c !== false) {
          node.appendChild(typeof c === 'string' ? global.document.createTextNode(c) : c);
        }
      });
    }
    return node;
  }

  function formatRupiah(val) {
    const n = Math.trunc(Number(val) || 0);
    return 'Rp' + new Intl.NumberFormat('id-ID').format(n);
  }

  function formatUpdatedAt(iso) {
    if (!iso) return '-';
    if (global.BKQrisWa && typeof global.BKQrisWa.formatWaktuWib === 'function') {
      return global.BKQrisWa.formatWaktuWib(iso);
    }
    return String(iso);
  }

  function readableError(err, fallback) {
    const code = err && err.code ? String(err.code) : '';
    const msg = err && err.message ? String(err.message) : '';
    if (code === '42P01' || /relation .*payment_settings.* does not exist/i.test(msg)) {
      return 'Tabel payment_settings belum ada di Supabase. Jalankan SQL Tahap 1 terlebih dahulu.';
    }
    if (code === '42501' || /permission denied|row-level security/i.test(msg)) {
      return 'Akses ditolak. Hanya Super Admin (CEO) yang dapat mengubah pengaturan ini.';
    }
    if (msg.indexOf('INVALID_QRIS:') === 0 || msg.indexOf('INVALID_INPUT:') === 0) {
      return msg.replace(/^[A-Z_]+:\s*/, '');
    }
    if (/failed to fetch|networkerror|load failed/i.test(msg)) {
      return 'Koneksi terputus saat menghubungi server. Periksa jaringan lalu coba lagi.';
    }
    return msg || fallback || 'Terjadi kesalahan saat memproses pengaturan.';
  }

  function applyToRuntime(row) {
    if (!row) return;
    if (row.qris_static_payload && global.BKQris && typeof global.BKQris.setStaticQris === 'function') {
      global.BKQris.setStaticQris(row.qris_static_payload);
    }
    if (row.owner_wa_number && global.BKQrisWa && typeof global.BKQrisWa.setOwnerWaNumber === 'function') {
      global.BKQrisWa.setOwnerWaNumber(row.owner_wa_number);
    }
  }

  function clearCache() {
    cache = { ts: 0, settings: null };
  }

  function getCached() {
    return cache.settings;
  }

  async function fetchSettings(client, forceRefresh) {
    if (!client || typeof client.from !== 'function') {
      return { ok: false, usedCache: Boolean(cache.settings), settings: cache.settings, error: 'Koneksi Supabase belum siap.' };
    }
    const now = Date.now();
    if (!forceRefresh && cache.settings && (now - cache.ts) < CACHE_TTL_MS) {
      applyToRuntime(cache.settings);
      return { ok: true, usedCache: true, settings: cache.settings };
    }
    if (!forceRefresh && inFlight) {
      return inFlight;
    }

    const mySeq = ++fetchSeq;
    const task = (async () => {
      try {
        const { data, error } = await client
          .from(TABLE)
          .select(COLUMNS)
          .eq('id', 1)
          .maybeSingle();

        if (error) {
          return {
            ok: false,
            usedCache: Boolean(cache.settings),
            settings: cache.settings,
            error: readableError(error, 'Gagal memuat pengaturan QRIS & WA owner.')
          };
        }
        if (!data) {
          return {
            ok: false,
            usedCache: Boolean(cache.settings),
            settings: cache.settings,
            error: 'Data pengaturan (id=1) belum diisi di tabel payment_settings.'
          };
        }
        if (mySeq === fetchSeq) {
          cache = { ts: Date.now(), settings: data };
          applyToRuntime(data);
        }
        return { ok: true, usedCache: false, settings: data };
      } catch (err) {
        return {
          ok: false,
          usedCache: Boolean(cache.settings),
          settings: cache.settings,
          error: readableError(err, 'Koneksi terputus saat memuat pengaturan.')
        };
      } finally {
        if (inFlight === task) inFlight = null;
      }
    })();

    if (!forceRefresh) inFlight = task;
    return task;
  }

  function ensureLoaded(client) {
    return fetchSettings(client, false);
  }

  async function saveSettings(client, input) {
    if (!client || typeof client.from !== 'function') {
      return { ok: false, error: 'Koneksi Supabase belum siap.' };
    }
    if (!global.BKQris || typeof global.BKQris.validateAndNormalizeStaticQris !== 'function') {
      return { ok: false, error: 'Modul QRIS belum termuat. Muat ulang halaman.' };
    }
    if (!global.BKQrisWa || typeof global.BKQrisWa.normalizeWaNumber !== 'function') {
      return { ok: false, error: 'Modul WA belum termuat. Muat ulang halaman.' };
    }

    const qRes = global.BKQris.validateAndNormalizeStaticQris(input && input.qrisStaticPayload);
    if (!qRes.ok) {
      return { ok: false, field: 'qris', error: qRes.error };
    }
    const waNorm = global.BKQrisWa.normalizeWaNumber(input && input.ownerWaNumber);
    if (!waNorm) {
      return { ok: false, field: 'wa', error: 'Nomor WA owner harus format Indonesia 08... atau 628... (10-15 digit).' };
    }

    try {
      const { data, error } = await client
        .from(TABLE)
        .upsert(
          {
            id: 1,
            qris_static_payload: qRes.payload,
            owner_wa_number: waNorm
          },
          { onConflict: 'id' }
        )
        .select(COLUMNS)
        .single();

      if (error) {
        return { ok: false, error: readableError(error, 'Gagal menyimpan pengaturan QRIS & WA owner.') };
      }

      fetchSeq += 1;
      cache = { ts: Date.now(), settings: data };
      applyToRuntime(data);
      return { ok: true, settings: data, normalizedQris: qRes };
    } catch (err) {
      return { ok: false, error: readableError(err, 'Koneksi terputus saat menyimpan pengaturan.') };
    }
  }

  function renderSettingsTab(container, opts) {
    const o = opts || {};
    const client = o.client;
    const isSuperAdmin = Boolean(o.isSuperAdmin);
    const onToast = typeof o.onToast === 'function' ? o.onToast : null;
    const onClose = typeof o.onClose === 'function' ? o.onClose : null;
    const isActiveTab = typeof o.isActiveTab === 'function' ? o.isActiveTab : () => true;

    let loadSeq = 0;
    let busy = false;
    let currentSettings = null;
    let previewVisible = false;

    function buildKv(label, value, color) {
      const valStyle = color ? { color: color } : null;
      return el('div', { className: 'tf-kv' }, [
        el('span', { className: 'tf-kv-label', text: label }),
        el('span', { className: 'tf-kv-val', style: valStyle, text: value || '-' })
      ]);
    }

    function renderQrTestCanvas(targetWrap, staticPayload) {
      targetWrap.replaceChildren();
      try {
        const sampleAmt = 10000;
        const dyn = global.BKQris.buildDynamicQris(sampleAmt, staticPayload);
        const canvas = el('canvas', {
          style: { display: 'block', margin: '0 auto', borderRadius: '8px', background: '#FFFFFF' }
        });
        global.BKQris.renderQrToCanvas(canvas, dyn, 210);
        targetWrap.appendChild(
          el('div', { className: 'tf-box', style: { textAlign: 'center', marginTop: '8px' } }, [
            el('div', { className: 'tf-sec-title', style: { marginBottom: '6px' }, text: 'Contoh QR Uji Nominal Rp10.000' }),
            canvas,
            el('div', {
              className: 'tf-hint',
              style: { marginTop: '6px' },
              text: 'Coba arahkan kamera m-banking/e-wallet lain (jangan dibayar) untuk memastikan nama merchant & nominal Rp10.000 terbaca.'
            })
          ])
        );
      } catch (err) {
        targetWrap.appendChild(el('div', { className: 'tf-alert', text: err.message || 'Gagal membuat pratinjau QR.' }));
      }
    }

    function renderReadOnly(row) {
      const info = global.BKQris && typeof global.BKQris.getMerchantInfo === 'function'
        ? global.BKQris.getMerchantInfo(row.qris_static_payload)
        : null;
      const qrTestWrap = el('div');

      const testBtn = el('button', {
        type: 'button',
        className: 'tf-btn is-soft',
        style: { minHeight: '44px' },
        text: 'Uji Tampil QR (Rp10.000)',
        onClick: () => {
          previewVisible = !previewVisible;
          if (previewVisible) {
            testBtn.textContent = 'Sembunyikan Pratinjau QR';
            renderQrTestCanvas(qrTestWrap, row.qris_static_payload);
          } else {
            testBtn.textContent = 'Uji Tampil QR (Rp10.000)';
            qrTestWrap.replaceChildren();
          }
        }
      });

      const nodes = [
        el('div', { className: 'tf-sec-head' }, [
          el('span', { className: 'tf-badge is-active', text: 'QRIS & WA Aktif' }),
          el('button', { type: 'button', className: 'tf-mini-btn is-compact', text: 'Muat Ulang', onClick: () => loadData(true) })
        ]),
        el('div', { className: 'tf-box is-warn tf-hint', text: 'Hanya Super Admin (CEO) yang dapat mengubah QRIS & nomor WA owner.' }),
        el('div', { className: 'tf-box' }, [
          buildKv('Merchant', row.qris_merchant_name || (info && info.merchantName) || '-'),
          buildKv('Kota', row.qris_merchant_city || (info && info.merchantCity) || '-'),
          buildKv('Penerbit', (info && info.acquirer) || '-'),
          buildKv('WA Owner', '+' + String(row.owner_wa_number || '-')),
          buildKv('Diperbarui', formatUpdatedAt(row.updated_at))
        ]),
        testBtn,
        qrTestWrap
      ];
      if (onClose) {
        nodes.push(el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Tutup', onClick: onClose }));
      }
      container.replaceChildren(...nodes);
    }

    function renderForm(row) {
      previewVisible = false;
      const alertBox = el('div', { className: 'tf-alert', role: 'alert', hidden: true });
      const okBox = el('div', { className: 'tf-box is-success', hidden: true });

      const qrisInput = el('textarea', {
        id: 'psQrisInput',
        className: 'tf-input',
        rows: '4',
        maxlength: '512',
        autocapitalize: 'off',
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder: 'Tempel string QRIS statis/dinamis (diawali 000201...)',
        style: {
          width: '100%',
          fontFamily: 'monospace',
          fontSize: '12px',
          lineHeight: '1.4',
          wordBreak: 'break-all',
          resize: 'vertical'
        }
      });
      qrisInput.value = String(row.qris_static_payload || '');

      const qrisErr = el('div', { className: 'tf-field-err', hidden: true });
      const qrisPreviewBox = el('div');
      const qrTestWrap = el('div');

      const waInput = el('input', {
        id: 'psWaInput',
        className: 'tf-input',
        type: 'tel',
        inputmode: 'tel',
        maxlength: '20',
        autocomplete: 'off',
        placeholder: 'Contoh: 082274353131 atau 6282274353131',
        value: String(row.owner_wa_number || '')
      });
      const waErr = el('div', { className: 'tf-field-err', hidden: true });
      const waHint = el('div', { className: 'tf-hint', style: { marginTop: '4px' } });

      const testQrBtn = el('button', {
        type: 'button',
        className: 'tf-btn is-soft',
        style: { minHeight: '44px' },
        text: 'Uji Pratinjau QR (Rp10.000)'
      });

      const saveBtn = el('button', {
        type: 'button',
        className: 'tf-btn is-primary',
        style: { minHeight: '44px' },
        text: 'Simpan Pengaturan QRIS & WA'
      });

      const refreshBtn = el('button', {
        type: 'button',
        className: 'tf-mini-btn is-compact',
        text: 'Muat Ulang',
        onClick: () => { if (!busy) loadData(true); }
      });

      const metaBox = el('div', {
        className: 'tf-hint',
        text: 'Terakhir diperbarui: ' + formatUpdatedAt(row.updated_at)
      });

      let latestQRes = null;
      let latestWaNorm = '';

      function syncValidation() {
        latestQRes = global.BKQris && typeof global.BKQris.validateAndNormalizeStaticQris === 'function'
          ? global.BKQris.validateAndNormalizeStaticQris(qrisInput.value)
          : { ok: false, error: 'Modul QRIS belum termuat.' };

        qrisPreviewBox.replaceChildren();
        if (latestQRes.ok) {
          qrisErr.hidden = true;
          const infoRows = [
            buildKv('Merchant', latestQRes.merchantName || '-'),
            buildKv('Kota', latestQRes.merchantCity || '-'),
            buildKv('Penerbit', latestQRes.acquirer || '-'),
            buildKv('CRC16 Statis', latestQRes.crc, '#047857')
          ];
          qrisPreviewBox.appendChild(el('div', { className: 'tf-box', style: { marginTop: '6px' } }, infoRows));
          if (latestQRes.wasDynamic) {
            const amtNote = latestQRes.removedAmount
              ? ' (nominal lama ' + formatRupiah(latestQRes.removedAmount) + ')'
              : '';
            qrisPreviewBox.appendChild(
              el('div', {
                className: 'tf-box is-info tf-hint',
                style: { marginTop: '6px' },
                text: 'QRIS dinamis terdeteksi' + amtNote + '. Saat disimpan, otomatis diubah ke QRIS statis bersih (CRC16: ' + latestQRes.crc + ').'
              })
            );
          }
          testQrBtn.disabled = busy;
          if (previewVisible) {
            renderQrTestCanvas(qrTestWrap, latestQRes.payload);
          }
        } else {
          qrisErr.textContent = latestQRes.error;
          qrisErr.hidden = false;
          testQrBtn.disabled = true;
          if (previewVisible) {
            previewVisible = false;
            testQrBtn.textContent = 'Uji Pratinjau QR (Rp10.000)';
            qrTestWrap.replaceChildren();
          }
        }

        latestWaNorm = global.BKQrisWa && typeof global.BKQrisWa.normalizeWaNumber === 'function'
          ? global.BKQrisWa.normalizeWaNumber(waInput.value)
          : '';
        if (latestWaNorm) {
          waErr.hidden = true;
          waHint.textContent = 'Disimpan sebagai: +' + latestWaNorm;
        } else {
          waErr.textContent = 'Nomor WA harus format Indonesia (contoh 082274353131 atau 6282274353131).';
          waErr.hidden = false;
          waHint.textContent = '';
        }

        saveBtn.disabled = busy || !latestQRes.ok || !latestWaNorm;
      }

      testQrBtn.addEventListener('click', () => {
        if (!latestQRes || !latestQRes.ok) return;
        previewVisible = !previewVisible;
        if (previewVisible) {
          testQrBtn.textContent = 'Sembunyikan Pratinjau QR';
          renderQrTestCanvas(qrTestWrap, latestQRes.payload);
        } else {
          testQrBtn.textContent = 'Uji Pratinjau QR (Rp10.000)';
          qrTestWrap.replaceChildren();
        }
      });

      qrisInput.addEventListener('input', () => { alertBox.hidden = true; okBox.hidden = true; syncValidation(); });
      waInput.addEventListener('input', () => { alertBox.hidden = true; okBox.hidden = true; syncValidation(); });

      saveBtn.addEventListener('click', async () => {
        if (busy) return;
        syncValidation();
        if (!latestQRes || !latestQRes.ok || !latestWaNorm) return;

        busy = true;
        alertBox.hidden = true;
        okBox.hidden = true;
        qrisInput.disabled = true;
        waInput.disabled = true;
        testQrBtn.disabled = true;
        refreshBtn.disabled = true;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Menyimpan...';

        try {
          const res = await saveSettings(client, {
            qrisStaticPayload: qrisInput.value,
            ownerWaNumber: waInput.value
          });
          if (!res.ok) {
            alertBox.textContent = res.error || 'Gagal menyimpan pengaturan.';
            alertBox.hidden = false;
            return;
          }
          currentSettings = res.settings;
          qrisInput.value = String(res.settings.qris_static_payload || '');
          waInput.value = String(res.settings.owner_wa_number || '');
          metaBox.textContent = 'Terakhir diperbarui: ' + formatUpdatedAt(res.settings.updated_at);
          okBox.textContent = 'Pengaturan QRIS & WA Owner tersimpan dan langsung aktif.';
          okBox.hidden = false;
          if (onToast) onToast('QRIS & WA Owner berhasil diperbarui.', 'success');
        } finally {
          busy = false;
          if (container.isConnected && isActiveTab()) {
            qrisInput.disabled = false;
            waInput.disabled = false;
            refreshBtn.disabled = false;
            saveBtn.textContent = 'Simpan Pengaturan QRIS & WA';
            syncValidation();
          }
        }
      });

      const nodes = [
        el('div', { className: 'tf-sec-head' }, [
          el('span', { className: 'tf-badge is-active', text: 'QRIS Statis Toko' }),
          refreshBtn
        ]),
        el('div', { className: 'tf-box is-info tf-hint', text: 'Saat ganti ke Livin\' Merchant atau bank lain, tempel string QRIS (000201...) di bawah lalu tekan Simpan. Nominal lama pada QRIS dinamis akan dibersihkan otomatis.' }),
        alertBox,
        okBox,
        el('div', null, [
          el('label', { for: 'psQrisInput', className: 'tf-sec-title', style: { display: 'block', marginBottom: '5px' }, text: '1. String Payload QRIS' }),
          qrisInput,
          qrisErr,
          qrisPreviewBox
        ]),
        testQrBtn,
        qrTestWrap,
        el('div', null, [
          el('label', { for: 'psWaInput', className: 'tf-sec-title', style: { display: 'block', marginBottom: '5px' }, text: '2. Nomor WA Owner (Penerima Bukti)' }),
          waInput,
          waErr,
          waHint
        ]),
        metaBox,
        saveBtn
      ];
      if (onClose) {
        nodes.push(el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Tutup', onClick: onClose }));
      }
      container.replaceChildren(...nodes);
      syncValidation();
    }

    async function loadData(force) {
      const mySeq = ++loadSeq;
      container.replaceChildren(el('div', { className: 'tf-box tf-hint', text: 'Memuat pengaturan QRIS & WA owner...' }));
      const res = await fetchSettings(client, force);
      if (mySeq !== loadSeq || !container.isConnected || !isActiveTab()) return;
      if (!res.ok && !res.settings) {
        const nodes = [
          el('div', { className: 'tf-alert', role: 'alert', text: res.error || 'Gagal memuat pengaturan QRIS & WA owner.' }),
          el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Coba lagi', onClick: () => loadData(true) })
        ];
        if (onClose) {
          nodes.push(el('button', { type: 'button', className: 'tf-btn is-outline', text: 'Tutup', onClick: onClose }));
        }
        container.replaceChildren(...nodes);
        return;
      }
      currentSettings = res.settings;
      if (isSuperAdmin) {
        renderForm(currentSettings);
      } else {
        renderReadOnly(currentSettings);
      }
    }

    loadData(true);
  }

  global.BKPaymentSettings = {
    clearCache,
    getCached,
    fetchSettings,
    ensureLoaded,
    saveSettings,
    renderSettingsTab
  };
})(window);
