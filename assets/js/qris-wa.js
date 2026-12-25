(function (global) {
  'use strict';

  // Ganti nomor WA owner di bawah ini (format 628xxxxxxxxxx, tanpa +, spasi, atau 0 di depan)
  const OWNER_WA_NUMBER = '6282274353131';

  function normalizeWaNumber(raw) {
    const str = String(raw || '').trim();
    if (!str || /[a-zA-Z]/.test(str)) return '';
    let digits = str.replace(/\D/g, '');
    if (digits.startsWith('0')) {
      digits = '62' + digits.slice(1);
    } else if (digits.startsWith('8')) {
      digits = '62' + digits;
    }
    return digits.length >= 10 && digits.length <= 15 ? digits : '';
  }

  function hasOwnerWaNumber() {
    return normalizeWaNumber(OWNER_WA_NUMBER).length > 0;
  }

  function formatRupiah(value) {
    const n = Math.trunc(Number(value) || 0);
    return 'Rp' + new Intl.NumberFormat('id-ID').format(n);
  }

  function formatWaktuWib(isoValue) {
    const d = isoValue ? new Date(isoValue) : new Date();
    if (Number.isNaN(d.getTime())) return '-';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(d);
    const map = {};
    for (let i = 0; i < parts.length; i += 1) {
      map[parts[i].type] = parts[i].value;
    }
    const hour = map.hour === '24' ? '00' : map.hour;
    return map.day + '-' + map.month + '-' + map.year + ' ' + hour + ':' + map.minute + ' WIB';
  }

  function formatJamWib(isoValue) {
    const full = formatWaktuWib(isoValue);
    const m = full.match(/(\d{2}:\d{2}\sWIB)$/);
    return m ? m[1] : full;
  }

  function buildQrisWaMessage(data) {
    const safe = data || {};
    const base = Math.trunc(Number(safe.baseAmount) || 0);
    const code = Math.trunc(Number(safe.uniqueCode) || 0);
    const total = Math.trunc(Number(safe.totalAmount) || (base + code));
    const rem = Math.trunc(Number(safe.remainingAmount) || 0);

    const lines = [
      'Laporan Bilal Kopi',
      'PEMBAYARAN QRIS',
      'Nomor Nota: ' + (safe.transactionNumber || '-'),
      'Nominal Nota: ' + formatRupiah(base),
      'Kode Unik: +' + formatRupiah(code),
      'Total Dibayar (QRIS): ' + formatRupiah(total),
      'Metode: QRIS'
    ];
    if (rem > 0) {
      lines.push('Sisa Tagihan: ' + formatRupiah(rem));
    }
    lines.push(
      'Barista: ' + (safe.baristaName || 'Barista'),
      'Waktu: ' + formatWaktuWib(safe.receivedAt),
      'Status: Dikonfirmasi oleh barista.',
      'Bukti pembayaran (SS) terlampir.'
    );
    return lines.join('\n');
  }

  function buildOwnerWaUrl(message) {
    const phone = normalizeWaNumber(OWNER_WA_NUMBER);
    if (!phone) return '';
    return 'https://wa.me/' + phone + '?text=' + encodeURIComponent(String(message || ''));
  }

  async function copyText(text) {
    const value = String(text || '');
    if (global.navigator && global.navigator.clipboard && typeof global.navigator.clipboard.writeText === 'function') {
      try {
        await global.navigator.clipboard.writeText(value);
        return true;
      } catch (_err) {
        // Lanjut ke fallback textarea
      }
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
    } catch (_err2) {
      return false;
    }
  }

  global.BKQrisWa = {
    hasOwnerWaNumber,
    formatRupiah,
    formatWaktuWib,
    formatJamWib,
    buildQrisWaMessage,
    buildOwnerWaUrl,
    copyText
  };
})(window);
