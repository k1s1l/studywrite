'use strict';
/* StudyWrite — панель администратора. Без сборки и зависимостей; весь пользовательский текст вставляется через textContent. */

const $app = document.getElementById('app');
const state = { meta: null, user: null, stats: null };

// ── утилиты ────────────────────────────────────────────────
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const money = (minor) => {
  const g = Math.floor(Math.abs(minor) / 100), k = Math.abs(minor) % 100;
  return (minor < 0 ? '-' : '') + g.toLocaleString('ru-RU') + (k ? ',' + String(k).padStart(2, '0') : '') + ' грн';
};
const dt = (s) => (s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const userName = (u) => (u.username ? '@' + u.username : [u.firstName, u.lastName].filter(Boolean).join(' ') || 'id ' + u.telegramId);

function toast(text, isErr) {
  const t = h('div', { class: 'toast' + (isErr ? ' err' : '') }, text);
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), isErr ? 6000 : 3000);
}

async function api(method, url, body, isForm) {
  const opts = { method, headers: { 'X-Requested-With': 'studywrite' }, credentials: 'same-origin' };
  if (body !== undefined) {
    if (isForm) opts.body = body;
    else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  }
  const res = await fetch('/api' + url, opts);
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && !url.startsWith('/auth/login')) { state.user = null; location.hash = '#/login'; throw new Error('Требуется вход'); }
  if (!res.ok) throw new Error(data?.error || 'Ошибка ' + res.status);
  return data;
}
const get = (u) => api('GET', u);
const post = (u, b) => api('POST', u, b ?? {});
const put = (u, b) => api('PUT', u, b);
const del = (u) => api('DELETE', u);
async function act(fn, okText) {
  try { const r = await fn(); if (okText) toast(okText); return r; }
  catch (e) { toast(e.message, true); return undefined; }
}

const STATUS_COLOR = { AWAITING_CONFIRMATION: 'gray', AWAITING_FILE_REVIEW: 'amber', CONFIRMED: '', QUEUED: '', PROCESSING: '', AWAITING_RESULT_REVIEW: 'amber', COMPLETED: 'green', CANCELLED: 'red' };
const statusLabel = (c) => state.meta.statuses.find((s) => s.code === c)?.label || c;
const statusBadge = (c) => h('span', { class: 'badge ' + (STATUS_COLOR[c] || '') }, statusLabel(c));
const JOB_LABEL = { PREPARING: 'Подготовка', NEEDS_REVIEW: 'Нужна ручная проверка', READY: 'Готово к печати', QUEUED: 'В очереди', RUNNING: 'Печатается', COMPLETED: 'Выполнено', FAILED: 'Ошибка', CANCELLED: 'Отменено' };
const JOB_COLOR = { NEEDS_REVIEW: 'amber', READY: 'green', FAILED: 'red', CANCELLED: 'gray', COMPLETED: 'green' };
const jobBadge = (s) => h('span', { class: 'badge ' + (JOB_COLOR[s] || '') }, JOB_LABEL[s] || s);

function modal(title, bodyEl, buttons) {
  const bg = h('div', { class: 'modal-bg', onclick: (e) => e.target === bg && bg.remove() });
  const m = h('div', { class: 'modal', role: 'dialog', 'aria-label': title }, h('h2', null, title), bodyEl, h('div', { class: 'row end' }, buttons(() => bg.remove())));
  bg.append(m);
  document.body.append(bg);
  return bg;
}
const confirmBox = (text, onYes) => modal('Подтвердите действие', h('p', null, text), (close) => [
  h('button', { onclick: close }, 'Отмена'),
  h('button', { class: 'primary', onclick: () => { close(); onYes(); } }, 'Да'),
]);

// ── каркас и маршрутизация ─────────────────────────────────
const NAV = [
  ['#/dashboard', '📊', 'Обзор'],
  ['#/orders', '📦', 'Заказы'],
  ['#/plotter', '🖨️', 'Плоттер'],
  ['#/tariffs', '💰', 'Тарифы'],
  ['#/catalog', '📚', 'Каталог'],
  ['#/users', '👥', 'Пользователи'],
  ['#/support', '💬', 'Поддержка'],
];

function shell(active, content) {
  const side = h('aside', { class: 'sidebar', id: 'sidebar' },
    h('div', { class: 'brand' }, h('div', { class: 'brand-mark' }, '✍'), 'StudyWrite'),
    h('nav', { class: 'nav' }, NAV.map(([href, icon, label]) => h('a', { href, class: href === active ? 'active' : '', onclick: () => side.classList.remove('open') }, icon + ' ' + label))),
    h('div', { class: 'spacer' }),
    h('div', { class: 'small muted', style: null }, state.user ? 'Вы вошли как ' + state.user : ''),
    h('button', { onclick: async () => { await post('/auth/logout'); state.user = null; location.hash = '#/login'; } }, 'Выйти'),
  );
  const top = h('div', { class: 'topbar' }, h('button', { 'aria-label': 'Меню', onclick: () => side.classList.toggle('open') }, '☰'), h('strong', null, 'StudyWrite'));
  $app.replaceChildren(h('div', { class: 'shell' }, side, h('div', null, top, h('main', { class: 'main' }, content))));
}
const head = (title, sub, ...actions) => h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), sub && h('div', { class: 'muted' }, sub)), h('div', { class: 'row' }, actions));

const routes = [
  [/^#\/login$/, renderLogin],
  [/^#\/dashboard$/, renderDashboard],
  [/^#\/orders$/, renderOrders],
  [/^#\/orders\/(\d+)$/, renderOrder],
  [/^#\/plotter$/, renderPlotter],
  [/^#\/tariffs$/, renderTariffs],
  [/^#\/catalog$/, renderCatalog],
  [/^#\/users$/, renderUsers],
  [/^#\/support$/, renderSupport],
];

async function route() {
  const hash = location.hash || '#/dashboard';
  try {
    if (!state.user && hash !== '#/login') {
      try { state.user = (await get('/auth/me')).username; } catch { return void (location.hash = '#/login'); }
    }
    if (state.user && !state.meta) state.meta = await get('/meta');
    for (const [re, fn] of routes) {
      const m = re.exec(hash);
      if (m) return await fn(...m.slice(1));
    }
    location.hash = '#/dashboard';
  } catch (e) {
    if (e.message !== 'Требуется вход') $app.replaceChildren(h('div', { class: 'main' }, h('div', { class: 'card' }, 'Ошибка: ' + e.message)));
  }
}
window.addEventListener('hashchange', route);

// ── вход ───────────────────────────────────────────────────
function renderLogin() {
  const err = h('div', { class: 'error', role: 'alert' });
  const u = h('input', { id: 'u', autocomplete: 'username', required: true, value: 'admin' });
  const p = h('input', { id: 'p', type: 'password', autocomplete: 'current-password', required: true });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    try { const r = await post('/auth/login', { username: u.value, password: p.value }); state.user = r.username; location.hash = '#/dashboard'; }
    catch (ex) { err.textContent = ex.message; }
  } },
    h('div', { class: 'field' }, h('label', { for: 'u' }, 'Логин'), u),
    h('div', { class: 'field' }, h('label', { for: 'p' }, 'Пароль'), p),
    h('button', { class: 'primary', type: 'submit' }, 'Войти'), err);
  $app.replaceChildren(h('div', { class: 'login' }, h('div', { class: 'card' }, h('div', { class: 'brand' }, h('div', { class: 'brand-mark' }, '✍'), 'StudyWrite'), h('p', { class: 'muted' }, 'Панель администратора'), form)));
  p.focus();
}

// ── обзор ──────────────────────────────────────────────────
async function renderDashboard() {
  const s = await get('/stats');
  const stat = (label, value, hint, accent) => h('div', { class: 'card stat' + (accent ? ' accent' : '') }, h('div', { class: 'label' }, label), h('div', { class: 'value mono' }, value), hint && h('div', { class: 'hint' }, hint));
  const max = Math.max(1, ...s.daily.map((d) => d.revenueMinor));
  const bars = h('div', { class: 'bars', role: 'img', 'aria-label': 'Выручка по дням за 14 дней' }, s.daily.map((d) => {
    const b = h('div', { class: 'bar' + (d.revenueMinor ? '' : ' zero'), title: `${d.date}: ${money(d.revenueMinor)} (${d.orders} зак.)` });
    b.style.height = Math.max(2, (d.revenueMinor / max) * 100) + '%';
    return b;
  }));
  const labels = h('div', { class: 'bar-labels' }, s.daily.map((d) => h('span', null, d.date.slice(8))));
  const statusRows = state.meta.statuses.map((st) => h('tr', { class: 'click', onclick: () => (location.hash = '#/orders?status=' + st.code) }, h('td', null, statusBadge(st.code)), h('td', { class: 'num' }, s.byStatus[st.code] || 0)));
  shell('#/dashboard', [
    head('Обзор', 'Заказы и выручка'),
    h('div', { class: 'grid cols-4' },
      stat('Общая выручка', money(s.revenueMinor), `${s.completedOrders} выполненных заказов`, true),
      stat('В работе', money(s.pipelineMinor), `${s.pipelineOrders} активных заказов`),
      stat('Заказов сегодня', s.orders.today, 'с начала дня'),
      stat('За неделю / месяц', `${s.orders.week} / ${s.orders.month}`, `всего ${s.orders.total}`)),
    h('div', { class: 'grid cols-main', style: null },
      h('div', { class: 'card' }, h('h2', null, 'Выручка по дням (выполненные заказы)'), bars, labels),
      h('div', { class: 'card' }, h('h2', null, 'По статусам'), h('table', null, h('tbody', null, statusRows)))),
    h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('h2', null, 'Предметы'),
        s.byCategory.length ? h('table', null, h('thead', null, h('tr', null, h('th', null, 'Предмет'), h('th', { class: 'num' }, 'Заказов'), h('th', { class: 'num' }, 'Сумма'))),
          h('tbody', null, s.byCategory.map((c) => h('tr', null, h('td', null, c.name), h('td', { class: 'num' }, c.orders), h('td', { class: 'num' }, money(c.revenueMinor)))))) : h('div', { class: 'empty' }, 'Пока нет заказов')),
      h('div', { class: 'card stat' }, h('h2', null, 'Пользователи'), h('div', { class: 'value' }, s.users.total), h('div', { class: 'hint' }, `новых в этом месяце: ${s.users.newThisMonth}`))),
  ]);
}

// ── заказы ─────────────────────────────────────────────────
async function renderOrders() {
  const params = new URLSearchParams((location.hash.split('?')[1] || ''));
  const q = { status: params.get('status') || '', q: params.get('q') || '', page: Number(params.get('page') || 1) };
  const go = (patch) => { const n = { ...q, ...patch }; const sp = new URLSearchParams(); for (const [k, v] of Object.entries(n)) if (v && !(k === 'page' && v === 1)) sp.set(k, v); location.hash = '#/orders' + (sp.toString() ? '?' + sp : ''); };
  const [data, stats] = await Promise.all([get('/orders?' + new URLSearchParams({ ...(q.status && { status: q.status }), ...(q.q && { q: q.q }), page: q.page })), get('/stats')]);
  const search = h('input', { type: 'search', placeholder: '№ заказа, @username или имя', value: q.q, 'aria-label': 'Поиск', onkeydown: (e) => e.key === 'Enter' && go({ q: search.value, page: 1 }) });
  const chips = [h('button', { class: 'chip' + (!q.status ? ' active' : ''), onclick: () => go({ status: '', page: 1 }) }, `Все (${stats.orders.total})`),
    ...state.meta.statuses.map((s) => h('button', { class: 'chip' + (q.status === s.code ? ' active' : ''), onclick: () => go({ status: s.code, page: 1 }) }, `${s.label} (${stats.byStatus[s.code] || 0})`))];
  const rows = data.items.map((o) => h('tr', { class: 'click', onclick: () => (location.hash = '#/orders/' + o.id) },
    h('td', null, h('strong', null, '#' + o.id)), h('td', null, userName(o.user)), h('td', null, `${o.category.emoji} ${o.category.name}`),
    h('td', { class: 'num' }, o.pages), h('td', { class: 'num' }, money(o.priceMinor)), h('td', null, statusBadge(o.status)),
    h('td', null, o.plotJob ? jobBadge(o.plotJob.status) : '—'), h('td', { class: 'muted small' }, dt(o.createdAt))));
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  shell('#/orders', [
    head('Заказы', `Найдено: ${data.total}`),
    h('div', { class: 'row', }, h('div', { class: 'grow' }, search), h('button', { class: 'primary', onclick: () => go({ q: search.value, page: 1 }) }, 'Найти')),
    h('div', { class: 'chips' }, chips),
    h('div', { class: 'card table-wrap' }, rows.length ? h('table', null,
      h('thead', null, h('tr', null, ['Заказ', 'Клиент', 'Предмет', 'Стр.', 'Сумма', 'Статус', 'Файл (плоттер)', 'Создан'].map((t, i) => h('th', { class: i === 3 || i === 4 ? 'num' : '' }, t)))), h('tbody', null, rows)) : h('div', { class: 'empty' }, 'Заказов не найдено')),
    h('div', { class: 'pager' }, h('button', { disabled: q.page <= 1, onclick: () => go({ page: q.page - 1 }) }, '← Назад'), h('span', { class: 'muted' }, `Страница ${data.page} из ${pages}`), h('button', { disabled: q.page >= pages, onclick: () => go({ page: q.page + 1 }) }, 'Далее →')),
  ]);
}

async function renderOrder(id) {
  const o = await get('/orders/' + id);
  const reload = () => renderOrder(id);
  const next = state.meta.transitions[o.status] || [];
  const file = o.files[0];
  const bd = o.priceBreakdown;

  // файл
  const fileView = !file ? h('div', { class: 'empty' }, 'Файл отсутствует') : [
    file.ext === 'pdf' ? h('iframe', { class: 'preview', src: `/api/orders/${o.id}/files/${file.id}`, title: 'Просмотр PDF' })
      : file.ext === 'docx' ? h('div', { class: 'notice' }, 'DOCX нельзя показать в браузере — скачайте файл.')
      : h('img', { class: 'preview-img', src: `/api/orders/${o.id}/files/${file.id}`, alt: file.originalName }),
    h('div', { class: 'row small', }, h('span', null, file.originalName), h('span', { class: 'muted' }, `${(file.sizeBytes / 1024).toFixed(0)} КБ · страниц в файле: ${file.detectedPages ?? 'не определено'}`),
      h('a', { class: 'btn sm', href: `/api/orders/${o.id}/files/${file.id}`, target: '_blank', rel: 'noopener' }, 'Открыть / скачать')),
  ];

  // плоттер
  const job = o.plotJob;
  const reasons = job?.reasons || [];
  const plotterCard = h('div', { class: 'card' }, h('h2', null, 'Подготовка к плоттеру'),
    !job ? h('div', { class: 'muted' }, 'Файл ещё не анализировался') : [
      h('div', { class: 'row' }, jobBadge(job.status), h('span', { class: 'muted small' }, `адаптер: ${job.adapter || '—'} · страниц: ${job.donePages}/${job.totalPages ?? '?'}`)),
      h('div', { style: null }, reasons.length ? reasons.map((r) => h('div', { class: 'reason ' + r.severity }, (r.severity === 'blocking' ? '⛔ ' : '⚠️ ') + r.message)) : h('p', { class: 'muted' }, 'Замечаний нет: файл полностью состоит из векторных траекторий в пределах полей.')),
      job.error && h('div', { class: 'reason blocking' }, 'Ошибка: ' + job.error),
      job.reviewedBy && h('div', { class: 'small muted' }, `Проверено вручную: ${job.reviewedBy}, ${dt(job.reviewedAt)}`),
      h('div', { class: 'row' },
        job.status === 'NEEDS_REVIEW' && h('button', { class: 'primary', onclick: () => confirmBox('Вы проверили файл и берёте на себя ответственность за его содержимое (формулы, чертежи, координаты)?', async () => { if (await act(() => post(`/orders/${id}/plotter/approve`), 'Файл одобрен')) reload(); }) }, '✔ Одобрить после ручной проверки'),
        h('button', { onclick: async () => { if (await act(() => post(`/orders/${id}/plotter/prepare`), 'Анализ выполнен заново')) reload(); } }, 'Перепроверить файл'),
        job.status === 'FAILED' && h('button', { onclick: async () => { if (await act(() => post(`/plotter/jobs/${id}/retry`), 'Задача возвращена в очередь')) reload(); } }, 'Повторить печать')),
      (job.analysis?.pages?.length && job.analysis.kind === 'pdf') ? [h('h3', null, 'Страницы (SVG-превью, размеры в мм)'),
        h('div', { class: 'pages' }, job.analysis.pages.map((p) => h('div', { class: 'page-thumb' },
          h('img', { src: `/api/orders/${id}/plotter/pages/${p.page}.svg`, alt: 'Страница ' + p.page, loading: 'lazy' }),
          h('div', { class: 'small' }, `Стр. ${p.page}: ${p.pathCount} траекторий`), h('div', { class: 'small muted' }, `${p.widthMm}×${p.heightMm}${p.textOps ? ' · текст' : ''}${p.outOfBounds ? ' · за полями' : ''}`),
          h('a', { class: 'small', href: `/api/orders/${id}/plotter/pages/${p.page}.svg?download=1` }, 'Экспорт SVG'))))] : null,
    ]);

  // статус
  const note = h('input', { placeholder: 'Комментарий / причина (необязательно)', maxlength: 500 });
  const setStatus = (st) => async () => {
    const run = async () => { if (await act(() => post(`/orders/${id}/status`, { status: st, note: note.value || undefined }), 'Статус: ' + statusLabel(st))) reload(); };
    if (st === 'CANCELLED') confirmBox('Отменить заказ? Клиент получит уведомление.', run); else run();
  };
  const statusCard = h('div', { class: 'card' }, h('h2', null, 'Статус заказа'), h('div', { class: 'row' }, statusBadge(o.status)),
    next.length ? [h('div', { class: 'field' }, h('label', null, 'Комментарий'), note), h('div', { class: 'row' }, next.map((st) => h('button', { class: st === 'CANCELLED' ? 'danger' : st === next[0] ? 'primary' : '', onclick: setStatus(st) }, '→ ' + statusLabel(st))))]
      : h('p', { class: 'muted' }, 'Заказ завершён — статус изменить нельзя.'));

  // цена
  const priceIn = h('input', { type: 'number', min: 0, step: '0.01', value: (o.priceMinor / 100).toFixed(2), 'aria-label': 'Новая стоимость, грн' });
  const reasonIn = h('input', { placeholder: 'Причина изменения', maxlength: 300 });
  const locked = ['COMPLETED', 'CANCELLED'].includes(o.status);
  const priceCard = h('div', { class: 'card' }, h('h2', null, 'Стоимость'),
    h('table', null, h('tbody', null, bd.lines.map((l) => h('tr', null, h('td', null, l.label + (l.kind === 'surcharge' ? ' (доплата)' : '')), h('td', { class: 'num' }, l.kind === 'base' ? `${l.pages} стр.` : `${l.pages} × ${money(l.unitMinor)}`), h('td', { class: 'num' }, money(l.totalMinor)))),
      h('tr', null, h('td', null, h('strong', null, 'Итого по прайсу')), h('td'), h('td', { class: 'num' }, h('strong', null, money(bd.totalMinor)))))),
    o.priceOverridden && h('div', { class: 'notice' }, 'Цена скорректирована вручную: ' + money(o.priceMinor)),
    !locked && h('div', { class: 'row' }, h('div', { class: 'grow' }, priceIn), h('div', { class: 'grow' }, reasonIn),
      h('button', { onclick: async () => { const v = Math.round(parseFloat(priceIn.value) * 100); if (!Number.isFinite(v) || v < 0) return toast('Некорректная сумма', true); if (await act(() => post(`/orders/${id}/price`, { priceMinor: v, reason: reasonIn.value || undefined }), 'Цена обновлена')) reload(); } }, 'Изменить')));

  // фото результата
  const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg', multiple: true, 'aria-label': 'Фото результата' });
  const photosCard = h('div', { class: 'card' }, h('h2', null, 'Фото результата'),
    h('p', { class: 'muted small' }, 'Прикрепите фото до перевода в «Выполнен» — бот отправит их клиенту вместе с уведомлением о завершении.'),
    o.photos.length ? h('div', { class: 'photos' }, o.photos.map((p) => h('div', { class: 'photo' }, h('img', { src: `/api/orders/${id}/photos/${p.id}`, alt: 'Фото результата' }),
      !p.sentAt ? h('button', { class: 'sm danger', 'aria-label': 'Удалить', onclick: async () => { if (await act(() => del(`/orders/${id}/photos/${p.id}`))) reload(); } }, '×') : h('span', { class: 'badge green' }, 'отправлено')))) : h('p', { class: 'muted' }, 'Фото пока нет'),
    o.status !== 'CANCELLED' && h('div', { class: 'row' }, h('div', { class: 'grow' }, fileIn), h('button', { onclick: async () => {
      if (!fileIn.files.length) return toast('Выберите фото', true);
      const fd = new FormData(); for (const f of fileIn.files) fd.append('photos', f);
      if (await act(() => api('POST', `/orders/${id}/photos`, fd, true), 'Фото загружены')) reload();
    } }, 'Загрузить')));

  // история
  const historyCard = h('div', { class: 'card' }, h('h2', null, 'История'), h('ul', { class: 'timeline' }, o.history.map((x) => h('li', null,
    h('div', null, x.fromStatus === x.toStatus ? 'Изменение' : statusLabel(x.toStatus)),
    h('div', { class: 'small muted' }, `${dt(x.createdAt)} · ${x.actor === 'ADMIN' ? x.actorLabel || 'админ' : x.actor === 'USER' ? 'клиент' : x.actor === 'PLOTTER' ? 'плоттер' : 'система'}${x.note ? ' — ' + x.note : ''}`)))));

  const info = h('div', { class: 'card' }, h('h2', null, 'Заказ'), h('dl', { class: 'kv' },
    h('dt', null, 'Клиент'), h('dd', null, userName(o.user), ' ', h('span', { class: 'muted small' }, 'tg id ' + o.user.telegramId)),
    h('dt', null, 'Предмет'), h('dd', null, `${o.category.emoji} ${o.category.name}`),
    h('dt', null, 'Оформление'), h('dd', null, `${o.service.emoji} ${o.service.name}`),
    h('dt', null, 'Страниц'), h('dd', null, `${o.pages}` + [o.tablePages && `таблицы: ${o.tablePages}`, o.schemePages && `чертежи/схемы: ${o.schemePages}`, o.graphPages && `графики: ${o.graphPages}`].filter(Boolean).map((t) => ' · ' + t).join('')),
    h('dt', null, 'Пожелания'), h('dd', null, o.comment || '—'),
    h('dt', null, 'Создан'), h('dd', null, dt(o.createdAt))));

  shell('#/orders', [
    head('Заказ #' + o.id, null, h('a', { class: 'btn', href: '#/orders' }, '← К списку')),
    h('div', { class: 'grid cols-main' },
      h('div', { class: 'grid' }, info, h('div', { class: 'card' }, h('h2', null, 'Загруженный файл'), fileView), plotterCard),
      h('div', { class: 'grid' }, statusCard, priceCard, photosCard, historyCard)),
  ]);
}

// ── плоттер ────────────────────────────────────────────────
async function renderPlotter() {
  const [st, jobs] = await Promise.all([get('/plotter/status'), get('/plotter/jobs')]);
  const isMock = st.device.adapter === 'mock';
  const rows = jobs.map((j) => h('tr', { class: 'click', onclick: () => (location.hash = '#/orders/' + j.orderId) },
    h('td', null, h('strong', null, '#' + j.orderId)), h('td', null, j.order.user.username ? '@' + j.order.user.username : j.order.user.firstName || '—'), h('td', null, jobBadge(j.status)),
    h('td', { class: 'num' }, `${j.donePages}/${j.totalPages ?? '?'}`), h('td', null, j.analysis?.autoPlottable ? 'авто' : 'вручную'), h('td', { class: 'small muted' }, dt(j.queuedAt || j.createdAt)),
    h('td', null, j.status === 'FAILED' ? h('button', { class: 'sm', onclick: async (e) => { e.stopPropagation(); if (await act(() => post(`/plotter/jobs/${j.orderId}/retry`), 'В очереди')) renderPlotter(); } }, 'Повторить') : '')));
  shell('#/plotter', [
    head('Плоттер', 'Очередь заданий и состояние устройства'),
    isMock && h('div', { class: 'notice' }, 'Подключён тестовый адаптер (MockPlotterAdapter): печать только имитируется, бумага не используется. Заказы без физического плоттера ведите вручную через статусы.'),
    h('div', { class: 'grid cols-3' },
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Устройство'), h('div', { class: 'value' }, { disconnected: 'Не подключено', idle: 'Свободно', busy: 'Занято', error: 'Ошибка' }[st.device.state]), h('div', { class: 'hint' }, st.device.detail || st.device.adapter)),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'В очереди / печатается'), h('div', { class: 'value' }, `${st.queued} / ${st.running}`), h('div', { class: 'hint' }, st.autorun ? 'автозапуск включён' : 'автозапуск выключен (PLOTTER_AUTORUN)')),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Бумага'), h('div', { class: 'value' }, `${st.paper.widthMm}×${st.paper.heightMm}`), h('div', { class: 'hint' }, `поля ${st.paper.marginMm} мм`))),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => { const r = await act(() => post('/plotter/run-next')); if (r) { toast(r.job ? `Задача #${r.job.orderId}: ${JOB_LABEL[r.job.status]}` : 'В очереди нет задач, пригодных для автоматической печати'); renderPlotter(); } } }, isMock ? '▶ Выполнить следующую (имитация)' : '▶ Выполнить следующую')),
    h('div', { class: 'card table-wrap' }, rows.length ? h('table', null, h('thead', null, h('tr', null, ['Заказ', 'Клиент', 'Статус', 'Страницы', 'Режим', 'Время', ''].map((t) => h('th', null, t)))), h('tbody', null, rows)) : h('div', { class: 'empty' }, 'Заданий пока нет')),
  ]);
}

// ── тарифы ─────────────────────────────────────────────────
async function renderTariffs() {
  const [tiers, surcharges] = await Promise.all([get('/volume-tiers'), get('/tariffs')]);
  const toMinor = (v) => Math.round(parseFloat(String(v).replace(',', '.')) * 100);

  // пакеты объёма: редактируемая таблица, сохраняется целиком
  const rowsEl = h('tbody');
  const addRow = (t = { minPages: '', priceMinor: '' }) => {
    const pages = h('input', { type: 'number', min: 1, step: 1, value: t.minPages, 'aria-label': 'Страниц в пакете' });
    const price = h('input', { type: 'number', min: 0.01, step: '0.01', value: t.priceMinor === '' ? '' : (t.priceMinor / 100).toFixed(2), 'aria-label': 'Цена пакета, грн' });
    const per = h('td', { class: 'num muted' });
    const upd = () => { const p = Number(pages.value), m = toMinor(price.value); per.textContent = p > 0 && m > 0 ? money(Math.round(m / p)) : '—'; };
    pages.addEventListener('input', upd); price.addEventListener('input', upd); upd();
    const tr = h('tr', null, h('td', null, pages), h('td', null, price), per, h('td', { class: 'num' }, h('button', { class: 'sm danger', 'aria-label': 'Удалить пакет', onclick: () => tr.remove() }, '×')));
    tr._get = () => ({ minPages: Number(pages.value), priceMinor: toMinor(price.value) });
    rowsEl.append(tr);
  };
  tiers.forEach(addRow);
  const saveTiers = async () => {
    const list = [...rowsEl.children].map((tr) => tr._get());
    if (list.some((t) => !Number.isInteger(t.minPages) || t.minPages < 1 || !Number.isFinite(t.priceMinor) || t.priceMinor <= 0)) return toast('Заполните объём и цену в каждой строке', true);
    if (await act(() => put('/volume-tiers', { tiers: list }), 'Пакеты сохранены')) renderTariffs();
  };
  const tiersCard = h('div', { class: 'card' }, h('h2', null, 'Пакеты: переписывание'),
    h('p', { class: 'muted small' }, 'Цена за объём. Промежуточный объём считается по ближайшему меньшему пакету + страницы по его цене за страницу, но не дороже следующего пакета. Пакет на 1 страницу обязателен; каждый следующий должен стоить дороже предыдущего.'),
    h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Страниц'), h('th', null, 'Цена, грн'), h('th', { class: 'num' }, 'За страницу'), h('th'))), rowsEl)),
    h('div', { class: 'row' }, h('button', { onclick: () => addRow() }, '+ Пакет'), h('button', { class: 'primary', onclick: saveTiers }, 'Сохранить пакеты')));

  const surchargeCards = surcharges.map((t) => {
    const inp = h('input', { type: 'number', min: 0, step: '0.01', value: (t.priceMinor / 100).toFixed(2), 'aria-label': t.name });
    return h('div', { class: 'card' }, h('h2', null, t.name), h('p', { class: 'muted small' }, t.description), h('label', null, 'Доплата за страницу, грн'), h('div', { class: 'row' }, h('div', { class: 'grow' }, inp),
      h('button', { class: 'primary', onclick: async () => { const v = toMinor(inp.value); if (!Number.isFinite(v) || v < 0) return toast('Некорректная цена', true); if (await act(() => put('/tariffs/' + t.code, { priceMinor: v }), 'Доплата сохранена')) renderTariffs(); } }, 'Сохранить')),
      h('div', { class: 'small muted' }, 'Обновлено: ' + dt(t.updatedAt)));
  });

  shell('#/tariffs', [head('Тарифы', 'Пакеты объёма и доплаты'),
    h('div', { class: 'notice' }, 'Новые цены применяются к новым заказам сразу. Уже созданные заказы сохраняют прежнюю стоимость. Если на странице несколько элементов, берётся одна доплата — самая большая.'),
    h('div', { class: 'grid cols-main' }, tiersCard, h('div', { class: 'grid' }, surchargeCards))]);
}

// ── каталог ────────────────────────────────────────────────
async function renderCatalog() {
  const { categories, services } = await get('/catalog');
  const field = (label, el) => h('div', { class: 'field' }, h('label', null, label), el);
  const editor = (title, fields, onSave) => {
    const els = Object.fromEntries(fields.map((f) => [f.key, f.type === 'bool' ? h('input', { type: 'checkbox', checked: f.value }) : f.type === 'area' ? h('textarea', { maxlength: f.max }, f.value ?? '') : h('input', { type: f.type || 'text', value: f.value ?? '', maxlength: f.max, placeholder: f.hint })]));
    modal(title, h('div', null, fields.map((f) => f.type === 'bool' ? h('label', { class: 'row' }, els[f.key], f.label) : field(f.label, els[f.key]))), (close) => [
      h('button', { onclick: close }, 'Отмена'),
      h('button', { class: 'primary', onclick: async () => {
        const body = {}; for (const f of fields) { const v = f.type === 'bool' ? els[f.key].checked : els[f.key].value; if (f.type === 'number') body[f.key] = Number(v); else if (f.type === 'bool') body[f.key] = v; else if (v !== '' || f.required) body[f.key] = v; }
        if (await act(() => onSave(body), 'Сохранено')) { close(); renderCatalog(); }
      } }, 'Сохранить')]);
  };
  const catFields = (c = {}) => [
    { key: 'name', label: 'Название', value: c.name, max: 60, required: true }, { key: 'slug', label: 'Код (a-z, 0-9, -, _)', value: c.slug, max: 40, required: true },
    { key: 'emoji', label: 'Эмодзи', value: c.emoji ?? '📘', max: 8 }, { key: 'sortOrder', label: 'Порядок', type: 'number', value: c.sortOrder ?? 0 }, { key: 'isActive', label: 'Показывать клиентам', type: 'bool', value: c.isActive ?? true }];
  const svcFields = (s = {}) => [
    { key: 'name', label: 'Название', value: s.name, max: 60, required: true }, { key: 'code', label: 'Код (A-Z, 0-9, _)', value: s.code, max: 40, required: true },
    { key: 'description', label: 'Описание', type: 'area', value: s.description, max: 300, required: true }, { key: 'emoji', label: 'Эмодзи', value: s.emoji ?? '✍️', max: 8 },
    { key: 'sortOrder', label: 'Порядок', type: 'number', value: s.sortOrder ?? 0 }, { key: 'presetTables', label: 'Предотмечать «Таблицы»', type: 'bool', value: s.presetTables ?? false },
    { key: 'presetSchemes', label: 'Предотмечать «Чертежи и схемы»', type: 'bool', value: s.presetSchemes ?? false }, { key: 'isActive', label: 'Показывать клиентам', type: 'bool', value: s.isActive ?? true }];
  const toggle = (kind, it) => h('button', { class: 'sm', onclick: async () => { if (await act(() => put(`/${kind}/${it.id}`, { isActive: !it.isActive }))) renderCatalog(); } }, it.isActive ? 'Отключить' : 'Включить');
  const remove = (kind, it) => h('button', { class: 'sm danger', onclick: () => confirmBox(`Удалить «${it.name}»?`, async () => { if (await act(() => del(`/${kind}/${it.id}`), 'Удалено')) renderCatalog(); }) }, 'Удалить');
  const table = (kind, items, fields) => h('div', { class: 'table-wrap' }, h('table', null, h('thead', null, h('tr', null, h('th', null, 'Название'), h('th', null, 'Статус'), h('th'))),
    h('tbody', null, items.map((it) => h('tr', null, h('td', null, `${it.emoji} ${it.name}`, kind === 'services' ? h('div', { class: 'small muted' }, it.description) : null), h('td', null, h('span', { class: 'badge ' + (it.isActive ? 'green' : 'gray') }, it.isActive ? 'активна' : 'отключена')),
      h('td', { class: 'num' }, h('div', { class: 'row end' }, h('button', { class: 'sm', onclick: () => editor('Изменить', fields(it), (b) => put(`/${kind}/${it.id}`, b)) }, 'Изменить'), toggle(kind, it), remove(kind, it))))))));
  shell('#/catalog', [head('Каталог', 'Предметы и варианты оформления, которые видят клиенты'),
    h('div', { class: 'grid cols-2' },
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Предметы'), h('button', { class: 'primary sm', onclick: () => editor('Новый предмет', catFields(), (b) => post('/categories', b)) }, '+ Добавить')), table('categories', categories, catFields)),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Услуги (оформление)'), h('button', { class: 'primary sm', onclick: () => editor('Новая услуга', svcFields(), (b) => post('/services', b)) }, '+ Добавить')), table('services', services, svcFields)))]);
}

// ── пользователи ───────────────────────────────────────────
async function renderUsers() {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const q = params.get('q') || ''; const page = Number(params.get('page') || 1);
  const data = await get('/users?' + new URLSearchParams({ ...(q && { q }), page }));
  const search = h('input', { type: 'search', value: q, placeholder: 'Поиск: @username, имя или Telegram ID', 'aria-label': 'Поиск', onkeydown: (e) => e.key === 'Enter' && (location.hash = '#/users?q=' + encodeURIComponent(search.value)) });
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  shell('#/users', [head('Пользователи', `Всего: ${data.total}`), h('div', { class: 'row' }, h('div', { class: 'grow' }, search), h('button', { class: 'primary', onclick: () => (location.hash = '#/users?q=' + encodeURIComponent(search.value)) }, 'Найти')),
    h('div', { class: 'card table-wrap' }, data.items.length ? h('table', null, h('thead', null, h('tr', null, ['Пользователь', 'Telegram ID', 'Заказов', 'Сумма', 'Регистрация', ''].map((t) => h('th', null, t)))),
      h('tbody', null, data.items.map((u) => h('tr', null, h('td', null, userName(u), u.isBlocked && h('span', { class: 'badge red' }, ' заблокирован')), h('td', { class: 'mono' }, u.telegramId), h('td', { class: 'num' }, u.ordersCount), h('td', { class: 'num' }, money(u.spentMinor)), h('td', { class: 'small muted' }, dt(u.createdAt)),
        h('td', null, h('button', { class: 'sm ' + (u.isBlocked ? '' : 'danger'), onclick: () => confirmBox(u.isBlocked ? 'Разблокировать пользователя?' : 'Заблокировать пользователя? Он не сможет пользоваться ботом.', async () => { if (await act(() => post(`/users/${u.id}/block`, { isBlocked: !u.isBlocked }))) renderUsers(); }) }, u.isBlocked ? 'Разблокировать' : 'Заблокировать')))))) : h('div', { class: 'empty' }, 'Пользователей не найдено')),
    h('div', { class: 'pager' }, h('button', { disabled: page <= 1, onclick: () => (location.hash = `#/users?q=${encodeURIComponent(q)}&page=${page - 1}`) }, '← Назад'), h('span', { class: 'muted' }, `Страница ${data.page} из ${pages}`), h('button', { disabled: page >= pages, onclick: () => (location.hash = `#/users?q=${encodeURIComponent(q)}&page=${page + 1}`) }, 'Далее →')),
  ]);
}

// ── поддержка ──────────────────────────────────────────────
async function renderSupport(selected) {
  const threads = await get('/support/threads');
  const current = selected ?? threads[0]?.userId;
  const msgs = current ? await get('/support/' + current) : [];
  const box = h('div', { class: 'chat' }, msgs.map((m) => h('div', { class: 'msg' + (m.direction === 'OUT' ? ' out' : ''), title: dt(m.createdAt) }, m.text)));
  const text = h('textarea', { placeholder: 'Ответ клиенту (придёт в Telegram от имени бота)', maxlength: 3000 });
  shell('#/support', [head('Поддержка', 'Обращения клиентов'),
    threads.length ? h('div', { class: 'grid cols-main' },
      h('div', { class: 'card' }, h('h2', null, 'Диалог'), box, h('div', { class: 'field' }, text), h('button', { class: 'primary', onclick: async () => { if (!text.value.trim()) return; if (await act(() => post(`/support/${current}/reply`, { text: text.value }), 'Ответ отправлен')) renderSupport(current); } }, 'Отправить')),
      h('div', { class: 'card' }, h('h2', null, 'Клиенты'), threads.map((t) => h('button', { class: 'thread' + (t.userId === current ? ' active' : ''), onclick: () => renderSupport(t.userId) }, h('strong', null, t.name), h('div', { class: 'small muted' }, (t.last.direction === 'OUT' ? 'Вы: ' : '') + t.last.text.slice(0, 60)))))) : h('div', { class: 'card empty' }, 'Обращений пока нет')]);
  box.scrollTop = box.scrollHeight;
}

route();
