(function (global) {
  'use strict';

  const DEFAULT_LIMIT = 25;
  const MAX_LIMIT = 100;

  function buildPagedQuery(query, opts) {
    const o = opts || {};
    const page = Math.max(1, Number(o.page) || 1);
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number(o.limit) || DEFAULT_LIMIT));
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let q = query;
    if (o.columns && typeof q.select === 'function') q = q.select(o.columns);
    if (o.orderBy && typeof q.order === 'function') q = q.order(o.orderBy, { ascending: Boolean(o.ascending) });
    if (typeof q.range === 'function') q = q.range(from, to);
    return q;
  }

  function renderBatch(container, rows, createRowFn, opts) {
    if (!container || typeof createRowFn !== 'function') return;
    const o = opts || {};
    const maxNodes = Number(o.maxNodes) || 100;
    const list = Array.isArray(rows) ? rows.slice(0, maxNodes) : [];
    const frag = document.createDocumentFragment();

    for (let i = 0; i < list.length; i += 1) {
      const node = createRowFn(list[i], i);
      if (node) frag.appendChild(node);
    }

    if (typeof container.replaceChildren === 'function') {
      container.replaceChildren(frag);
    } else {
      container.innerHTML = '';
      container.appendChild(frag);
    }
  }

  function debounce(fn, waitMs) {
    let timer = null;
    const delay = Number(waitMs) || 250;
    return function debounced() {
      const ctx = this;
      const args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, delay);
    };
  }

  global.BKPerf = { buildPagedQuery: buildPagedQuery, renderBatch: renderBatch, debounce: debounce };
})(window);
