(function (global) {
  'use strict';

  // Tempel teks QRIS statis milik toko di dalam tanda kutip tunggal di bawah ini.
  // Proses konversi berjalan 100% lokal di browser HP (tidak dikirim ke server luar).
  const STATIC_QRIS = '00020101021126570011ID.DANA.WWW011893600915303821071502090382107150303UMI51440014ID.CO.QRIS.WWW0215ID10266693790950303UMI5204549953033605802ID5917UD Bilal, Sembako6011Labuhanbatu6105214626304A55D';

  function crc16Ccitt(str) {
    let crc = 0xffff;
    for (let i = 0; i < str.length; i += 1) {
      crc ^= str.charCodeAt(i) << 8;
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

  function hasStaticQris() {
    return typeof STATIC_QRIS === 'string' && STATIC_QRIS.trim().length > 20;
  }

  function buildDynamicQris(amount, overrideStatic) {
    const raw = String(overrideStatic || STATIC_QRIS || '').trim();
    if (!raw || raw.length < 20) {
      throw new Error('Data QRIS statis belum diisi di assets/js/qris.js.');
    }
    const amt = Math.floor(Number(amount));
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error('Nominal QRIS harus lebih dari 0.');
    }

    // Potong checksum lama (tag 6304XXXX) jika ada
    const crcIdx = raw.lastIndexOf('6304');
    if (crcIdx === -1) {
      throw new Error('Format QRIS statis tidak valid (tag 6304 tidak ditemukan).');
    }
    let body = raw.slice(0, crcIdx);

    // Ubah tipe QR dari statis (010211) ke dinamis (010212)
    if (body.includes('010211')) {
      body = body.replace('010211', '010212');
    }

    // Pisahkan pada tag 5802ID (kode negara Indonesia)
    const countryIdx = body.indexOf('5802ID');
    if (countryIdx === -1) {
      throw new Error('Format QRIS statis tidak valid (tag 5802ID tidak ditemukan).');
    }
    let prefix = body.slice(0, countryIdx);
    const suffix = body.slice(countryIdx);

    // Hapus tag 54 lama jika sudah ada di prefix
    let i = 0;
    let cleaned = '';
    while (i + 4 <= prefix.length) {
      const tag = prefix.slice(i, i + 2);
      const len = Number(prefix.slice(i + 2, i + 4));
      if (Number.isNaN(len) || i + 4 + len > prefix.length) {
        cleaned = prefix;
        break;
      }
      const chunk = prefix.slice(i, i + 4 + len);
      if (tag !== '54') {
        cleaned += chunk;
      }
      i += 4 + len;
    }

    const amtStr = String(amt);
    const amtLen = String(amtStr.length).padStart(2, '0');
    const tag54 = '54' + amtLen + amtStr;

    const payloadWithoutCrc = cleaned + tag54 + suffix + '6304';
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
    const quiet = 4; // ruang putih pinggir agar kamera HP mudah fokus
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
    hasStaticQris,
    buildDynamicQris,
    renderQrToCanvas
  };
})(window);
