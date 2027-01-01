(function () {
  'use strict';

  const CACHE_TTL_MS = 60 * 1000; // 1 menit cache ringan
  let cachedMenus = null;
  let lastFetchedAt = 0;
  let cachedActiveMenus = null;
  let activeFetchedAt = 0;
  let inflightAll = null;
  let inflightActive = null;
  let cacheVersion = 0;

  let fallbackClient = null;
  function getClient() {
    if (window.BKAuth) {
      if (typeof window.BKAuth.getClient === 'function') {
        const c = window.BKAuth.getClient();
        if (c && typeof c.from === 'function') return c;
      }
      if (window.BKAuth.client && typeof window.BKAuth.client.from === 'function') {
        return window.BKAuth.client;
      }
      if (window.BKAuth.supabase && typeof window.BKAuth.supabase.from === 'function') {
        return window.BKAuth.supabase;
      }
    }
    if (window.SupabaseClient && typeof window.SupabaseClient.get === 'function') {
      const c = window.SupabaseClient.get();
      if (c && typeof c.from === 'function') return c;
    }
    if (window.supabaseClient && typeof window.supabaseClient.from === 'function') {
      return window.supabaseClient;
    }
    if (window.supabase && typeof window.supabase.from === 'function') {
      return window.supabase;
    }
    if (fallbackClient && typeof fallbackClient.from === 'function') return fallbackClient;
    if (!fallbackClient && window.supabase && typeof window.supabase.createClient === 'function') {
      const cfg = window.BK_CONFIG || window.BKConfig || window.APP_CONFIG || {};
      const url = cfg.SUPABASE_URL || cfg.supabaseUrl || window.SUPABASE_URL;
      const key = cfg.SUPABASE_PUBLISHABLE_KEY || cfg.SUPABASE_ANON_KEY || cfg.supabaseAnonKey || window.SUPABASE_ANON_KEY;
      if (url && key) {
        fallbackClient = window.supabase.createClient(url, key);
        return fallbackClient;
      }
    }
    return null;
  }

  function escapeText(str) {
    return String(str == null ? '' : str);
  }

  function makeEl(tag, attrs, children) {
    const el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        if (k === 'className') el.className = attrs[k];
        else if (k === 'textContent') el.textContent = attrs[k];
        else if (k === 'style' && typeof attrs[k] === 'object') Object.assign(el.style, attrs[k]);
        else if (k.startsWith('on') && typeof attrs[k] === 'function') el.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
        else el.setAttribute(k, attrs[k]);
      });
    }
    if (Array.isArray(children)) {
      children.forEach((c) => {
        if (c) el.appendChild(c);
      });
    }
    return el;
  }

  async function fetchMenus(options) {
    const opts = options || {};
    const onlyActive = Boolean(opts.onlyActive);
    const force = Boolean(opts.force);
    const now = Date.now();

    if (!force) {
      if (cachedMenus && now - lastFetchedAt < CACHE_TTL_MS) {
        return onlyActive ? cachedMenus.filter((m) => m.is_active) : cachedMenus.slice();
      }
      if (onlyActive && cachedActiveMenus && now - activeFetchedAt < CACHE_TTL_MS) {
        return cachedActiveMenus.slice();
      }
      if (inflightAll) {
        const all = await inflightAll;
        return onlyActive ? all.filter((m) => m.is_active) : all.slice();
      }
      if (onlyActive && inflightActive) {
        const active = await inflightActive;
        return active.slice();
      }
    }

    const sb = getClient();
    if (!sb) throw new Error('Koneksi Supabase belum siap.');

    if (force) {
      cacheVersion += 1;
    }

    const myVersion = cacheVersion;
    const reqPromise = (async () => {
      let query = sb
        .from('product_menus')
        .select('id, name, is_active, sort_order')
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });

      if (onlyActive) {
        query = query.eq('is_active', true);
      }

      const { data, error } = await query;
      if (error) throw error;

      const rows = Array.isArray(data) ? data : [];
      if (myVersion === cacheVersion) {
        if (!onlyActive) {
          cachedMenus = rows;
          lastFetchedAt = now;
          cachedActiveMenus = null;
          activeFetchedAt = 0;
        } else if (!cachedMenus || now >= lastFetchedAt) {
          cachedActiveMenus = rows;
          activeFetchedAt = now;
        }
      }
      return rows;
    })();

    if (onlyActive) {
      inflightActive = reqPromise;
    } else {
      inflightAll = reqPromise;
    }

    try {
      const rows = await reqPromise;
      return rows.slice();
    } finally {
      if (onlyActive && inflightActive === reqPromise) {
        inflightActive = null;
      } else if (!onlyActive && inflightAll === reqPromise) {
        inflightAll = null;
      }
    }
  }

  function clearCache() {
    cacheVersion += 1;
    cachedMenus = null;
    lastFetchedAt = 0;
    cachedActiveMenus = null;
    activeFetchedAt = 0;
    inflightAll = null;
    inflightActive = null;
  }

  function buildSelectElement(menus, selectedValue, className) {
    const select = makeEl('select', { className: className || 'input' });
    const placeholder = makeEl('option', { value: '', textContent: '-- Pilih menu --' });
    select.appendChild(placeholder);

    const frag = document.createDocumentFragment();
    (menus || []).forEach((m) => {
      const opt = makeEl('option', { value: m.name, textContent: m.name });
      if (selectedValue && selectedValue === m.name) opt.selected = true;
      frag.appendChild(opt);
    });
    select.appendChild(frag);
    return select;
  }

  function openManagerModal(onUpdated) {
    const existing = document.getElementById('pmManagerBackdrop');
    if (existing) existing.remove();

    let isBusy = false;

    const backdrop = makeEl('div', {
      id: 'pmManagerBackdrop',
      style: {
        position: 'fixed',
        inset: '0',
        background: 'rgba(15, 23, 42, 0.5)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: '1200',
        padding: '0',
      },
    });

    const sheet = makeEl('div', {
      style: {
        width: '100%',
        maxWidth: '480px',
        maxHeight: '88vh',
        background: '#fff',
        borderRadius: '18px 18px 0 0',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        boxShadow: '0 -8px 30px rgba(15, 23, 42, 0.2)',
      },
    });

    const closeBtn = makeEl('button', {
      type: 'button',
      textContent: '×',
      ariaLabel: 'Tutup',
      style: {
        width: '40px',
        height: '40px',
        border: 'none',
        borderRadius: '999px',
        background: '#f1f5f9',
        fontSize: '22px',
        lineHeight: '1',
        cursor: 'pointer',
      },
      onClick: () => backdrop.remove(),
    });

    const header = makeEl('div', {
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '14px 16px',
        borderBottom: '1px solid #e2e8f0',
      },
    }, [
      makeEl('div', {}, [
        makeEl('div', { textContent: 'Kelola Menu Produk', style: { fontWeight: '700', fontSize: '16px', color: '#0f172a' } }),
        makeEl('div', { textContent: 'Harga tetap diketik manual saat transaksi.', style: { fontSize: '12px', color: '#64748b', marginTop: '2px' } }),
      ]),
      closeBtn,
    ]);

    const nameInput = makeEl('input', {
      type: 'text',
      className: 'input',
      maxLength: '100',
      placeholder: 'Nama menu baru (mis. Kopi Sanger)',
      style: { flex: '1', minWidth: '0' },
    });

    const addBtn = makeEl('button', {
      type: 'button',
      className: 'btn-primary',
      textContent: 'Tambah',
      style: { width: 'auto', flexShrink: '0', padding: '0 16px', minHeight: '42px', whiteSpace: 'nowrap' },
    });

    const statusMsg = makeEl('div', {
      style: { fontSize: '12px', color: '#dc2626', marginTop: '6px', minHeight: '16px' },
    });

    const formWrap = makeEl('div', {
      style: { padding: '12px 16px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' },
    }, [
      makeEl('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, [nameInput, addBtn]),
      statusMsg,
    ]);

    const listWrap = makeEl('div', {
      style: {
        padding: '12px 16px 24px',
        overflowY: 'auto',
        flex: '1',
      },
    });

    function showError(msg) {
      statusMsg.style.color = '#dc2626';
      statusMsg.textContent = msg || 'Terjadi kesalahan.';
    }

    function showInfo(msg) {
      statusMsg.style.color = '#15803d';
      statusMsg.textContent = msg || '';
    }

    function notifyUpdated() {
      clearCache();
      if (typeof onUpdated === 'function') {
        onUpdated();
      }
    }

    async function renderList() {
      listWrap.replaceChildren(
        makeEl('div', { textContent: 'Memuat daftar menu...', style: { textAlign: 'center', color: '#64748b', padding: '20px 0', fontSize: '13px' } })
      );
      try {
        const menus = await fetchMenus({ force: true, onlyActive: false });
        if (!menus.length) {
          listWrap.replaceChildren(
            makeEl('div', { textContent: 'Belum ada menu. Tambahkan menu pertama di atas.', style: { textAlign: 'center', color: '#64748b', padding: '20px 0', fontSize: '13px' } })
          );
          return;
        }

        const frag = document.createDocumentFragment();
        menus.forEach((item) => {
          const row = makeEl('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              padding: '10px 12px',
              marginBottom: '8px',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              background: item.is_active ? '#fff' : '#f8fafc',
            },
          });

          const left = makeEl('div', { style: { minWidth: '0', flex: '1' } }, [
            makeEl('div', {
              textContent: escapeText(item.name),
              style: {
                fontWeight: '600',
                fontSize: '14px',
                color: item.is_active ? '#0f172a' : '#94a3b8',
                textDecoration: item.is_active ? 'none' : 'line-through',
                overflowWrap: 'anywhere',
              },
            }),
            makeEl('div', {
              textContent: item.is_active ? 'Aktif' : 'Nonaktif',
              style: {
                fontSize: '11px',
                fontWeight: '600',
                color: item.is_active ? '#15803d' : '#64748b',
                marginTop: '2px',
              },
            }),
          ]);

          const btnStyle = {
            border: '1px solid #cbd5e1',
            background: '#fff',
            borderRadius: '8px',
            padding: '6px 8px',
            fontSize: '12px',
            minHeight: '34px',
            cursor: 'pointer',
          };

          const editBtn = makeEl('button', {
            type: 'button',
            textContent: 'Edit',
            style: btnStyle,
            onClick: async () => {
              if (isBusy) return;
              const nextName = window.prompt('Ubah nama menu:', item.name);
              if (nextName == null) return;
              const trimmed = nextName.trim();
              if (!trimmed) return showError('Nama menu tidak boleh kosong.');
              isBusy = true;
              try {
                const sb = getClient();
                const { error } = await sb
                  .from('product_menus')
                  .update({ name: trimmed, updated_at: new Date().toISOString() })
                  .eq('id', item.id);
                if (error) throw error;
                showInfo('Menu berhasil diubah.');
                notifyUpdated();
                await renderList();
              } catch (err) {
                showError(err && err.message && err.message.includes('duplicate') ? 'Nama menu sudah ada.' : (err.message || 'Gagal mengubah menu.'));
              } finally {
                isBusy = false;
              }
            },
          });

          const toggleBtn = makeEl('button', {
            type: 'button',
            textContent: item.is_active ? 'Nonaktif' : 'Aktifkan',
            style: btnStyle,
            onClick: async () => {
              if (isBusy) return;
              isBusy = true;
              try {
                const sb = getClient();
                const { error } = await sb
                  .from('product_menus')
                  .update({ is_active: !item.is_active, updated_at: new Date().toISOString() })
                  .eq('id', item.id);
                if (error) throw error;
                showInfo(item.is_active ? 'Menu dinonaktifkan.' : 'Menu diaktifkan.');
                notifyUpdated();
                await renderList();
              } catch (err) {
                showError(err.message || 'Gagal memperbarui status.');
              } finally {
                isBusy = false;
              }
            },
          });

          const delBtn = makeEl('button', {
            type: 'button',
            textContent: 'Hapus',
            style: Object.assign({}, btnStyle, { borderColor: '#fecaca', color: '#b91c1c', background: '#fef2f2' }),
            onClick: async () => {
              if (isBusy) return;
              if (!window.confirm('Hapus menu "' + item.name + '"? Riwayat nota lama tidak akan berubah.')) return;
              isBusy = true;
              try {
                const sb = getClient();
                const { error } = await sb.from('product_menus').delete().eq('id', item.id);
                if (error) throw error;
                showInfo('Menu dihapus.');
                notifyUpdated();
                await renderList();
              } catch (err) {
                showError(err.message || 'Gagal menghapus menu.');
              } finally {
                isBusy = false;
              }
            },
          });

          const actions = makeEl('div', { style: { display: 'flex', gap: '4px', flexShrink: '0' } }, [editBtn, toggleBtn, delBtn]);
          row.appendChild(left);
          row.appendChild(actions);
          frag.appendChild(row);
        });

        listWrap.replaceChildren(frag);
      } catch (err) {
        const retryBtn = makeEl('button', {
          type: 'button',
          textContent: 'Coba lagi',
          className: 'btn-secondary',
          style: { marginTop: '8px' },
          onClick: () => renderList(),
        });
        listWrap.replaceChildren(
          makeEl('div', { style: { textAlign: 'center', padding: '20px 0' } }, [
            makeEl('div', { textContent: 'Gagal memuat menu: ' + (err.message || ''), style: { color: '#dc2626', fontSize: '13px' } }),
            retryBtn,
          ])
        );
      }
    }

    async function handleAdd() {
      if (isBusy) return;
      const val = nameInput.value.trim();
      if (!val) {
        showError('Nama menu wajib diisi.');
        nameInput.focus();
        return;
      }
      isBusy = true;
      addBtn.disabled = true;
      addBtn.textContent = '...';
      try {
        const sb = getClient();
        if (!sb || typeof sb.from !== 'function') {
          throw new Error('Koneksi Supabase belum siap. Muat ulang halaman lalu coba lagi.');
        }
        const { error } = await sb.from('product_menus').insert({ name: val, is_active: true });
        if (error) throw error;
        nameInput.value = '';
        showInfo('Menu "' + val + '" ditambahkan.');
        notifyUpdated();
        await renderList();
      } catch (err) {
        showError(err && err.message && err.message.includes('duplicate') ? 'Nama menu sudah ada.' : (err.message || 'Gagal menambah menu.'));
      } finally {
        isBusy = false;
        addBtn.disabled = false;
        addBtn.textContent = 'Tambah';
      }
    }

    addBtn.addEventListener('click', handleAdd);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAdd();
      }
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.remove();
    });

    sheet.appendChild(header);
    sheet.appendChild(formWrap);
    sheet.appendChild(listWrap);
    backdrop.appendChild(sheet);
    document.body.appendChild(backdrop);

    renderList();
  }

  function createSelectElement(selectedValue, className) {
    const select = makeEl('select', { className: className || 'input' });
    const fillOptions = (menus) => {
      const prev = select.value || selectedValue || '';
      select.replaceChildren();
      select.appendChild(makeEl('option', { value: '', textContent: '-- Pilih menu --' }));
      let found = false;
      (menus || []).forEach((m) => {
        const opt = makeEl('option', { value: m.name, textContent: m.name });
        if (prev && prev === m.name) {
          opt.selected = true;
          found = true;
        }
        select.appendChild(opt);
      });
      if (prev && !found) {
        const legacy = makeEl('option', { value: prev, textContent: prev + ' (menu lama)' });
        legacy.selected = true;
        select.appendChild(legacy);
      }
    };

    if (cachedMenus && (!cachedActiveMenus || lastFetchedAt >= activeFetchedAt)) {
      fillOptions(cachedMenus.filter((m) => m.is_active));
    } else if (cachedActiveMenus) {
      fillOptions(cachedActiveMenus.slice());
    } else {
      select.appendChild(makeEl('option', { value: selectedValue || '', textContent: selectedValue || 'Memuat menu...' }));
    }

    fetchMenus({ onlyActive: true })
      .then((menus) => fillOptions(menus))
      .catch(() => {
        if (!select.options.length) {
          select.appendChild(makeEl('option', { value: '', textContent: 'Gagal memuat menu' }));
        }
      });

    return select;
  }

  window.ProductMenu = {
    fetchMenus,
    clearCache,
    buildSelectElement,
    createSelectElement,
    openManagerModal,
  };
})();
