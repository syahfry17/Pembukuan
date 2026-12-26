(function (global) {
  'use strict';

  // Ganti nomor WA owner di bawah ini (format 628xxxxxxxxxx, tanpa +, spasi, atau 0 di depan)
  const DEFAULT_OWNER_WA_NUMBER = '6282274353131';
  let activeOwnerWaNumber = DEFAULT_OWNER_WA_NUMBER;

  function setOwnerWaNumber(raw) {
    const norm = normalizeWaNumber(raw);
    if (!norm) return false;
    activeOwnerWaNumber = norm;
    return true;
  }

  function getOwnerWaNumber() {
    return activeOwnerWaNumber;
  }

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
    return normalizeWaNumber(activeOwnerWaNumber).length > 0;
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

  function getNominalLabel(baseAmount, remainingAmount, totalTxAmount) {
    const base = Math.trunc(Number(baseAmount) || 0);
    const rem = Math.trunc(Number(remainingAmount) || 0);
    const txTotal = Math.trunc(Number(totalTxAmount) || 0);
    if (rem > 0) return 'Nominal Cicilan';
    if (txTotal > 0 && base > 0 && base < txTotal) return 'Nominal Pelunasan';
    return 'Nominal Nota';
  }

  function buildQrisWaMessage(data) {
    const safe = data || {};
    const base = Math.trunc(Number(safe.baseAmount) || 0);
    const code = Math.trunc(Number(safe.uniqueCode) || 0);
    const total = Math.trunc(Number(safe.totalAmount) || (base + code));
    const rem = Math.trunc(Number(safe.remainingAmount) || 0);
    const txTotal = Math.trunc(Number(safe.totalTxAmount) || 0);
    const nominalLabel = getNominalLabel(base, rem, txTotal);
    const showTotalNota = txTotal > 0 && (rem > 0 || (base > 0 && base < txTotal));

    const lines = [
      'Laporan Bilal Kopi',
      'PEMBAYARAN QRIS',
      'Nomor Nota: ' + (safe.transactionNumber || '-')
    ];
    if (showTotalNota) {
      lines.push('Total Nota: ' + formatRupiah(txTotal));
    }
    lines.push(
      nominalLabel + ': ' + formatRupiah(base),
      'Kode Unik: +' + formatRupiah(code),
      'Total Dibayar (QRIS): ' + formatRupiah(total),
      'Metode: QRIS'
    );
    if (rem > 0) {
      lines.push('Sisa Tagihan: ' + formatRupiah(rem));
    } else if (showTotalNota) {
      lines.push('Sisa Tagihan: Rp0 (Lunas)');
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
    const phone = normalizeWaNumber(activeOwnerWaNumber);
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

  function formatCountdown(remainingMs) {
    const num = Number(remainingMs);
    if (!Number.isFinite(num) || num <= 0) return '00:00';
    const totalSec = Math.ceil(num / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function createQrisTimer(opts) {
    const cfg = opts || {};
    const el = cfg.element || null;
    const serverNowMs = cfg.serverNow ? Date.parse(cfg.serverNow) : NaN;
    const serverOffsetMs = Number.isFinite(serverNowMs) ? (serverNowMs - Date.now()) : 0;
    const serverExpMs = cfg.expiresAt ? Date.parse(cfg.expiresAt) : NaN;
    const dispExpMsRaw = cfg.displayExpiresAt ? Date.parse(cfg.displayExpiresAt) : NaN;
    const displayExpMs = Number.isFinite(dispExpMsRaw)
      ? dispExpMsRaw
      : (Number.isFinite(serverExpMs) ? serverExpMs : NaN);
    const effectiveServerExpMs = Number.isFinite(serverExpMs) ? serverExpMs : displayExpMs;
    const hasGrace = Number.isFinite(displayExpMs) && Number.isFinite(effectiveServerExpMs) && effectiveServerExpMs > (displayExpMs + 5000);

    let timerId = null;
    let stopped = false;
    let expiredFired = false;

    const nowMs = () => Date.now() + serverOffsetMs;
    const getRemainingMs = () => (Number.isFinite(displayExpMs) ? (displayExpMs - nowMs()) : NaN);
    const isDisplayExpired = () => Number.isFinite(displayExpMs) && nowMs() >= displayExpMs;
    const isServerExpired = () => Number.isFinite(effectiveServerExpMs) && nowMs() >= effectiveServerExpMs;
    const getServerExpiresAtIso = () => (Number.isFinite(effectiveServerExpMs) ? new Date(effectiveServerExpMs).toISOString() : '');

    function updateTone(remMs) {
      if (!el) return;
      el.classList.remove('is-warn', 'is-danger');
      if (remMs <= 30000) {
        el.classList.add('is-danger');
      } else if (remMs <= 120000) {
        el.classList.add('is-warn');
      }
    }

    function renderText(mainText, subText) {
      if (!el) return;
      const valEl = el.querySelector('.qris-timer-value');
      const metaEl = el.querySelector('.qris-timer-meta');
      if (valEl) {
        valEl.textContent = mainText;
      } else {
        el.textContent = mainText;
      }
      if (metaEl && typeof subText === 'string') {
        metaEl.textContent = subText;
      }
    }

    function cleanup() {
      if (timerId !== null) {
        global.clearInterval(timerId);
        timerId = null;
      }
      if (global.document && typeof global.document.removeEventListener === 'function') {
        global.document.removeEventListener('visibilitychange', onVisibility);
      }
    }

    function stop() {
      stopped = true;
      cleanup();
    }

    function onVisibility() {
      if (!stopped && global.document && !global.document.hidden) {
        tick();
      }
    }

    function tick() {
      if (stopped) return;
      if (el && !el.isConnected) {
        stop();
        return;
      }
      if (!Number.isFinite(displayExpMs)) {
        renderText('Batas waktu tidak terbaca', '');
        stop();
        return;
      }
      const remMs = displayExpMs - nowMs();
      const subText = (hasGrace ? 'Batas scan: ' : 'Berlaku s/d ') + formatJamWib(new Date(displayExpMs).toISOString());
      if (remMs <= 0) {
        updateTone(0);
        renderText('Sisa waktu: 00:00', subText);
        if (!expiredFired) {
          expiredFired = true;
          stop();
          if (typeof cfg.onExpire === 'function') {
            cfg.onExpire({
              hasGrace,
              displayExpiresAt: new Date(displayExpMs).toISOString(),
              serverExpiresAt: getServerExpiresAtIso()
            });
          }
        }
        return;
      }
      updateTone(remMs);
      renderText('Sisa waktu: ' + formatCountdown(remMs), subText);
    }

    tick();
    if (!stopped) {
      timerId = global.setInterval(tick, 1000);
      if (global.document && typeof global.document.addEventListener === 'function') {
        global.document.addEventListener('visibilitychange', onVisibility);
      }
    }

    return {
      stop,
      isDisplayExpired,
      isServerExpired,
      getRemainingMs,
      getServerExpiresAtIso,
      setWaitingText: (text) => {
        if (el) {
          el.classList.remove('is-warn');
          el.classList.add('is-danger');
        }
        renderText(text || 'Sisa waktu: 00:00 (Menunggu server...)');
      }
    };
  }

  global.BKQrisWa = {
    normalizeWaNumber,
    setOwnerWaNumber,
    getOwnerWaNumber,
    hasOwnerWaNumber,
    formatRupiah,
    formatWaktuWib,
    formatJamWib,
    getNominalLabel,
    buildQrisWaMessage,
    buildOwnerWaUrl,
    copyText,
    formatCountdown,
    createQrisTimer
  };
})(window);
