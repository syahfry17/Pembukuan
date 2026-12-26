(function (global) {
  'use strict';

  const ALLOWED_BADGE_COLORS = [
    '#4F46E5',
    '#0D9488',
    '#D97706',
    '#0284C7',
    '#7C3AED',
    '#059669'
  ];

  const REASON_MESSAGES = {
    inactive: {
      type: 'error',
      text: 'Akun Anda belum aktif atau sedang dinonaktifkan oleh Super Admin.'
    },
    role: {
      type: 'error',
      text: 'Peran akun tidak valid. Hubungi Super Admin.'
    },
    signed_out: {
      type: 'success',
      text: 'Anda sudah keluar dari aplikasi.'
    }
  };

  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function normalizeSameOriginPath(pathname) {
    const collapsed = String(pathname || '')
      .replace(/^\/+/, '')
      .replace(/\/{2,}/g, '/');
    return '/' + collapsed;
  }

  function safeReplaceCleanUrl() {
    if (!global.history || typeof global.history.replaceState !== 'function') return;
    try {
      const cleanPath = normalizeSameOriginPath(global.location.pathname);
      if (global.location.search || cleanPath !== global.location.pathname) {
        global.history.replaceState(null, '', cleanPath);
      }
    } catch (_err) {
      // Abaikan jika History API dibatasi browser; jangan sampai menghentikan login
    }
  }

  function safeNormalizePathOnly() {
    if (!global.history || typeof global.history.replaceState !== 'function') return;
    try {
      const cleanPath = normalizeSameOriginPath(global.location.pathname);
      if (cleanPath !== global.location.pathname) {
        global.history.replaceState(
          null,
          '',
          cleanPath + (global.location.search || '') + (global.location.hash || '')
        );
      }
    } catch (_err) {
      // Abaikan jika History API dibatasi browser
    }
  }

  function safeBadgeColor(color) {
    return ALLOWED_BADGE_COLORS.includes(color) ? color : '#4F46E5';
  }

  function getInitials(name) {
    const clean = String(name || '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .trim();
    if (!clean) return 'BK';
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (Array.from(parts[0])[0] + Array.from(parts[1])[0]).toUpperCase();
    }
    return Array.from(parts[0]).slice(0, 2).join('').toUpperCase();
  }

  function roleLabel(role) {
    if (role === 'super_admin') return 'Super Admin';
    if (role === 'worker') return 'Pekerja';
    return 'Tidak diketahui';
  }

  function createSupabaseClient() {
    const cfg = global.BK_CONFIG || {};
    const url = String(cfg.SUPABASE_URL || '').trim();
    const key = String(cfg.SUPABASE_PUBLISHABLE_KEY || '').trim();

    if (!url || !key || key === 'TEMPEL_SB_PUBLISHABLE_KEY_DI_SINI') {
      return {
        client: null,
        error: 'Kunci publishable Supabase belum diisi di assets/js/config.js.'
      };
    }

    if (key.startsWith('sb_secret_')) {
      return {
        client: null,
        error: 'PERINGATAN KEAMANAN: Jangan gunakan sb_secret_ di browser. Ganti dengan sb_publishable_ di assets/js/config.js.'
      };
    }

    if (!global.supabase || typeof global.supabase.createClient !== 'function') {
      return {
        client: null,
        error: 'Gagal memuat pustaka Supabase. Periksa koneksi internet lalu muat ulang halaman.'
      };
    }

    return {
      client: global.supabase.createClient(url, key),
      error: null
    };
  }

  function mapAuthError(err) {
    const msg = String((err && err.message) || '').toLowerCase();
    const status = err && err.status;

    if (status === 429 || msg.includes('rate limit') || msg.includes('too many')) {
      return 'Terlalu banyak percobaan login. Tunggu sebentar lalu coba lagi.';
    }
    if (msg.includes('invalid login credentials')) {
      return 'Email atau kata sandi salah.';
    }
    if (msg.includes('email not confirmed')) {
      return 'Email akun belum dikonfirmasi di Supabase.';
    }
    if (msg.includes('user is banned') || msg.includes('banned')) {
      return 'Akun ini sedang diblokir oleh pengelola.';
    }
    if (msg.includes('failed to fetch') || msg.includes('network')) {
      return 'Tidak dapat terhubung ke server. Periksa koneksi internet lalu coba lagi.';
    }
    return 'Gagal masuk. Periksa email, kata sandi, dan koneksi Anda.';
  }

  function isMissingSessionError(err) {
    if (!err) return false;
    const name = String(err.name || '');
    const msg = String(err.message || '').toLowerCase();
    return (
      name === 'AuthSessionMissingError' ||
      msg.includes('auth session missing') ||
      msg.includes('session not found') ||
      err.status === 401 ||
      err.status === 403
    );
  }

  async function signOutLocal(client) {
    try {
      await client.auth.signOut({ scope: 'local' });
    } catch (_err) {
      // Tetap lanjutkan pengalihan ke halaman login meski server sulit dijangkau
    }
  }

  async function fetchProfile(client, userId) {
    const { data, error } = await client
      .from('profiles')
      .select('id, full_name, role, badge_color, is_active')
      .eq('id', userId)
      .maybeSingle();

    return { profile: data || null, error: error || null };
  }

  function homeUrlForRole(role, paths) {
    if (role === 'super_admin') return paths.adminUrl;
    if (role === 'worker') return paths.workerUrl;
    return null;
  }

  function initLoginPage(paths) {
    const routes = paths || {
      workerUrl: './worker/index.html',
      adminUrl: './admin/index.html'
    };

    const form = document.getElementById('loginForm');
    const emailInput = document.getElementById('email');
    const passwordInput = document.getElementById('password');
    const emailError = document.getElementById('emailError');
    const passwordError = document.getElementById('passwordError');
    const statusBox = document.getElementById('statusBox');
    const submitBtn = document.getElementById('submitBtn');
    const togglePasswordBtn = document.getElementById('togglePassword');
    const iconEyeOpen = document.getElementById('iconEyeOpen');
    const iconEyeOff = document.getElementById('iconEyeOff');

    if (!form || !emailInput || !passwordInput || !submitBtn || !statusBox) {
      return;
    }

    let isSubmitting = false;

    function showStatus(type, message) {
      statusBox.classList.remove('is-error', 'is-info', 'is-success');
      if (type === 'error') statusBox.classList.add('is-error');
      else if (type === 'success') statusBox.classList.add('is-success');
      else statusBox.classList.add('is-info');
      statusBox.textContent = message;
      statusBox.hidden = false;
    }

    function clearStatus() {
      statusBox.hidden = true;
      statusBox.textContent = '';
    }

    function setFieldError(inputEl, errorEl, message) {
      if (!inputEl || !errorEl) return;
      if (message) {
        inputEl.setAttribute('aria-invalid', 'true');
        errorEl.textContent = message;
        errorEl.hidden = false;
      } else {
        inputEl.removeAttribute('aria-invalid');
        errorEl.textContent = '';
        errorEl.hidden = true;
      }
    }

    function resetSubmitButton() {
      isSubmitting = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Masuk';
    }

    const setup = createSupabaseClient();

    // Pasang pencegat submit PALING AWAL sebelum baca/bersihkan URL atau cek sesi
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (isSubmitting) return;

      clearStatus();
      const email = emailInput.value.trim();
      const password = passwordInput.value;

      let firstInvalid = null;

      if (!email) {
        setFieldError(emailInput, emailError, 'Email wajib diisi.');
        firstInvalid = emailInput;
      } else if (!EMAIL_PATTERN.test(email)) {
        setFieldError(emailInput, emailError, 'Format email belum benar.');
        firstInvalid = emailInput;
      } else {
        setFieldError(emailInput, emailError, '');
      }

      if (!password) {
        setFieldError(passwordInput, passwordError, 'Kata sandi wajib diisi.');
        if (!firstInvalid) firstInvalid = passwordInput;
      } else {
        setFieldError(passwordInput, passwordError, '');
      }

      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      if (setup.error || !setup.client) {
        showStatus('error', setup.error || 'Konfigurasi Supabase belum siap.');
        return;
      }

      isSubmitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Memproses...';

      try {
        const { data, error } = await setup.client.auth.signInWithPassword({
          email,
          password
        });

        if (error || !data || !data.user) {
          showStatus('error', mapAuthError(error));
          return;
        }

        const { profile, error: profErr } = await fetchProfile(setup.client, data.user.id);
        if (profErr) {
          showStatus('error', 'Berhasil masuk, tetapi profil akun gagal dimuat. Periksa koneksi lalu coba lagi.');
          return;
        }

        if (!profile || profile.is_active !== true) {
          await signOutLocal(setup.client);
          showStatus('error', REASON_MESSAGES.inactive.text);
          return;
        }

        const target = homeUrlForRole(profile.role, routes);
        if (!target) {
          await signOutLocal(setup.client);
          showStatus('error', REASON_MESSAGES.role.text);
          return;
        }

        showStatus('success', 'Berhasil masuk. Membuka halaman...');
        global.location.replace(target);
      } catch (_err) {
        showStatus('error', 'Tidak dapat terhubung ke server. Periksa koneksi internet lalu coba lagi.');
      } finally {
        resetSubmitButton();
      }
    });

    if (togglePasswordBtn && iconEyeOpen && iconEyeOff) {
      togglePasswordBtn.addEventListener('click', () => {
        const showing = passwordInput.type === 'text';
        passwordInput.type = showing ? 'password' : 'text';
        togglePasswordBtn.setAttribute('aria-pressed', String(!showing));
        togglePasswordBtn.setAttribute(
          'aria-label',
          showing ? 'Tampilkan kata sandi' : 'Sembunyikan kata sandi'
        );
        iconEyeOpen.hidden = !showing;
        iconEyeOff.hidden = showing;
        iconEyeOpen.style.display = showing ? 'block' : 'none';
        iconEyeOff.style.display = showing ? 'none' : 'block';
      });
    }

    emailInput.addEventListener('input', () => {
      setFieldError(emailInput, emailError, '');
      clearStatus();
    });

    passwordInput.addEventListener('input', () => {
      setFieldError(passwordInput, passwordError, '');
      clearStatus();
    });

    // Aktifkan tombol Masuk hanya setelah listener submit benar-benar terpasang
    resetSubmitButton();

    // Hindari tombol nyangkut di "Memproses..." saat kembali lewat tombol Back (bfcache)
    global.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        passwordInput.value = '';
        resetSubmitButton();
      }
    });

    // Tampilkan pesan dari allowlist tetap & jaga URL tetap rapi serta aman
    const params = new URLSearchParams(global.location.search);
    const reasonKey = params.get('reason');
    const hasValidReason = Boolean(
      reasonKey && Object.prototype.hasOwnProperty.call(REASON_MESSAGES, reasonKey)
    );
    const hadCredentialQuery = params.has('email') || params.has('password');

    if (hasValidReason) {
      const info = REASON_MESSAGES[reasonKey];
      showStatus(info.type, info.text);
    } else if (hadCredentialQuery) {
      showStatus('info', 'Sisa data login di alamat browser sudah dibersihkan. Silakan ketik ulang email dan kata sandi.');
    }

    if (hadCredentialQuery || !hasValidReason) {
      safeReplaceCleanUrl();
    } else {
      // Tetap pertahankan ?reason=signed_out/inactive/role, tapi rapikan // ganda menjadi /
      safeNormalizePathOnly();
    }

    if (setup.error) {
      showStatus('error', setup.error);
    }

    // Jika sesi masih aktif, langsung arahkan sesuai role
    if (setup.client) {
      (async () => {
        try {
          const { data, error } = await setup.client.auth.getUser();
          if (error || !data || !data.user) return;

          const { profile, error: profErr } = await fetchProfile(setup.client, data.user.id);
          if (profErr) return;

          if (!profile || profile.is_active !== true) {
            await signOutLocal(setup.client);
            showStatus('error', REASON_MESSAGES.inactive.text);
            return;
          }

          const target = homeUrlForRole(profile.role, routes);
          if (!target) {
            await signOutLocal(setup.client);
            showStatus('error', REASON_MESSAGES.role.text);
            return;
          }

          showStatus('info', 'Sesi aktif ditemukan. Mengalihkan...');
          global.location.replace(target);
        } catch (_err) {
          // Biarkan form login tetap siap dipakai
        }
      })();
    }
  }

  function initProtectedPage(options) {
    safeNormalizePathOnly();

    const loadingEl = document.getElementById('loadingState');
    const errorEl = document.getElementById('errorState');
    const errorMsgEl = document.getElementById('errorMessage');
    const retryBtn = document.getElementById('retryBtn');
    const contentEl = document.getElementById('appContent');
    const logoutBtn = document.getElementById('logoutBtn');

    function showOnly(el) {
      if (loadingEl) loadingEl.hidden = el !== loadingEl;
      if (errorEl) errorEl.hidden = el !== errorEl;
      if (contentEl) contentEl.hidden = el !== contentEl;
    }

    function showError(message) {
      if (errorMsgEl) errorMsgEl.textContent = message;
      showOnly(errorEl);
    }

    const setup = createSupabaseClient();

    async function verifyAndStart() {
      showOnly(loadingEl);

      if (setup.error || !setup.client) {
        showError(setup.error || 'Konfigurasi Supabase belum siap.');
        return;
      }

      try {
        const { data, error } = await setup.client.auth.getUser();
        if (error) {
          if (isMissingSessionError(error)) {
            global.location.replace(options.loginUrl);
            return;
          }
          showError('Gagal memverifikasi sesi. Periksa koneksi internet lalu coba lagi.');
          return;
        }

        if (!data || !data.user) {
          global.location.replace(options.loginUrl);
          return;
        }

        const { profile, error: profErr } = await fetchProfile(setup.client, data.user.id);
        if (profErr) {
          showError('Gagal memuat profil akun. Periksa koneksi internet lalu coba lagi.');
          return;
        }

        // RLS mengembalikan 0 baris untuk akun nonaktif (is_active = false)
        if (!profile || profile.is_active !== true) {
          await signOutLocal(setup.client);
          global.location.replace(options.loginUrl + '?reason=inactive');
          return;
        }

        if (profile.role !== options.requiredRole) {
          const correctUrl = homeUrlForRole(profile.role, options);
          if (correctUrl) {
            global.location.replace(correctUrl);
          } else {
            await signOutLocal(setup.client);
            global.location.replace(options.loginUrl + '?reason=role');
          }
          return;
        }

        if (logoutBtn) {
          logoutBtn.onclick = async () => {
            logoutBtn.disabled = true;
            logoutBtn.textContent = 'Keluar...';
            await signOutLocal(setup.client);
            global.location.replace(options.loginUrl + '?reason=signed_out');
          };
        }

        showOnly(contentEl);
        if (typeof options.onReady === 'function') {
          await options.onReady({
            client: setup.client,
            user: data.user,
            profile
          });
        }
      } catch (_err) {
        showError('Tidak dapat terhubung ke server. Periksa koneksi internet lalu coba lagi.');
      }
    }

    if (retryBtn) {
      retryBtn.addEventListener('click', verifyAndStart);
    }

    verifyAndStart();
  }

  global.BKAuth = {
    safeBadgeColor,
    getInitials,
    roleLabel,
    initLoginPage,
    initProtectedPage
  };
})(window);
