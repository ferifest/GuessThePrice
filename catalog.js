/* Shared catalog rules: browser + validation CLI. */
(function (root) {
  'use strict';
  const fields = ['country', 'region', 'city', 'district'];
  const currencies = ['RUB', 'USD', 'GEL'];
  const pinned = { country: ['Россия', 'Грузия'], region: [], city: ['Москва', 'Батуми'], district: [] };
  const names = { russia: 'Россия', ru: 'Россия', georgia: 'Грузия', ge: 'Грузия', moscow: 'Москва', batumi: 'Батуми', adjara: 'Аджария', khimshiashvili: 'Химшиашвили', bagrationi: 'Багратиони', javakhishvili: 'Джавахишвили' };
  const clean = s => typeof s === 'string' ? s.trim().replace(/\s+/g, ' ') : '';
  const key = s => clean(s).normalize('NFKC').toLocaleLowerCase('ru');
  const label = s => Object.hasOwn(names, key(s)) ? names[key(s)] : clean(s);
  const hasPhotos = row => row.images.length > 0;
  function url(value) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed : null;
    } catch { return null; }
  }
  function canonical(value) {
    const parsed = url(value);
    if (!parsed) return '';
    for (const param of [...parsed.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|yclid$|ref$)/i.test(param)) parsed.searchParams.delete(param);
    }
    parsed.searchParams.sort();
    return parsed.host.replace(/^www\./, '') + parsed.pathname.replace(/\/+$/, '') + parsed.search;
  }
  function normalize(records) {
    if (!Array.isArray(records)) throw new Error('Каталог должен быть массивом.');
    const normalized = records.map((row, i) => {
      const fail = field => { throw new Error(`Строка ${i + 1}: проверьте поле ${field}.`); };
      if (!row || typeof row !== 'object' || Array.isArray(row)) fail('объявление');
      for (const field of ['id', 'title', 'country', 'city', 'source']) if (!clean(row[field])) fail(field);
      if (!canonical(row.sourceUrl) || !url(row.sourceUrl).pathname.replace(/\//g, '') && !url(row.sourceUrl).search) fail('sourceUrl');
      if (!currencies.includes(row.currency)) fail('currency');
      if (!['apartment', 'house'].includes(row.kind)) fail('kind');
      if (typeof row.price !== 'number' || !Number.isFinite(row.price) || row.price <= 0 || row.price > Number.MAX_SAFE_INTEGER) fail('price');
      if (row.area != null && (typeof row.area !== 'number' || !Number.isFinite(row.area) || row.area <= 0)) fail('area');
      if (!Array.isArray(row.images) || row.images.some(image => !url(image))) fail('images');
      if (row.status != null && !['unverified', 'active', 'unavailable'].includes(row.status)) fail('status');
      if (row.lastChecked != null && (!/^\d{4}-\d{2}-\d{2}$/.test(row.lastChecked) || !Number.isFinite(Date.parse(row.lastChecked)) || new Date(row.lastChecked).toISOString().slice(0, 10) !== row.lastChecked)) fail('lastChecked');
      return { ...row, id: clean(row.id), country: label(row.country), region: label(clean(row.region).split(',')[0]), city: label(row.city), districtLabel: label(clean(row.district).split(' · ')[0]), images: [...new Set(row.images)] };
    });
    // Connected aliases: duplicateOf can reference a record across sources after editorial review.
    const parent = new Map();
    function find(x) {
      while (parent.has(x)) x = parent.get(x);
      return x;
    }
    function bind(a, b) {
      const left = find(a), right = find(b);
      if (left !== right) parent.set(right, left);
    }
    for (const row of normalized) {
      if (clean(row.duplicateOf)) bind('id:' + row.duplicateOf.trim(), 'id:' + row.id);
      bind('url:' + canonical(row.sourceUrl), 'id:' + row.id);
    }
    const groups = new Map();
    function priority(a, b) {
      return (b.lastChecked || '').localeCompare(a.lastChecked || '') || Number(!b.duplicateOf) - Number(!a.duplicateOf) || Number(hasPhotos(b)) - Number(hasPhotos(a));
    }
    for (const row of normalized) {
      const id = find('id:' + row.id), current = groups.get(id);
      if (!current || priority(row, current) < 0) groups.set(id, row);
    }
    return [...groups.values()].filter(row => row.status !== 'unavailable');
  }
  const geo = (row, field) => field === 'district' ? row.districtLabel : row[field];
  function base(rows, filters) {
    return rows.filter(row => (!filters.kind || filters.kind === 'all' || row.kind === filters.kind) && (!filters.withoutMoscow || row.city !== 'Москва') && (!filters.photosOnly || hasPhotos(row)) && (!filters.source || row.source === filters.source));
  }
  function selection(rows, filters, top = fields.length) {
    return rows.filter(row => fields.slice(0, top).every(field => !filters[field] || key(geo(row, field) || 'Не указано') === filters[field]));
  }
  function options(rows, field) {
    const result = new Map(pinned[field].map(name => [key(name), { name, count: 0, value: key(name) }]));
    for (const row of rows) {
      const name = geo(row, field) || 'Не указано';
      const value = key(name);
      if (!result.has(value)) result.set(value, { name, count: 0, value });
      result.get(value).count++;
    }
    return [...result.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }
  function playable(rows, mode) {
    if (mode !== 'compare') return rows;
    const prices = new Map();
    rows.forEach(row => {
      if (!prices.has(row.currency)) prices.set(row.currency, new Set());
      prices.get(row.currency).add(row.price);
    });
    return rows.filter(row => prices.get(row.currency).size > 1);
  }
  function deck(rows, mode, random = Math.random) {
    const shuffled = playable(rows, mode).slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled.slice(0, mode === 'compare' ? 15 : 5).map((item, i) => {
      if (mode !== 'compare') return { item };
      const eligible = other => other.currency === item.currency && other.price !== item.price;
      const previous = shuffled[i - 1];
      const others = shuffled.filter(eligible);
      return { item, reference: previous && eligible(previous) ? previous : others[Math.floor(random() * others.length)] };
    });
  }
  const api = { fields, normalize, hasPhotos, base, selection, options, playable, deck };
  if (typeof module !== 'undefined') module.exports = api;
  else root.GTPCatalog = api;
})(globalThis);
