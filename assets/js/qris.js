(function (global) {
  'use strict';

  // Fallback awal (disinkronkan otomatis dari tabel Supabase payment_settings saat aplikasi berjalan)
  const DEFAULT_STATIC_QRIS = '00020101021126570011ID.DANA.WWW011893600915303821071502090382107150303UMI51440014ID.CO.QRIS.WWW0215ID10266693790950303UMI5204549953033605802ID5917UD Bilal, Sembako6011Labuhanbatu6105214626304A55D';
  let activeStaticQris = DEFAULT_STATIC_QRIS;

  function stringToBytes(str) {
    if (typeof global.TextEncoder === 'function') {
      return new global.TextEncoder().encode(str);
    }
    const out = [];
    for (let i = 0; i < str.length; i += 1) {
      out.push(str.charCodeAt(i) & 0xff);
    }
    return out;
  }

  function crc16Ccitt(str) {
    const bytes = stringToBytes(String(str || ''));
    let crc = 0xffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc ^= bytes[i] << 8;
      for (let j = 0; j < 8; j += 1) {
        if ((crc & 0x8000) !== 0) {
          crc = ((crc << 1) ^ 0x1021) & 0xffff;
        } else {
          crc = (crc << 1) & 0xffff;
        }
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function parseTlv(str) {
    if (typeof str !== 'string' || !str || !/^[\x20-\x7E]+$/.test(str)) {
      return { ok: false, error: 'Teks QRIS harus karakter ASCII standar tanpa enter/tab.' };
    }
    const tags = [];
    let i = 0;
    while (i < str.length) {
      if (i + 4 > str.length) {
        return { ok: false, error: 'Struktur tag QRIS terpotong.' };
      }
      const tag = str.slice(i, i + 2);
      const lenStr = str.slice(i + 2, i + 4);
      if (!/^[0-9]{2}$/.test(lenStr)) {
        return { ok: false, error: 'Panjang nilai pada tag ' + tag + ' tidak valid.' };
      }
      const len = parseInt(lenStr, 10);
      if (i + 4 + len > str.length) {
        return { ok: false, error: 'Isi tag ' + tag + ' terpotong.' };
      }
      tags.push({ tag: tag, val: str.slice(i + 4, i + 4 + len) });
      i += 4 + len;
    }
    return { ok: true, tags: tags };
  }

  function extractAcquirer(tags) {
    for (let i = 0; i < tags.length; i += 1) {
      const tNum = parseInt(tags[i].tag, 10);
      if (/^[0-9]{2}$/.test(tags[i].tag) && tNum >= 26 && tNum <= 45) {
        const sub = parseTlv(tags[i].val);
        if (sub.ok) {
          for (let j = 0; j < sub.tags.length; j += 1) {
            if (sub.tags[j].tag === '00' && sub.tags[j].val) {
              return sub.tags[j].val;
            }
          }
        }
      }
    }
    return '';
  }

  function validateAndNormalizeStaticQris(rawInput) {
    const raw = String(rawInput || '').trim();
    if (raw.length < 40 || raw.length > 512) {
      return { ok: false, error: 'Panjang teks QRIS harus 40 sampai 512 karakter.' };
    }
    const parsed = parseTlv(raw);
    if (!parsed.ok) return parsed;

    const tags = parsed.tags;
    if (!tags.length || tags[0].tag !== '00' || tags[0].val !== '01') {
      return { ok: false, error: 'Header QRIS (tag 00) harus bernilai 01 di awal.' };
    }
    const last = tags[tags.length - 1];
    if (last.tag !== '63' || !/^[0-9A-Fa-f]{4}$/.test(last.val)) {
      return { ok: false, error: 'Checksum CRC (tag 63) harus 4 karakter hex di akhir teks.' };
    }

    const givenCrc = last.val.toUpperCase();
    const calcCrc = crc16Ccitt(raw.slice(0, -4));
    if (givenCrc !== calcCrc) {
      return { ok: false, error: 'Checksum CRC16 tidak cocok (diharapkan ' + calcCrc + ', diterima ' + givenCrc + ').' };
    }

    const map = {};
    for (let i = 0; i < tags.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(map, tags[i].tag)) {
        map[tags[i].tag] = tags[i].val;
      }
    }
    if (map['01'] !== '11' && map['01'] !== '12') {
      return { ok: false, error: 'Tipe QRIS (tag 01) harus 11 (statis) atau 12 (dinamis).' };
    }
    if (map['53'] !== '360') {
      return { ok: false, error: 'Mata uang QRIS (tag 53) harus 360 (Rupiah).' };
    }
    if (map['58'] !== 'ID') {
      return { ok: false, error: 'Kode negara QRIS (tag 58) harus ID.' };
    }

    const hasTag54 = Object.prototype.hasOwnProperty.call(map, '54');
    const wasDynamic = map['01'] === '12' || hasTag54;
    const removedAmount = hasTag54 ? map['54'] : null;

    let body = '';
    for (let i = 0; i < tags.length; i += 1) {
      const t = tags[i].tag;
      if (t === '54' || t === '63') continue;
      const v = t === '01' ? '11' : tags[i].val;
      if (v.length > 99) {
        return { ok: false, error: 'Nilai tag ' + t + ' melebihi 99 karakter.' };
      }
      body += t + String(v.length).padStart(2, '0') + v;
    }
    const payloadWithoutCrc = body + '6304';
    const finalCrc = crc16Ccitt(payloadWithoutCrc);
    const staticPayload = payloadWithoutCrc + finalCrc;

    if (staticPayload.length < 40 || staticPayload.length > 512) {
      return { ok: false, error: 'Panjang hasil QRIS statis di luar batas 40-512 karakter.' };
    }

    return {
      ok: true,
      payload: staticPayload,
      merchantName: map['59'] || '',
      merchantCity: map['60'] || '',
      acquirer: extractAcquirer(tags),
      crc: finalCrc,
      wasDynamic: wasDynamic,
      removedAmount: removedAmount
    };
  }

  function setStaticQris(payload) {
    const res = validateAndNormalizeStaticQris(payload);
    if (!res.ok || res.wasDynamic) return false;
    activeStaticQris = res.payload;
    return true;
  }

  function getStaticQris() {
    return activeStaticQris;
  }

  function getDefaultStaticQris() {
    return DEFAULT_STATIC_QRIS;
  }

  function getMerchantInfo(optionalPayload) {
    const res = validateAndNormalizeStaticQris(optionalPayload || activeStaticQris);
    if (!res.ok) return null;
    return {
      merchantName: res.merchantName,
      merchantCity: res.merchantCity,
      acquirer: res.acquirer,
      crc: res.crc
    };
  }

  function hasStaticQris() {
    return typeof activeStaticQris === 'string' && activeStaticQris.trim().length >= 40;
  }

  function buildDynamicQris(amount, overrideStatic) {
    const raw = String(overrideStatic || activeStaticQris || '').trim();
    const check = validateAndNormalizeStaticQris(raw);
    if (!check.ok) {
      throw new Error(check.error || 'Data QRIS statis tidak valid.');
    }
    const amt = Math.floor(Number(amount));
    if (!Number.isSafeInteger(amt) || amt <= 0 || amt > 999999999) {
      throw new Error('Nominal QRIS harus bilangan bulat positif.');
    }

    const parsed = parseTlv(check.payload);
    if (!parsed.ok) throw new Error(parsed.error);

    const amtStr = String(amt);
    const tag54 = '54' + String(amtStr.length).padStart(2, '0') + amtStr;

    let body = '';
    let inserted54 = false;
    for (let i = 0; i < parsed.tags.length; i += 1) {
      const t = parsed.tags[i].tag;
      if (t === '54' || t === '63') continue;
      if (t === '58' && !inserted54) {
        body += tag54;
        inserted54 = true;
      }
      const v = t === '01' ? '12' : parsed.tags[i].val;
      body += t + String(v.length).padStart(2, '0') + v;
    }
    if (!inserted54) {
      throw new Error('Format QRIS statis tidak valid (tag 58 tidak ditemukan).');
    }
    const payloadWithoutCrc = body + '6304';
    return payloadWithoutCrc + crc16Ccitt(payloadWithoutCrc);
  }

  function renderQrToCanvas(canvas, text, sizePx) {
    if (typeof global.qrcode !== 'function') {
      throw new Error('Library qrcode.js belum termuat. Pastikan assets/js/qrcode.js sudah di-upload.');
    }
    const size = Number(sizePx) || 240;
    const qr = global.qrcode(0, 'M');
    qr.addData(text);
    qr.make();

    const count = qr.getModuleCount();
    const quiet = 4;
    const total = count + quiet * 2;
    const scale = Math.max(2, Math.floor(size / total));
    const dim = total * scale;

    canvas.width = dim;
    canvas.height = dim;
    canvas.style.width = dim + 'px';
    canvas.style.height = dim + 'px';

    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#000000';

    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
  }

  global.BKQris = {
    crc16Ccitt,
    validateAndNormalizeStaticQris,
    setStaticQris,
    getStaticQris,
    getDefaultStaticQris,
    getMerchantInfo,
    hasStaticQris,
    buildDynamicQris,
    renderQrToCanvas
  };
})(window);
