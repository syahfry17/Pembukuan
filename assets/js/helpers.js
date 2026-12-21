(function (global) {
  'use strict';

  const WIB_TZ = 'Asia/Jakarta';
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  const idrFormatter = new Intl.NumberFormat('id-ID', {
    maximumFractionDigits: 0
  });

  const wibDatePartsFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: WIB_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const wibDateLabelFormatter = new Intl.DateTimeFormat('id-ID', {
    timeZone: WIB_TZ,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });

  const wibTimeFormatter = new Intl.DateTimeFormat('id-ID', {
    timeZone: WIB_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  const wibDateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
    timeZone: WIB_TZ,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  function formatRupiah(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 'Rp0';
    const rounded = Math.round(n);
    const abs = Math.abs(rounded);
    return (rounded < 0 ? '-Rp' : 'Rp') + idrFormatter.format(abs);
  }

  function formatRupiahInput(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return '';
    return idrFormatter.format(Math.round(n));
  }

  // Membedakan kolom kosong dari angka nol; menolak negatif/desimal ngawur
  function parseRupiahInput(raw, minValue, maxValue) {
    const min = minValue === undefined ? 0 : minValue;
    const max = maxValue === undefined ? 100000000 : maxValue;
    const cleaned = String(raw === null || raw === undefined ? '' : raw)
      .trim()
      .replace(/^rp\s*/i, '')
      .replace(/\s+/g, '');

    if (cleaned === '') {
      return { valid: false, empty: true, value: null, error: 'Wajib diisi.' };
    }

    const isPlainDigits = /^\d+$/.test(cleaned);
    const isGroupedIdr = /^\d{1,3}(\.\d{3})+$/.test(cleaned);

    if (!isPlainDigits && !isGroupedIdr) {
      return {
        valid: false,
        empty: false,
        value: null,
        error: 'Masukkan angka rupiah bulat (contoh: 20000 atau 20.000).'
      };
    }

    const numeric = Number(cleaned.replace(/\./g, ''));
    if (!Number.isSafeInteger(numeric)) {
      return { valid: false, empty: false, value: null, error: 'Nominal terlalu besar.' };
    }
    if (numeric < min) {
      return {
        valid: false,
        empty: false,
        value: null,
        error: min === 1 ? 'Nominal harus lebih dari Rp0.' : 'Nominal minimal ' + formatRupiah(min) + '.'
      };
    }
    if (numeric > max) {
      return {
        valid: false,
        empty: false,
        value: null,
        error: 'Nominal maksimal ' + formatRupiah(max) + '.'
      };
    }

    return { valid: true, empty: false, value: numeric, error: '' };
  }

  function parseQtyInput(raw) {
    const cleaned = String(raw === null || raw === undefined ? '' : raw).trim();
    if (cleaned === '') {
      return { valid: false, empty: true, value: null, error: 'Jumlah wajib diisi.' };
    }
    if (!/^\d+$/.test(cleaned)) {
      return { valid: false, empty: false, value: null, error: 'Harus bilangan bulat positif.' };
    }
    const numeric = Number(cleaned);
    if (!Number.isSafeInteger(numeric) || numeric < 1 || numeric > 10000) {
      return { valid: false, empty: false, value: null, error: 'Jumlah antara 1–10.000.' };
    }
    return { valid: true, empty: false, value: numeric, error: '' };
  }

  function todayWib() {
    return wibDatePartsFormatter.format(new Date());
  }

  function isValidDateStr(dateStr) {
    if (!DATE_RE.test(String(dateStr || ''))) return false;
    const parts = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return (
      dt.getUTCFullYear() === parts[0] &&
      dt.getUTCMonth() === parts[1] - 1 &&
      dt.getUTCDate() === parts[2]
    );
  }

  function shiftDateStr(dateStr, deltaDays) {
    if (!isValidDateStr(dateStr)) return todayWib();
    const parts = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  // Rentang [awal_hari_wib, awal_hari_berikutnya_wib) dalam +07:00
  function wibDayBounds(dateStr) {
    const safe = isValidDateStr(dateStr) ? dateStr : todayWib();
    return {
      date: safe,
      start: safe + 'T00:00:00+07:00',
      end: shiftDateStr(safe, 1) + 'T00:00:00+07:00'
    };
  }

  function formatDateLabelWib(dateStr) {
    if (!isValidDateStr(dateStr)) return '-';
    const dt = new Date(dateStr + 'T12:00:00+07:00');
    return wibDateLabelFormatter.format(dt);
  }

  function formatTimeWib(isoString) {
    if (!isoString) return '-';
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return '-';
    return wibTimeFormatter.format(dt).replace('.', ':') + ' WIB';
  }

  function formatDateTimeWib(isoString) {
    if (!isoString) return '-';
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return '-';
    return wibDateTimeFormatter.format(dt).replace('.', ':') + ' WIB';
  }

  function sanitizeSearchTerm(raw) {
    // Hapus delimiter PostgREST .or() dan wildcard LIKE agar aman dari filter injection
    return String(raw || '')
      .replace(/[\u0000-\u001f",()*%_\\]/g, '')
      .trim()
      .slice(0, 60);
  }

  function generateUuid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      global.crypto.getRandomValues(bytes);
    } else {
      throw new Error('Browser tidak mendukung pembuatan UUID aman.');
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return (
      hex.slice(0, 8) + '-' +
      hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' +
      hex.slice(16, 20) + '-' +
      hex.slice(20)
    );
  }

  // Builder DOM aman (selalu textContent, tanpa innerHTML)
  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props && typeof props === 'object') {
      Object.keys(props).forEach((key) => {
        const val = props[key];
        if (val === undefined || val === null || val === false) return;
        if (key === 'className') {
          node.className = String(val);
        } else if (key === 'text') {
          node.textContent = String(val);
        } else if (key === 'dataset' && typeof val === 'object') {
          Object.keys(val).forEach((dk) => {
            node.dataset[dk] = String(val[dk]);
          });
        } else if (key === 'style' && typeof val === 'object') {
          Object.keys(val).forEach((sk) => {
            node.style[sk] = String(val[sk]);
          });
        } else if (key.startsWith('on') && typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (val === true) {
          node.setAttribute(key, '');
        } else {
          node.setAttribute(key, String(val));
        }
      });
    }
    if (Array.isArray(children)) {
      children.forEach((child) => {
        if (child === undefined || child === null || child === false) return;
        if (typeof child === 'string' || typeof child === 'number') {
          node.appendChild(document.createTextNode(String(child)));
        } else {
          node.appendChild(child);
        }
      });
    }
    return node;
  }

  function statusInfo(status) {
    if (status === 'paid') return { label: 'Lunas', cls: 'status-paid' };
    if (status === 'partial') return { label: 'Cicilan', cls: 'status-partial' };
    if (status === 'cancelled') return { label: 'Dibatalkan', cls: 'status-cancelled' };
    return { label: 'Belum Lunas', cls: 'status-unpaid' };
  }

  function cardThemeClass(color) {
    if (color === '#0D9488') return 'theme-teal';
    if (color === '#D97706') return 'theme-amber';
    if (color === '#0284C7') return 'theme-sky';
    if (color === '#7C3AED') return 'theme-violet';
    if (color === '#059669') return 'theme-emerald';
    return '';
  }

  function mapRpcError(err) {
    const raw = String((err && err.message) || '');
    const lower = raw.toLowerCase();

    if (lower.includes('failed to fetch') || lower.includes('network')) {
      return {
        isAuth: false,
        message: 'Koneksi terputus. Periksa internet lalu coba lagi — data tidak akan tergandakan.'
      };
    }

    if (raw.startsWith('UNAUTHORIZED:')) {
      return { isAuth: true, message: raw.replace(/^UNAUTHORIZED:\s*/, '') };
    }

    const prefixes = [
      'FORBIDDEN:',
      'INVALID_INPUT:',
      'INVALID_STATE:',
      'OVERPAYMENT:',
      'IDEMPOTENCY_CONFLICT:',
      'VERSION_CONFLICT:',
      'HAS_VALID_PAYMENTS:',
      'NOT_FOUND:'
    ];
    for (let i = 0; i < prefixes.length; i += 1) {
      if (raw.startsWith(prefixes[i])) {
        return { isAuth: false, message: raw.slice(prefixes[i].length).trim() };
      }
    }

    if (lower.includes('jwt') || lower.includes('permission denied')) {
      return {
        isAuth: true,
        message: 'Sesi sudah berakhir atau akses ditolak. Silakan masuk kembali.'
      };
    }

    return {
      isAuth: false,
      message: 'Terjadi gangguan saat memproses permintaan. Silakan coba lagi.'
    };
  }

  function safeStorageGet(key) {
    try {
      return global.localStorage.getItem(key);
    } catch (_err) {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      global.localStorage.setItem(key, val);
    } catch (_err) {
      // Abaikan jika browser memblokir storage
    }
  }

  async function copyText(text) {
    if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
      try {
        await global.navigator.clipboard.writeText(text);
        return true;
      } catch (_err) {
        // Lanjut fallback textarea
      }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_err) {
      return false;
    }
  }

  function buildReceiptText(tx, items, creatorName) {
    const lines = [];
    lines.push('GANTI NAMA JADI NAMA WARKOP');
    lines.push('No: ' + (tx.transaction_number || '-'));
    lines.push('Tanggal: ' + formatDateTimeWib(tx.created_at));
    lines.push('Pembeli: ' + (tx.buyer_name || '-'));
    if (creatorName) lines.push('Dicatat: ' + creatorName);
    lines.push('--------------------');
    if (Array.isArray(items) && items.length > 0) {
      items.forEach((it) => {
        lines.push(
          it.product_name +
          ' (' + it.quantity + ' x ' + formatRupiah(it.unit_price) + ') = ' +
          formatRupiah(it.subtotal)
        );
      });
      lines.push('--------------------');
    }
    lines.push('Total: ' + formatRupiah(tx.total_amount));
    lines.push('Dibayar: ' + formatRupiah(tx.paid_amount));
    if (Number(tx.remaining_amount) > 0 && tx.payment_status !== 'cancelled') {
      lines.push('Sisa Tagihan: ' + formatRupiah(tx.remaining_amount));
    }
    lines.push('Status: ' + statusInfo(tx.payment_status).label);
    return lines.join('\n');
  }

  function paymentMethodLabel(method) {
    if (!method || method === 'cash') return 'Tunai';
    if (method === 'qris') return 'QRIS';
    if (method === 'transfer') return 'Transfer';
    return String(method);
  }

  function debtAgeDaysWib(isoString) {
    if (!isoString) return 0;
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return 0;
    const txDateStr = wibDatePartsFormatter.format(dt);
    const nowDateStr = todayWib();
    if (!isValidDateStr(txDateStr) || !isValidDateStr(nowDateStr)) return 0;
    const [ty, tm, td] = txDateStr.split('-').map(Number);
    const [ny, nm, nd] = nowDateStr.split('-').map(Number);
    const diffMs = Date.UTC(ny, nm - 1, nd) - Date.UTC(ty, tm - 1, td);
    return Math.max(0, Math.floor(diffMs / 86400000));
  }

  global.BKHelpers = {
    formatRupiah,
    formatRupiahInput,
    parseRupiahInput,
    parseQtyInput,
    todayWib,
    isValidDateStr,
    shiftDateStr,
    wibDayBounds,
    formatDateLabelWib,
    formatTimeWib,
    formatDateTimeWib,
    sanitizeSearchTerm,
    generateUuid,
    el,
    statusInfo,
    cardThemeClass,
    mapRpcError,
    safeStorageGet,
    safeStorageSet,
    copyText,
    buildReceiptText,
    paymentMethodLabel,
    debtAgeDaysWib
  };
})(window);
