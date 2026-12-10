const app = document.getElementById('app');

// 单文件静态版（build-static.mjs 生成）会把数据内嵌到 window.__BILI_DATA__。
const STATIC_DATA = window.__BILI_DATA__ || null;
// file:// 或静态托管（GitHub Pages 子路径）都用 hash 路由，避免绝对路径 404
const IS_FILE = location.protocol === 'file:' || Boolean(window.__BILI_HASH_ROUTER__);

/* --------------------------------- 工具 --------------------------------- */

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pad2 = (n) => String(n).padStart(2, '0');

function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtAgo(ts) {
  if (!ts) return '时间未知';
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  return fmtDate(ts).slice(0, 10);
}

function fmtPlay(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '—';
  if (v >= 1e8) return (v / 1e8).toFixed(1).replace(/\.0$/, '') + ' 亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1).replace(/\.0$/, '') + ' 万';
  return String(v);
}

function mmss(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n < 0) return '原视频';
  return `${Math.floor(n / 60)}:${pad2(Math.floor(n % 60))}`;
}

function extractBv(url) {
  const m = String(url || '').match(/\/video\/(BV[0-9A-Za-z]+)/);
  return m ? m[1] : '';
}

async function api(path) {
  if (STATIC_DATA) return staticApi(path);
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const body = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = new Error(body?.message || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return { data: body, stale: res.headers.get('X-Cache') === 'stale', ts: Number(res.headers.get('X-Cache-Ts') || 0) };
}

/** 静态版的数据适配：把 /api/* 映射到内嵌数据。 */
function staticApi(path) {
  const u = new URL(path, 'http://static.local');
  const seg = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const q = u.searchParams;
  const limit = Math.max(1, Number(q.get('limit') || 30));
  const offset = Math.max(0, Number(q.get('offset') || 0));
  const page = (arr) => (Array.isArray(arr) ? arr.slice(offset, offset + limit) : []);
  const D = STATIC_DATA;
  let data;

  if (seg[1] === 'health') data = { ok: true, base: 'static', now: D.built_at };
  else if (seg[1] === 'uppers' && seg.length === 2) data = D.uppers;
  else if (seg[1] === 'uppers' && seg[3] === 'videos' && seg.length === 4) data = page(D.videos[seg[2]]);
  else if (seg[1] === 'uppers' && seg[3] === 'dynamics' && seg.length === 4) data = page(D.dynamics[seg[2]]);
  else if (seg[1] === 'search') {
    const q = (q.get('q') || '').toLowerCase().trim();
    const type = q.get('type') || 'all';
    const from = q.get('from') || '';
    const to = q.get('to') || '';
    const inRange = (ts) => (!from || ts >= Date.parse(from + 'T00:00:00Z') / 1000) && (!to || ts <= Date.parse(to + 'T23:59:59Z') / 1000);
    const hit = (s) => !q || String(s || '').toLowerCase().includes(q);
    const videos = (type === 'all' || type === 'video') ? Object.values(D.videos).flat().filter((v) => inRange(v.pub_ts) && hit(v.title + ' ' + v.summary)) : [];
    const dyn = (type === 'all' || type === 'dynamic') ? Object.values(D.dynamics).flat().filter((d) => inRange(d.pub_ts) && hit(d.text)) : [];
    const reps = (type === 'all' || type === 'report') ? (D.reports || []).filter((r) => hit(r.content)) : [];
    data = { q, type, from, to, total: videos.length + dyn.length + reps.length, groups: { videos: videos.slice(0, 40), dynamics: dyn.slice(0, 40), reports: reps.slice(0, 20) } };
  } else if (seg[1] === 'report' && seg[2] === 'list') {
    data = (D.reports || []).map((r) => ({ id: r.id, date: r.date, period: r.period, model: r.model, chars: (r.content || '').length, created_ts: r.created_ts, title: (r.content || '').split('\n')[0].replace(/^#+\s*/, '') }));
  } else if (seg[1] === 'report') {
    const date = q.get('date') || (D.reports || [])[0]?.date || '';
    data = { date, reference: (D.reports || []).find((r) => r.date === date) || null, mine: (D.mineReports || {})[date] || null };
  } else if (seg[1] === 'decision' && seg[2] === 'list') {
    data = Object.values(D.decisions || {})
      .map((d) => ({ date: d.date, tier: d.tier, score: d.score, divergence: d.divergence, headline: d.headline, generated_at: d.generated_at }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
  } else if (seg[1] === 'decision' && seg[2] === 'backtest') {
    data = D.decisionBacktest || { rows: [], stats: null };
  } else if (seg[1] === 'decision') {
    const map = D.decisions || {};
    const date = q.get('date') || Object.keys(map).sort().pop();
    const hitD = date ? map[date] : null;
    if (!hitD) {
      const err = new Error('离线快照里没有这一期决策参考');
      err.status = 404;
      throw err;
    }
    data = hitD;
  } else if (seg[1] === 'mine' && seg[2] === 'video') {
    const hitMine = (D.mineVideos || {})[`${seg[3]}/${seg[4]}`];
    if (!hitMine) {
      const err = new Error('离线快照里没有这条视频的自建总结');
      err.status = 404;
      throw err;
    }
    data = hitMine;
  } else if (seg[1] === 'usage') {
    data = { llm_ready: false, model: 'static', usage: {}, votes: { a: 0, b: 0, tie: 0, total: 0 }, index: { videos: Object.values(D.videos).flat().length, dynamics: Object.values(D.dynamics).flat().length, reports: (D.reports || []).length } };
  } else if (seg[1] === 'votes') {
    data = { stats: { a: 0, b: 0, tie: 0, total: 0 }, items: [] };
  } else if (seg[1] === 'video' && seg.length === 4) {
    const hit = D.details[`${seg[2]}/${seg[3]}`];
    if (!hit) {
      const err = new Error('这个视频不在静态快照里（静态版只打包了已抓取的内容）');
      err.status = 404;
      throw err;
    }
    data = hit;
  } else if (seg[1] === 'summaries') data = [];
  else {
    const err = new Error('静态版不支持该接口，请用 server.mjs 版本');
    err.status = 404;
    throw err;
  }

  return { data, stale: false, ts: D.built_at };
}

function banner(ts) {
  const when = ts ? fmtAgo(ts / 1000) : '未知时间';
  return `<div class="banner">⚠ 数据源当前不可用，展示的是本地缓存（更新于 ${esc(when)}），可能不是最新。</div>`;
}

function errorBlock(err, retry) {
  const extra = err?.status === 502 ? '数据源连不上，检查网络或等它恢复。' : '';
  return `<div class="empty">读取失败：${esc(err?.message || '未知错误')}${extra ? `<br><span class="small">${esc(extra)}</span>` : ''}<div style="margin-top:14px"><button class="btn ghost" type="button" id="retry-btn">重试</button></div></div>`;
}

function bindRetry(retry) {
  const btn = document.getElementById('retry-btn');
  if (btn) btn.addEventListener('click', retry);
}

/* -------------------------------- 页面骨架 ------------------------------- */

function page(inner) {
  const footerNote = STATIC_DATA
    ? `离线快照 · 生成于 ${new Date(STATIC_DATA.built_at).toLocaleString('zh-CN')} · 需要最新数据请重新跑 sync.mjs + build-static.mjs`
    : '数据来自「财经哨站」公开只读接口，本地缓存仅供个人研究。更新数据：在项目目录运行 <span class="mono">node sync.mjs</span>。';
  return `<header class="site-head">
    <a class="brand" href="/" data-link>股票 UP 主监控</a>
    <form class="search-form" id="search-form" role="search">
      <input type="search" id="search-input" name="q" placeholder="搜标题 / 总结 / 动态…" autocomplete="off" />
      <button class="btn ghost sm" type="submit">搜索</button>
    </form>
    <div class="head-nav">
      <a class="nav-link" href="/decision" data-link>决策参考</a>
      <a class="nav-link" href="/report" data-link>每日晨报</a>
      <span class="muted small">${STATIC_DATA ? '离线快照' : '只读镜像'}</span>
      <button class="btn ghost sm" type="button" id="reload-btn">刷新</button>
    </div>
  </header>
  <main class="container">${inner}</main>
  <footer class="site-foot">${footerNote}</footer>`;
}

function mountPage(inner) {
  app.innerHTML = page(inner);
  const btn = document.getElementById('reload-btn');
  if (btn) btn.addEventListener('click', () => location.reload());
  const form = document.getElementById('search-form');
  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = document.getElementById('search-input')?.value.trim();
      if (v) navigate(`/search?q=${encodeURIComponent(v)}`);
    });
  }
}

/* -------------------------------- 路由 -------------------------------- */

function currentUrl() {
  if (IS_FILE) return decodeURIComponent(location.hash.replace(/^#/, '')) || '/';
  return location.pathname + location.search;
}

function currentPath() {
  return currentUrl().split('?')[0].replace(/\/+$/, '') || '/';
}

function currentQuery() {
  const u = currentUrl();
  const i = u.indexOf('?');
  return new URLSearchParams(i >= 0 ? u.slice(i + 1) : '');
}

function navigate(href, { replace = false } = {}) {
  if (IS_FILE) {
    const target = `#${href}`;
    if (location.hash === target) return;
    if (replace) {
      history.replaceState({}, '', target);
      render();
    } else {
      location.hash = href; // 由 hashchange 触发渲染
    }
    window.scrollTo({ top: 0 });
    return;
  }
  if (href === location.pathname + location.search) return;
  if (replace) history.replaceState({}, '', href);
  else history.pushState({}, '', href);
  render().then(() => window.scrollTo({ top: 0 }));
}

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-link]');
  if (!a) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  if (a.target && a.target !== '_self') return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});

window.addEventListener('popstate', () => render());
if (IS_FILE) window.addEventListener('hashchange', () => render());

function render() {
  const path = currentPath();
  if (path === '/') return renderHome();
  if (path === '/search') return renderSearch(currentQuery());
  const upper = path.match(/^\/upper\/([^/]+)$/);
  if (upper) return renderUpper(decodeURIComponent(upper[1]));
  const video = path.match(/^\/video\/([^/]+)\/([^/]+)$/);
  if (video) return renderVideo(decodeURIComponent(video[1]), decodeURIComponent(video[2]));
  const report = path.match(/^\/report(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  if (report) return report[1] ? renderReport(report[1]) : renderReportList();
  const decision = path.match(/^\/decision(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  if (decision) return renderDecision(decision[1] || '');
  mountPage(`<div class="empty">页面不存在。<div style="margin-top:14px"><a class="btn ghost" href="/" data-link>返回总览</a></div></div>`);
  return Promise.resolve();
}

/* -------------------------------- 首页 -------------------------------- */

function upperCard(u) {
  const initial = (u.name || '?').trim().slice(0, 1).toUpperCase();
  const chips = [];
  if (u.video_count != null) chips.push(`视频 ${u.video_count}`);
  if (u.dynamic_count != null) chips.push(`动态 ${u.dynamic_count}`);
  if (u.history_status === 'limited') chips.push('历史未补齐');
  const counts = chips.length
    ? chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('')
    : '<span class="chip">计数暂缺</span>';

  return `<article class="upper-card">
    <div class="avatar">${esc(initial)}</div>
    <div>
      <h3>${esc(u.name)}</h3>
      <p class="uid mono">UID ${esc(u.uid)}</p>
      <div class="chips">${counts}</div>
      <p class="muted small" style="margin:0">上次更新 ${esc(fmtAgo(u.last_crawl_ts))}</p>
    </div>
    <div class="card-actions">
      <a class="btn ghost sm" href="${esc(u.space)}" target="_blank" rel="noopener noreferrer">B站空间 ↗</a>
      <a class="btn sm" href="/upper/${encodeURIComponent(u.uid)}" data-link>视频与动态 →</a>
    </div>
  </article>`;
}

async function renderHome() {
  mountPage(`<section class="hero">
      <h1>股票 UP 主监控</h1>
      <p>保留参考站的监控名单：点任意一位进他的视频与动态，点视频看总结、逐段精读和字幕原文，也可直接到 B 站播放。</p>
    </section>
    <div id="home-body"><div class="loading-row"><span class="spinner"></span> 正在读取监控名单…</div></div>`);

  const body = document.getElementById('home-body');
  try {
    const { data: list, stale, ts } = await api('/api/uppers');
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) {
      body.innerHTML = `<div class="empty">名单为空。把 UP 主 uid 写进 <span class="mono">data/uppers.json</span> 后重启服务。</div>`;
      return;
    }
    body.innerHTML = `<div id="stale-slot">${stale ? banner(ts) : ''}</div>
      <div id="decision-slot"></div>
      <div class="section-head"><h2>监控名单 · ${arr.length} 位</h2><span class="hint">点击卡片进入视频与动态</span></div>
      <div class="upper-grid">${arr.map(upperCard).join('')}</div>
      <div id="latest-slot"></div>`;
    loadLatest(arr);
    loadDecisionStrip();
  } catch (err) {
    body.innerHTML = errorBlock(err);
    bindRetry(() => renderHome());
  }
}

async function loadLatest(list) {
  const slot = document.getElementById('latest-slot');
  if (!slot) return;
  const results = await Promise.allSettled(
    list.map(async (u) => {
      const { data } = await api(`/api/uppers/${encodeURIComponent(u.uid)}/videos?limit=1`);
      const v = Array.isArray(data) ? data[0] : null;
      return v ? { ...v, upper_name: u.name } : null;
    })
  );
  const items = results
    .filter((r) => r.status === 'fulfilled' && r.value)
    .map((r) => r.value)
    .sort((a, b) => b.pub_ts - a.pub_ts)
    .slice(0, 6);
  if (!items.length) return;

  slot.innerHTML = `<div class="section-head"><h2>最近更新</h2><span class="hint">各 UP 主最新一条投稿</span></div>
    <div class="latest-grid">${items
      .map(
        (v) => `<a class="latest-item" href="/video/${encodeURIComponent(v.uid)}/${encodeURIComponent(v.bvid)}" data-link>
          ${v.cover ? `<img src="${esc(v.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div style="width:92px;height:58px;border-radius:8px;background:#10141c;flex:none"></div>'}
          <div class="li-body">
            <p class="li-title">${esc(v.title)}</p>
            <p class="li-meta">${esc(v.upper_name)} · ${esc(fmtAgo(v.pub_ts))}</p>
          </div>
        </a>`
      )
      .join('')}</div>`;
}

/* ------------------------------- UP 主页 ------------------------------- */

function videoCard(v, uid, upperName = '') {
  const href = `/video/${encodeURIComponent(uid)}/${encodeURIComponent(v.bvid)}`;
  const playHref = v.url || (v.bv ? `https://www.bilibili.com/video/${v.bv}` : '#');
  return `<article class="video-card">
    <a class="thumb" href="${esc(href)}" data-link title="查看总结与精读">
      ${v.cover ? `<img src="${esc(v.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<div class="no-cover">无封面</div>'}
      <span class="play">▶ ${esc(fmtPlay(v.play))}</span>
    </a>
    <div class="vc-body">
      <h4>${esc(v.title)}</h4>
      <p class="meta">${upperName ? `<span class="chip">${esc(upperName)}</span>` : ''}${esc(fmtDate(v.pub_ts))} · <span class="mono">${esc(v.bvid)}</span></p>
      ${v.summary ? `<p class="summary">${esc(v.summary)}</p>` : '<p class="summary muted">暂无总结</p>'}
      ${v.image_desc ? `<details class="imgdesc"><summary>封面识别</summary><p>${esc(v.image_desc)}</p></details>` : ''}
      <div class="vc-actions">
        <a class="btn ghost sm" href="${esc(playHref)}" target="_blank" rel="noopener noreferrer">B站播放 ↗</a>
        <a class="btn sm" href="${esc(href)}" data-link>总结与精读 →</a>
      </div>
    </div>
  </article>`;
}

function dynCard(d) {
  const text = d.is_charge_exclusive ? '' : String(d.text || '').trim();
  const long = text.length > 140;
  const pics = (d.pics || []).slice(0, 4);
  return `<article class="dyn-card">
    <div class="dyn-head">
      <span class="chip${d.type === 'video' || d.type === 'av' ? ' accent' : ''}">${esc(d.type_label || '动态')}</span>
      ${d.is_charge_exclusive ? '<span class="chip">充电专属</span>' : ''}
      <span class="muted small">${esc(fmtDate(d.pub_ts))}</span>
    </div>
    ${d.is_charge_exclusive
      ? '<p class="text muted">充电专属内容，需在 B 站解锁后查看。</p>'
      : text
        ? `<p class="text${long ? ' clamped' : ''}">${esc(text)}</p>${long ? '<button class="more" type="button">展开全文</button>' : ''}`
        : `<p class="text muted">${pics.length ? '这条动态没有文字正文，只有配图。' : '正文未获取（参考站没抓到这条动态的内容），可点下面的「打开原动态」。'}</p>`}
    ${pics.length ? `<div class="dyn-pics">${pics.map((p) => `<a href="${esc(p)}" target="_blank" rel="noopener noreferrer"><img src="${esc(p)}" alt="" loading="lazy" referrerpolicy="no-referrer"></a>`).join('')}</div>` : ''}
    ${d.image_desc ? `<details class="imgdesc"><summary>配图识别</summary><p>${esc(d.image_desc)}</p></details>` : ''}
    <div class="dyn-meta">
      ${d.url ? `<a class="small" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">打开原动态 ↗</a>` : ''}
      <span class="mono">${esc(d.dyn_id)}</span>
    </div>
  </article>`;
}

function pagedList({ mount, endpoint, limit = 30, gridClass, renderItem, emptyText }) {
  const status = document.createElement('div');
  status.className = 'loading-row';
  status.innerHTML = '<span class="spinner"></span> 加载中…';
  const grid = document.createElement('div');
  grid.className = gridClass;
  const foot = document.createElement('div');
  foot.className = 'list-foot';
  mount.append(status, grid, foot);

  let offset = 0;
  let loading = false;
  let done = false;
  let total = 0;

  async function load() {
    if (loading || done) return;
    loading = true;
    status.className = 'loading-row';
    status.innerHTML = '<span class="spinner"></span> 加载中…';
    foot.innerHTML = '';
    try {
      const sep = endpoint.includes('?') ? '&' : '?';
      const { data, stale, ts } = await api(`${endpoint}${sep}limit=${limit}&offset=${offset}`);
      const arr = Array.isArray(data) ? data : [];
      if (!arr.length && total === 0) {
        status.innerHTML = '';
        grid.remove();
        mount.innerHTML = `<div class="empty">${esc(emptyText)}</div>`;
        done = true;
        return;
      }
      grid.insertAdjacentHTML('beforeend', arr.map(renderItem).join(''));
      total += arr.length;
      offset += arr.length;
      if (arr.length < limit) done = true;
      status.innerHTML = stale ? banner(ts) : '';
      if (!done) {
        foot.innerHTML = `<button class="btn ghost" type="button">加载更多（已显示 ${total} 条）</button>`;
        foot.querySelector('button').addEventListener('click', () => {
          foot.innerHTML = '';
          load();
        });
      } else if (total > limit) {
        foot.innerHTML = `<span class="muted small">已全部加载（${total} 条）</span>`;
      }
    } catch (err) {
      status.className = '';
      status.innerHTML = `<div class="banner err">${esc(err.message)}</div>`;
      foot.innerHTML = '<button class="btn ghost" type="button">重试</button>';
      foot.querySelector('button').addEventListener('click', () => {
        loading = false;
        foot.innerHTML = '';
        load();
      });
    } finally {
      loading = false;
    }
  }

  load();
}

async function renderUpper(uid) {
  mountPage(`<a class="back" href="/" data-link>← 返回总览</a>
    <header class="upper-head">
      <div class="avatar lg" id="uh-avatar">·</div>
      <div class="grow">
        <h1 id="uh-name">加载中…</h1>
        <p class="muted small" id="uh-meta">UID <span class="mono">${esc(uid)}</span></p>
      </div>
      <a class="btn ghost" href="https://space.bilibili.com/${encodeURIComponent(uid)}" target="_blank" rel="noopener noreferrer">B站空间 ↗</a>
    </header>
    <div class="tabs">
      <button class="tab active" data-tab="videos" type="button">视频</button>
      <button class="tab" data-tab="dynamics" type="button">动态</button>
    </div>
    <div id="tab-body"></div>`);

  const metaEl = document.getElementById('uh-meta');
  const nameEl = document.getElementById('uh-name');
  const avatarEl = document.getElementById('uh-avatar');

  api('/api/uppers')
    .then(({ data }) => {
      const u = (Array.isArray(data) ? data : []).find((x) => String(x.uid) === String(uid));
      if (!u) return;
      nameEl.textContent = u.name;
      avatarEl.textContent = (u.name || '?').trim().slice(0, 1).toUpperCase();
      const parts = [`UID ${u.uid}`];
      if (u.video_count != null) parts.push(`视频 ${u.video_count}`);
      if (u.dynamic_count != null) parts.push(`动态 ${u.dynamic_count}`);
      parts.push(`上次更新 ${fmtAgo(u.last_crawl_ts)}`);
      metaEl.textContent = parts.join(' · ');
    })
    .catch(() => {});

  const body = document.getElementById('tab-body');
  const tabs = [...document.querySelectorAll('.tab')];
  const mounted = {};

  function mountTab(name) {
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    body.innerHTML = '';
    if (mounted[name]) {
      body.append(mounted[name]);
      return;
    }
    const holder = document.createElement('div');
    mounted[name] = holder;
    body.append(holder);
    if (name === 'videos') {
      pagedList({
        mount: holder,
        endpoint: `/api/uppers/${encodeURIComponent(uid)}/videos`,
        limit: 30,
        gridClass: 'video-grid',
        renderItem: (v) => videoCard(v, uid),
        emptyText: '这个 UP 主还没有视频数据，稍后同步再看看。',
      });
    } else {
      pagedList({
        mount: holder,
        endpoint: `/api/uppers/${encodeURIComponent(uid)}/dynamics`,
        limit: 30,
        gridClass: 'dyn-grid',
        renderItem: dynCard,
        emptyText: '这个 UP 主还没有动态数据，稍后同步再看看。',
      });
    }
  }

  tabs.forEach((t) => t.addEventListener('click', () => {
    mountTab(t.dataset.tab);
    const url = new URL(location.href);
    if (t.dataset.tab === 'dynamics') url.searchParams.set('tab', 'dynamics');
    else url.searchParams.delete('tab');
    history.replaceState({}, '', url.pathname + (url.search || ''));
  }));
  mountTab(new URLSearchParams(location.search).get('tab') === 'dynamics' ? 'dynamics' : 'videos');

  // 动态卡片的「展开全文」
  body.addEventListener('click', (e) => {
    const btn = e.target.closest?.('.more');
    if (!btn) return;
    const text = btn.parentElement.querySelector('.text');
    if (!text) return;
    const clamped = text.classList.toggle('clamped');
    btn.textContent = clamped ? '展开全文' : '收起';
  });
}

/* -------------------------------- 视频页 ------------------------------- */

const READING_STATUS = {
  complete: ['精读完成', 'ok'],
  partial: ['部分段落已完成', 'warn'],
  running: ['正在生成精读…', 'warn'],
  pending: ['排队生成中…', 'warn'],
  no_subtitle: ['该视频没有可用字幕，无法生成精读', 'warn'],
  not_started: ['尚未生成精读', ''],
};

function playerHtml(meta) {
  const bv = meta.bv || extractBv(meta.url);
  const cover = String(meta.cover || '').replace(/[^A-Za-z0-9:/._%-]/g, '');
  // 用 <img> 而不是 CSS background：B站图床会拦带 Referer 的请求，img 才能设 referrerpolicy
  const coverImg = cover
    ? `<img class="player-cover-img" src="${cover}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : '';
  if (!bv) {
    return `<div class="player-wrap">${coverImg}<div class="player-fallback">这个视频没有可用的 BV 号，请到 B 站观看</div></div>`;
  }
  return `<div class="player-wrap">
      <button class="player-cover" type="button" data-bv="${esc(bv)}">
        ${coverImg}
        <span class="player-cta">▶ 在这看（B 站播放器）</span>
      </button>
    </div>
    <p class="muted small" style="margin:8px 0 0">不想在这看？<a href="${esc(meta.url || `https://www.bilibili.com/video/${bv}`)}" target="_blank" rel="noopener noreferrer">在 B 站打开 ↗</a></p>`;
}

function bindPlayer() {
  const btn = document.querySelector('.player-cover');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const wrap = btn.closest('.player-wrap');
    const bv = btn.dataset.bv || '';
    if (!wrap || !bv) return;
    wrap.innerHTML = `<iframe src="https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bv)}&page=1&autoplay=1&high_quality=1"
      allowfullscreen="true" scrolling="no" frameborder="0" title="B站播放器"></iframe>`;
  });
}

function evidenceHtml(list, bv) {
  if (!Array.isArray(list) || !list.length) return '';
  const items = list
    .map((e) => {
      const label = Number.isFinite(e?.seconds) ? mmss(e.seconds) : '原视频';
      const href = e?.url || (bv ? `https://www.bilibili.com/video/${bv}?t=${e?.seconds || 0}` : '#');
      return `<li><a class="ts" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a><span>${esc(e?.text || '')}</span></li>`;
    })
    .join('');
  return `<details class="evidence"><summary>原文依据（${list.length} 段）</summary><ul>${items}</ul></details>`;
}

function pointHtml(p, bv) {
  const chips = [];
  if (p.horizon) chips.push(`期限 ${p.horizon}`);
  if (Array.isArray(p.conditions) && p.conditions.length) chips.push(`条件 ${p.conditions.join('；')}`);
  if (Array.isArray(p.risks) && p.risks.length) chips.push(`风险 ${p.risks.join('；')}`);
  if (Array.isArray(p.figures) && p.figures.length) chips.push(`数字 ${p.figures.join('；')}`);
  return `<li class="point">
      <div class="pt-subject">${esc(p.subject || '要点')}</div>
      ${p.statement ? `<p class="pt-statement">${esc(p.statement)}</p>` : ''}
      ${p.reasoning ? `<p class="pt-reason"><span>依据</span>${esc(p.reasoning)}</p>` : ''}
      ${chips.length ? `<div class="pt-meta">${chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('')}</div>` : ''}
      ${evidenceHtml(p.evidence, bv)}
    </li>`;
}

function readingHtml(reading, meta, { skipFirstExplanation = false } = {}) {
  const bv = meta.bv || extractBv(meta.url);
  if (!reading) {
    return `<section class="card"><h2>精读</h2><p class="empty-inline">这条视频还没有精读数据。</p></section>`;
  }
  const [statusText, statusKind] = READING_STATUS[reading.status] || [reading.status || '状态未知', ''];
  const chunks = Array.isArray(reading.chunks) ? reading.chunks : [];
  const covered = reading.source_chars
    ? Math.min(100, Math.round(((reading.processed_chars || 0) / reading.source_chars) * 100))
    : 0;

  const head = `<section class="card"><h2>视频精读 <span class="status-pill ${statusKind}">${esc(statusText)}</span></h2>
    <p class="muted small" style="margin:0 0 6px">
      ${reading.source_chars ? `字幕 ${reading.source_chars} 字 · 已处理 ${covered}%` : ''}
      ${chunks.length ? ` · ${chunks.length} 段` : ''}
    </p>`;

  if (!chunks.length) {
    return `${head}<p class="empty-inline">${
      reading.status === 'no_subtitle' ? '作者这条视频没有字幕，不能凭标题补写内容。' : '精读内容尚未生成，稍后刷新看看。'
    }</p></section>`;
  }

  const body = chunks
    .map((c, i) => {
      const points = Array.isArray(c.points) ? c.points : [];
      const dupIntro = skipFirstExplanation && i === 0;
      return `<div class="chunk">
        <h3>${i + 1}. ${esc(c.title || '段落')}</h3>
        ${dupIntro
          ? '<p class="empty-inline">本段概述见上方「视频总结」，这里是它的判断与依据。</p>'
          : c.explanation
            ? `<p class="explain">${esc(c.explanation)}</p>`
            : ''}
        ${points.length
          ? `<details class="points"><summary>要点 ${points.length} 条（判断、依据、风险）</summary><ul class="point-list">${points.map((p) => pointHtml(p, bv)).join('')}</ul></details>`
          : ''}
      </div>`;
    })
    .join('');

  return `${head}${body}</section>`;
}

function transcriptHtml(reading) {
  const text = reading?.transcript;
  if (!text) return '';
  return `<section class="card">
    <details class="transcript"><summary>字幕原文（${String(text).length} 字）</summary><pre>${esc(text)}</pre></details>
  </section>`;
}

async function renderVideo(uid, bvid) {
  mountPage(`<a class="back" href="/upper/${encodeURIComponent(uid)}" data-link>← 返回 UP 主</a>
    <div id="video-root"><div class="loading-row"><span class="spinner"></span> 正在读取视频与精读…</div></div>`);

  const root = document.getElementById('video-root');
  try {
    const [{ data, stale, ts }, mineRes] = await Promise.all([
      api(`/api/video/${encodeURIComponent(uid)}/${encodeURIComponent(bvid)}`),
      api(`/api/mine/video/${encodeURIComponent(uid)}/${encodeURIComponent(bvid)}`).catch(() => null),
    ]);
    const meta = data?.meta || {};
    const reading = data?.reading || null;
    const mine = mineRes?.data || null;
    const hasTranscript = Boolean(reading?.transcript && String(reading.transcript).trim());
    const refHasContent = Boolean(String(reading?.chunks?.[0]?.explanation || '').trim() || meta.summary);

    let activeTab = currentQuery().get('tab') || (refHasContent ? 'ref' : mine ? 'mine' : 'ref');
    if (!mine && ['mine', 'compare', 'map'].includes(activeTab)) activeTab = 'ref';

    root.innerHTML = `${stale ? banner(ts) : ''}
      <div class="video-layout">
        <div>${playerHtml(meta)}</div>
        <div class="video-info">
          <h1>${esc(meta.title || '(无标题)')}</h1>
          <div class="meta">
            <span>${esc(fmtDate(meta.pub_ts))}</span>
            <span>▶ ${esc(fmtPlay(meta.play))}</span>
            <span class="mono">${esc(meta.bvid)}</span>
            ${meta.bv ? `<span class="mono">${esc(meta.bv)}</span>` : ''}
          </div>
          ${meta.desc ? `<p class="desc">${esc(meta.desc)}</p>` : ''}
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <a class="btn ghost sm" href="/upper/${encodeURIComponent(uid)}" data-link>该 UP 主的其它视频</a>
            <a class="btn ghost sm" href="${esc(meta.url || '#')}" target="_blank" rel="noopener noreferrer">在 B 站打开 ↗</a>
          </div>
        </div>
      </div>
      ${tabBar(
        [
          { key: 'ref', label: '参考站总结' },
          { key: 'mine', label: mine ? '我的总结' : hasTranscript ? '我的总结（未生成）' : '我的总结（无字幕）' },
          { key: 'compare', label: '并排对比', disabled: !mine },
          { key: 'map', label: '思维导图', disabled: !mine },
        ],
        activeTab,
        'video-tab'
      )}
      <div id="video-panel"></div>`;

    bindPlayer();

    const panel = document.getElementById('video-panel');
    const collapsed = new Set();

    function paint(tab) {
      activeTab = tab;
      document.querySelectorAll('.tab[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      if (tab === 'mine') {
        panel.innerHTML = mine ? minePanel(mine, uid, bvid) : pendingMinePanel(uid, bvid, hasTranscript, meta.url);
        bindMineButtons(uid, bvid, panel);
      } else if (tab === 'compare') {
        panel.innerHTML = comparePanel(meta, reading, mine, uid, bvid);
        bindVotes(uid, bvid, panel);
        bindMineButtons(uid, bvid, panel);
      } else if (tab === 'map') {
        panel.innerHTML = mindmapPanel(mine);
        const host = panel.querySelector('#mindmap');
        if (host && mine?.mindmap) drawMindmap(host, mine.mindmap, collapsed);
        bindMindmapExport(panel, mine);
      } else {
        panel.innerHTML = refPanel(meta, reading, mine, uid, bvid);
        bindMineButtons(uid, bvid, panel);
      }
    }

    document.querySelectorAll('.tab[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const tab = btn.dataset.tab;
        const qs = new URLSearchParams(currentQuery());
        qs.set('tab', tab);
        const href = `/video/${encodeURIComponent(uid)}/${encodeURIComponent(bvid)}?${qs.toString()}`;
        if (IS_FILE) history.replaceState({}, '', `#${href}`);
        else history.replaceState({}, '', href);
        paint(tab);
      });
    });

    paint(activeTab);
  } catch (err) {
    root.innerHTML = errorBlock(err);
    bindRetry(() => renderVideo(uid, bvid));
  }
}

/* ------------------------------ 视频页各面板 ------------------------------ */

function tabBar(tabs, active, cls = '') {
  return `<div class="tabs ${cls}">${tabs
    .map(
      (t) =>
        `<button class="tab${t.key === active ? ' active' : ''}" data-tab="${t.key}" type="button"${t.disabled ? ' disabled' : ''}>${esc(t.label)}</button>`
    )
    .join('')}</div>`;
}

function refPanel(meta, reading, mine, uid, bvid) {
  const firstExplanation = String(reading?.chunks?.[0]?.explanation || '').trim();
  const summaryText = firstExplanation || meta.summary;
  const summaryHint = firstExplanation ? '来自精读首段' : meta.summary ? '列表页短摘要' : '';
  const hasTranscript = Boolean(reading?.transcript && String(reading.transcript).trim());
  const hasReading = Boolean(reading?.chunks?.length);

  const emptyRef = !summaryText
    ? `<div class="empty-inline" style="margin:0 0 10px">
         ${hasTranscript
           ? '参考站没有给这条视频写总结，但抓到了字幕——可以看下面的逐段精读，或直接生成一份我的总结。'
           : '这条视频参考站没有总结、也没有可用字幕（多见于直播回放/纯画面内容），只能到 B 站看原视频。'}
       </div>
       ${
         !STATIC_DATA && hasTranscript && !mine
           ? `<div><button class="btn" type="button" data-gen-mine="1">生成我的总结</button>
                <span class="muted small" id="gen-msg" style="margin-left:10px">用当前模型读字幕生成，约 5-15 秒</span></div>`
           : ''
       }
       ${!hasTranscript ? `<div style="margin-top:12px"><a class="btn ghost" href="${esc(meta.url || '#')}" target="_blank" rel="noopener noreferrer">去 B 站看原视频 ↗</a></div>` : ''}`
    : `<p class="summary-text">${esc(summaryText)}</p>`;

  return `<section class="card" style="margin-top:16px">
      <h2>参考站总结 ${summaryHint ? `<span class="chip">${esc(summaryHint)}</span>` : ''}</h2>
      ${emptyRef}
    </section>
    ${hasReading ? readingHtml(reading, meta, { skipFirstExplanation: Boolean(firstExplanation) }) : ''}
    ${transcriptHtml(reading)}`;
}

function pendingMinePanel(uid, bvid, hasTranscript = true, url = '') {
  if (!hasTranscript) {
    return `<section class="card" style="margin-top:16px">
      <h2>我的总结</h2>
      <p class="empty-inline">这条视频没有字幕，模型没有可读的文字，生成不出总结。直播回放、纯画面类内容建议直接看原视频。</p>
      ${url ? `<div style="margin-top:12px"><a class="btn ghost" href="${esc(url)}" target="_blank" rel="noopener noreferrer">去 B 站看原视频 ↗</a></div>` : ''}
    </section>`;
  }
  const canGen = !STATIC_DATA;
  return `<section class="card" style="margin-top:16px">
    <h2>我的总结</h2>
    <p class="empty-inline">还没有用自己的模型总结过这条视频（已抓到字幕，可以生成）。</p>
    ${
      canGen
        ? `<div style="margin-top:12px"><button class="btn" type="button" data-gen-mine="1">生成我的总结</button>
             <span class="muted small" id="gen-msg" style="margin-left:10px">用当前配置的模型读字幕生成，约 5-15 秒</span></div>`
        : '<p class="muted small">离线快照版不能生成。</p>'
    }
  </section>`;
}

function minePanel(mine, uid, bvid) {
  const stance = mine?.stance || {};
  const kps = Array.isArray(mine?.key_points) ? mine.key_points : [];
  return `<section class="card" style="margin-top:16px">
    <h2>我的总结 <span class="chip accent">${esc(mine?.model || '模型')}</span>
      <span class="muted small">${mine?.generated_at ? fmtAgo(Math.round(mine.generated_at / 1000)) + '生成' : ''}</span>
    </h2>
    ${mine?.format_fallback ? '<div class="banner err">模型没有按 JSON 返回，下面是降级文本。</div>' : ''}
    <p class="summary-text">${esc(mine?.summary || '（空）')}</p>
    <div class="pt-meta" style="margin-top:10px">
      <span class="chip">市场 ${esc(stance.market || '未明确')}</span>
      <span class="chip">操作 ${esc(stance.action || '未明确')}</span>
      <span class="chip">期限 ${esc(stance.horizon || '未明确')}</span>
    </div>
    ${
      kps.length
        ? `<ol class="kp-list">${kps
            .map(
              (k) =>
                `<li><b>${esc(k.subject || '')}</b> ${esc(k.statement || '')}${
                  k.evidence ? `<span class="muted">（依据：${esc(k.evidence)}）</span>` : ''
                }</li>`
            )
            .join('')}</ol>`
        : ''
    }
    ${mine?.warnings?.length ? `<div class="banner" style="margin-top:12px">⚠ ${mine.warnings.map(esc).join('；')}</div>` : ''}
    ${
      !STATIC_DATA
        ? `<div style="margin-top:12px"><button class="btn ghost sm" type="button" data-gen-mine="1" data-force="1">重新生成</button>
             <span class="muted small" id="gen-msg" style="margin-left:10px"></span></div>`
        : ''
    }
  </section>`;
}

function comparePanel(meta, reading, mine, uid, bvid) {
  const firstExplanation = String(reading?.chunks?.[0]?.explanation || '').trim();
  const refText = firstExplanation || meta.summary || '（参考站无总结）';
  const refPoints = (reading?.chunks || []).flatMap((c) => (Array.isArray(c?.points) ? c.points : [])).slice(0, 4);
  const kps = Array.isArray(mine?.key_points) ? mine.key_points : [];
  const stance = mine?.stance || {};

  return `<section class="card" style="margin-top:16px">
    <h2>并排对比</h2>
    <p class="muted small" style="margin:0 0 12px">左边是参考站（${esc(reading?.video ? '精读首段' : '列表摘要')}），右边是当前模型（${esc(mine?.model || '')}）。两份内容互不覆盖。</p>
    <div class="cmp-grid">
      <div class="cmp-col">
        <div class="cmp-head"><span class="chip">A · 参考站</span></div>
        <p class="summary-text">${esc(refText)}</p>
        ${refPoints.length ? `<ul class="cmp-points">${refPoints.map((p) => `<li>${esc(p.subject || '')}：${esc(p.statement || '')}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="cmp-col">
        <div class="cmp-head"><span class="chip accent">B · 我的模型</span></div>
        <p class="summary-text">${esc(mine?.summary || '（空）')}</p>
        ${kps.length ? `<ul class="cmp-points">${kps.slice(0, 4).map((k) => `<li>${esc(k.subject || '')}：${esc(k.statement || '')}</li>`).join('')}</ul>` : ''}
        <div class="pt-meta" style="margin-top:10px">
          <span class="chip">市场 ${esc(stance.market || '未明确')}</span>
          <span class="chip">操作 ${esc(stance.action || '未明确')}</span>
        </div>
      </div>
    </div>
    ${
      STATIC_DATA
        ? ''
        : `<div class="vote-row" data-target="video" data-id="${esc(uid)}/${esc(bvid)}">
             <span class="muted small">你的判断：</span>
             <button class="btn sm" type="button" data-winner="a">A 参考站更好</button>
             <button class="btn sm" type="button" data-winner="b">B 我的更好</button>
             <button class="btn ghost sm" type="button" data-winner="tie">平局</button>
             <span class="muted small" id="vote-msg"></span>
           </div>`
    }
  </section>`;
}

function mindmapPanel(mine) {
  return `<section class="card" style="margin-top:16px">
    <h2>思维导图 <span class="chip accent">${esc(mine?.model || '')}</span>
      ${mine?.mindmap?.auto ? '<span class="chip">由要点自动生成</span>' : ''}</h2>
    <p class="muted small" style="margin:0 0 10px">点节点可折叠/展开。层级与分支数由模型生成，前端限制 5 层。</p>
    <div id="mindmap" class="mindmap-host"></div>
    <div class="mm-actions">
      <button class="btn ghost sm" type="button" data-mm="md">导出 Markdown</button>
      <button class="btn ghost sm" type="button" data-mm="opml">导出 OPML（XMind/幕布）</button>
      <button class="btn ghost sm" type="button" data-mm="mermaid">复制 Mermaid</button>
    </div>
  </section>`;
}

/* ------------------------------ 脑图渲染 ------------------------------ */

function drawMindmap(container, tree, collapsed = new Set()) {
  const PAD = 18;
  const GAPX = 46;
  const GAPY = 10;
  const PADY = 7;
  const LH = 16;
  const widths = [220, 195, 178, 166, 158, 152];
  const charWidth = (ch) => (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 14 : 7.4);

  function wrap(text, maxW) {
    const out = [];
    let line = '';
    let w = 0;
    for (const ch of String(text || '')) {
      const cw = charWidth(ch);
      if (w + cw > maxW && line) {
        out.push(line);
        line = ch;
        w = cw;
      } else {
        line += ch;
        w += cw;
      }
    }
    if (line) out.push(line);
    return out.slice(0, 4);
  }

  const metrics = new Map();

  // 第一遍：算出每棵子树的占高（节点框本身高度 vs 子节点总高度，取大者）
  function measure(node, depth, path) {
    const w = widths[Math.min(depth, widths.length - 1)];
    const lines = wrap(node?.name, w - 20);
    const boxH = Math.max(30, lines.length * LH + PADY * 2);
    const kids = Array.isArray(node?.children) ? node.children : [];
    const isCollapsed = collapsed.has(path);

    let childrenH = 0;
    const childMetrics = [];
    if (kids.length && !isCollapsed) {
      kids.forEach((k, i) => {
        const m = measure(k, depth + 1, `${path}.${i}`);
        childMetrics.push(m);
        childrenH += m.subtreeH;
      });
      childrenH += GAPY * Math.max(0, kids.length - 1);
    }

    const m = { w, boxH, lines, childrenH, childMetrics, subtreeH: Math.max(boxH, childrenH), kids, isCollapsed };
    metrics.set(path, m);
    return m;
  }
  measure(tree, 0, '0');

  const nodes = [];
  const links = [];
  let maxX = PAD;
  let maxY = PAD;

  // 第二遍：真正摆位置（父节点在自己子树里垂直居中，子节点整体也居中）
  function place(node, depth, x, y, path) {
    const m = metrics.get(path);
    const boxY = y + (m.subtreeH - m.boxH) / 2;
    const rec = { id: path, depth, x, y: boxY, w: m.w, h: m.boxH, lines: m.lines };
    nodes.push(rec);
    maxX = Math.max(maxX, x + m.w);
    maxY = Math.max(maxY, y + m.subtreeH);

    if (m.kids.length && !m.isCollapsed) {
      let cy = y + (m.subtreeH - m.childrenH) / 2;
      m.kids.forEach((k, i) => {
        const childPath = `${path}.${i}`;
        const childM = metrics.get(childPath);
        const before = nodes.length;
        place(k, depth + 1, x + m.w + GAPX, cy, childPath);
        links.push([rec, nodes[before]]);
        cy += childM.subtreeH + GAPY;
      });
    }
  }
  place(tree, 0, PAD, PAD, '0');

  const W = Math.round(maxX + PAD);
  const H = Math.round(maxY + PAD);
  const parts = [`<svg class="mm-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="思维导图">`];

  for (const [from, to] of links) {
    const x1 = from.x + from.w;
    const y1 = from.y + from.h / 2;
    const x2 = to.x;
    const y2 = to.y + to.h / 2;
    const mid = (x1 + x2) / 2;
    parts.push(`<path class="mm-link" d="M${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}" />`);
  }

  for (const n of nodes) {
    const deep = Math.min(n.depth, 3);
    const isCollapsed = collapsed.has(n.id);
    parts.push(`<g class="mm-node mm-d${deep}${isCollapsed ? ' mm-collapsed' : ''}" data-path="${n.id}">`);
    parts.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8" />`);
    n.lines.forEach((line, i) => {
      parts.push(`<text x="${n.x + 10}" y="${n.y + PADY + 12 + i * LH}">${esc(line)}</text>`);
    });
    parts.push('</g>');
  }
  parts.push('</svg>');

  container.innerHTML = parts.join('');
  container.querySelectorAll('.mm-node').forEach((g) => {
    g.addEventListener('click', () => {
      const id = g.dataset.path;
      if (collapsed.has(id)) collapsed.delete(id);
      else collapsed.add(id);
      drawMindmap(container, tree, collapsed);
    });
  });
}

function mindmapText(tree) {
  const lines = [];
  (function walk(node, depth) {
    lines.push(`${'  '.repeat(depth)}- ${node?.name ?? ''}`);
    (node?.children || []).forEach((c) => walk(c, depth + 1));
  })(tree, 0);
  return lines.join('\n');
}

function mindmapOpml(tree) {
  const esc2 = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const node = (n) =>
    `<outline text="${esc2(n?.name)}">${(n?.children || []).map(node).join('')}</outline>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>${esc2(tree?.name)}</title></head><body>${node(tree)}</body></opml>`;
}

function mindmapMermaid(tree) {
  const lines = ['mindmap'];
  (function walk(n, depth) {
    lines.push(`${'  '.repeat(depth + 1)}${String(n?.name ?? '').replace(/[()[\]]/g, ' ')}`);
    (n?.children || []).forEach((c) => walk(c, depth + 1));
  })(tree, 0);
  return lines.join('\n');
}

function downloadText(filename, text, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

function bindMindmapExport(panel, mine) {
  const tree = mine?.mindmap;
  if (!tree) return;
  panel.querySelectorAll('[data-mm]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.mm;
      const base = `mindmap-${mine.uid || ''}${mine.date ? '-' + mine.date : ''}`;
      if (kind === 'md') downloadText(`${base}.md`, `# ${tree.name}\n\n${mindmapText(tree)}`, 'text/markdown;charset=utf-8');
      else if (kind === 'opml') downloadText(`${base}.opml`, mindmapOpml(tree), 'text/xml;charset=utf-8');
      else if (kind === 'mermaid') {
        try {
          await navigator.clipboard.writeText(mindmapMermaid(tree));
          btn.textContent = '已复制 ✓';
          setTimeout(() => (btn.textContent = '复制 Mermaid'), 1500);
        } catch {
          downloadText(`${base}-mermaid.md`, '```mermaid\n' + mindmapMermaid(tree) + '\n```', 'text/markdown;charset=utf-8');
        }
      }
    });
  });
}

/* ------------------------------ 生成与打分 ------------------------------ */

function bindMineButtons(uid, bvid, panel) {
  const btn = panel.querySelector('[data-gen-mine]');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const msg = panel.querySelector('#gen-msg');
    btn.disabled = true;
    if (msg) msg.innerHTML = '<span class="spinner"></span> 正在生成…';
    try {
      const force = btn.dataset.force === '1';
      const res = await fetch(`/api/mine/video/${encodeURIComponent(uid)}/${encodeURIComponent(bvid)}${force ? '?force=1' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      if (msg) msg.textContent = '已生成，正在刷新…';
      const qs = new URLSearchParams(currentQuery());
      qs.set('tab', 'mine');
      const href = `/video/${encodeURIComponent(uid)}/${encodeURIComponent(bvid)}?${qs.toString()}`;
      if (IS_FILE) {
        location.hash = href;
        return;
      }
      history.replaceState({}, '', href);
      renderVideo(uid, bvid);
    } catch (err) {
      if (msg) msg.textContent = '失败：' + err.message;
      btn.disabled = false;
    }
  });
}

function bindVotes(uid, bvid, panel) {
  const row = panel.querySelector('.vote-row');
  if (!row) return;
  const msg = row.querySelector('#vote-msg');
  row.querySelectorAll('[data-winner]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/votes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'video', id: `${uid}/${bvid}`, winner: btn.dataset.winner }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
        if (msg) msg.textContent = `已记录（累计 A ${body.stats.a} : B ${body.stats.b} : 平 ${body.stats.tie}）`;
      } catch (err) {
        if (msg) msg.textContent = '记录失败：' + err.message;
      }
    });
  });
}

/* -------------------------------- 搜索 -------------------------------- */

function simpleMd(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let listOpen = false;
  const inline = (s) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      if (listOpen) {
        out.push('</ul>');
        listOpen = false;
      }
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      if (listOpen) {
        out.push('</ul>');
        listOpen = false;
      }
      const lvl = Math.min(6, h[1].length + 1);
      out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`);
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      if (!listOpen) {
        out.push('<ul>');
        listOpen = true;
      }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    if (listOpen) {
      out.push('</ul>');
      listOpen = false;
    }
    out.push(`<p>${inline(line)}</p>`);
  }
  if (listOpen) out.push('</ul>');
  return out.join('\n');
}

async function renderSearch(qs) {
  const q = qs.get('q') || '';
  const type = qs.get('type') || 'all';
  const from = qs.get('from') || '';
  const to = qs.get('to') || '';

  mountPage(`<a class="back" href="/" data-link>← 返回总览</a>
    <section class="hero"><h1>搜索</h1><p>跨 UP 主搜标题、参考站总结、动态正文；日期按发布时间过滤，留空表示不限。</p></section>
    <form class="filter-bar" id="filter-form">
      <input type="search" name="q" value="${esc(q)}" placeholder="关键词，空格分隔多个" />
      <select name="type">
        <option value="all"${type === 'all' ? ' selected' : ''}>全部</option>
        <option value="video"${type === 'video' ? ' selected' : ''}>只看视频</option>
        <option value="dynamic"${type === 'dynamic' ? ' selected' : ''}>只看动态</option>
        <option value="report"${type === 'report' ? ' selected' : ''}>只看晨报</option>
      </select>
      <label class="date-field">从 <input type="date" name="from" value="${esc(from)}" /></label>
      <label class="date-field">到 <input type="date" name="to" value="${esc(to)}" /></label>
      <button class="btn sm" type="submit">搜索</button>
      <a class="btn ghost sm" href="/search" data-link>清空</a>
    </form>
    <div id="search-body"><div class="loading-row"><span class="spinner"></span> 检索中…</div></div>`);

  const input = document.getElementById('search-input');
  if (input) input.value = q;

  document.getElementById('filter-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const params = new URLSearchParams();
    for (const [k, v] of fd.entries()) if (String(v).trim()) params.set(k, String(v).trim());
    navigate(`/search${params.toString() ? '?' + params.toString() : ''}`);
  });

  const body = document.getElementById('search-body');
  try {
    const params = new URLSearchParams({ q, type, from, to, limit: '40' });
    const [{ data: res }, { data: uppers }] = await Promise.all([
      api(`/api/search?${params.toString()}`),
      api('/api/uppers').catch(() => ({ data: [] })),
    ]);
    const nameOf = new Map((Array.isArray(uppers) ? uppers : []).map((u) => [String(u.uid), u.name]));
    const g = res?.groups || { videos: [], dynamics: [], reports: [] };

    if (!res?.total) {
      body.innerHTML = `<div class="empty">没有命中。换个关键词，或清掉日期限制试试。</div>`;
      return;
    }

    const parts = [`<div class="section-head"><h2>共 ${res.total} 条</h2><span class="hint">${q ? `关键词「${esc(q)}」` : '全部内容'}</span></div>`];

    if (g.videos.length) {
      parts.push(`<h3 class="result-h">视频 · ${g.videos.length}</h3><div class="video-grid">${g.videos
        .map((v) => videoCard(v, v.uid, nameOf.get(v.uid) || ''))
        .join('')}</div>`);
    }
    if (g.dynamics.length) {
      parts.push(`<h3 class="result-h">动态 · ${g.dynamics.length}</h3><div class="dyn-grid">${g.dynamics
        .map(
          (d) => `<article class="dyn-card">
            <div class="dyn-head"><span class="chip">${esc(d.type || '动态')}</span>
              <span class="chip">${esc(nameOf.get(d.uid) || d.uid)}</span>
              <span class="muted small">${esc(fmtDate(d.pub_ts))}</span></div>
            <p class="text clamped">${esc((d.text || '').slice(0, 220) || '（无正文）')}</p>
            <div class="dyn-meta">${d.url ? `<a class="small" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">打开原动态 ↗</a>` : ''}</div>
          </article>`
        )
        .join('')}</div>`);
    }
    if (g.reports.length) {
      parts.push(`<h3 class="result-h">晨报 · ${g.reports.length}</h3><div class="report-list">${g.reports
        .map(
          (r) => `<a class="report-item" href="/report/${esc(r.date)}" data-link>
            <span class="chip accent">${esc(r.date)}</span>
            <span class="ri-title">${esc((r.content || '').split('\n')[0].replace(/^#+\s*/, '') || '日报')}</span>
            <span class="muted small">${esc(r.model || '')}</span>
          </a>`
        )
        .join('')}</div>`);
    }

    body.innerHTML = parts.join('');
  } catch (err) {
    body.innerHTML = errorBlock(err);
    bindRetry(() => renderSearch(qs));
  }
}

/* -------------------------------- 晨报 -------------------------------- */

async function renderReportList() {
  mountPage(`<a class="back" href="/" data-link>← 返回总览</a>
    <section class="hero"><h1>每日晨报</h1><p>参考站每天一期的观点综述，原样保留；也可以生成一份用自己的模型写的版本做对比。</p></section>
    <div id="report-body"><div class="loading-row"><span class="spinner"></span> 正在读取…</div></div>`);

  const body = document.getElementById('report-body');
  try {
    const { data } = await api('/api/report/list?limit=60');
    const list = Array.isArray(data) ? data : [];
    if (!list.length) {
      body.innerHTML = `<div class="empty">还没有晨报。先跑一次 <span class="mono">node sync.mjs</span>。</div>`;
      return;
    }
    body.innerHTML = `<div class="section-head"><h2>共 ${list.length} 期</h2><span class="hint">按日期倒序</span></div>
      <div class="report-list">${list
        .map(
          (r) => `<a class="report-item" href="/report/${esc(r.date)}" data-link>
            <span class="chip accent">${esc(r.date)}</span>
            <span class="ri-title">${esc(r.title || '投资内容日报')}</span>
            <span class="muted small">${esc(r.model || '')} · ${r.chars} 字</span>
          </a>`
        )
        .join('')}</div>`;
  } catch (err) {
    body.innerHTML = errorBlock(err);
    bindRetry(() => renderReportList());
  }
}

async function renderReport(date) {
  mountPage(`<a class="back" href="/report" data-link>← 返回晨报列表</a>
    <div id="report-root"><div class="loading-row"><span class="spinner"></span> 正在读取 ${esc(date)}…</div></div>`);

  const root = document.getElementById('report-root');
  try {
    const { data } = await api(`/api/report?date=${encodeURIComponent(date)}`);
    const ref = data?.reference || null;
    const mine = data?.mine || null;
    let active = currentQuery().get('tab') || 'ref';
    if (!mine && ['mine', 'compare', 'map'].includes(active)) active = 'ref';

    root.innerHTML = `<section class="hero" style="padding-top:0">
        <h1>${esc(date)} 晨报</h1>
        <p>${ref ? `参考站版本由 ${esc(ref.model || '未知模型')} 生成` : '参考站这一期缺失'}${mine ? `；我的版本由 ${esc(mine.model)} 生成` : ''}</p>
      </section>
      ${tabBar(
        [
          { key: 'ref', label: '参考站晨报' },
          { key: 'mine', label: mine ? '我的晨报' : '我的晨报（未生成）' },
          { key: 'compare', label: '并排对比', disabled: !mine },
          { key: 'map', label: '思维导图', disabled: !mine },
        ],
        active,
        'report-tab'
      )}
      <div id="report-panel"></div>`;

    const panel = document.getElementById('report-panel');
    const collapsed = new Set();

    function paint(tab) {
      document.querySelectorAll('.tab[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      if (tab === 'mine') {
        panel.innerHTML = mine ? reportMinePanel(mine) : pendingReportPanel(date);
        bindReportGen(date, panel);
      } else if (tab === 'compare') {
        panel.innerHTML = reportComparePanel(ref, mine, date);
        bindVotes('report', date, panel);
        bindReportGen(date, panel);
      } else if (tab === 'map') {
        panel.innerHTML = mindmapPanel(mine);
        const host = panel.querySelector('#mindmap');
        if (host && mine?.mindmap) drawMindmap(host, mine.mindmap, collapsed);
        bindMindmapExport(panel, { ...mine, date });
      } else {
        panel.innerHTML = `<section class="card"><h2>参考站晨报 <span class="chip">${esc(ref?.model || '')}</span></h2>
          <div class="md-body">${ref ? simpleMd(ref.content) : '<p class="empty-inline">这一期没有参考站内容。</p>'}</div></section>`;
      }
    }

    document.querySelectorAll('.tab[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const qs = new URLSearchParams(currentQuery());
        qs.set('tab', btn.dataset.tab);
        const href = `/report/${encodeURIComponent(date)}?${qs.toString()}`;
        if (IS_FILE) history.replaceState({}, '', `#${href}`);
        else history.replaceState({}, '', href);
        paint(btn.dataset.tab);
      });
    });

    paint(active);
  } catch (err) {
    root.innerHTML = errorBlock(err);
    bindRetry(() => renderReport(date));
  }
}

function reportMinePanel(mine) {
  const consensus = Array.isArray(mine?.consensus) ? mine.consensus : [];
  const divergence = Array.isArray(mine?.divergence) ? mine.divergence : [];
  const actions = Array.isArray(mine?.actions) ? mine.actions : [];
  return `<section class="card">
    <h2>我的晨报 <span class="chip accent">${esc(mine?.model || '')}</span>
      <span class="muted small">${mine?.generated_at ? fmtAgo(Math.round(mine.generated_at / 1000)) + '生成' : ''} · 素材 ${mine?.material_count || 0} 条</span>
    </h2>
    ${mine?.mainline ? `<p class="mainline">主线：${esc(mine.mainline)}</p>` : ''}
    <p class="summary-text">${esc(mine?.summary || '（空）')}</p>
    ${
      consensus.length
        ? `<h3 class="result-h">共识</h3><ul class="cmp-points">${consensus
            .map((c) => `<li>${esc(c.point || '')}<span class="muted">（${(c.sources || []).map(esc).join('、')}）</span></li>`)
            .join('')}</ul>`
        : ''
    }
    ${
      divergence.length
        ? `<h3 class="result-h">分歧</h3><ul class="cmp-points">${divergence
            .map((d) => `<li>${esc(d.point || '')}<span class="muted">（${(d.sides || []).map(esc).join(' / ')}）</span></li>`)
            .join('')}</ul>`
        : ''
    }
    ${
      actions.length
        ? `<h3 class="result-h">表态</h3><div class="pt-meta">${actions
            .map((a) => `<span class="chip">${esc(a.author || '')}：${esc(a.stance || '未明确')}/${esc(a.action || '未明确')}</span>`)
            .join('')}</div>`
        : ''
    }
    ${mine?.warnings?.length ? `<div class="banner" style="margin-top:12px">⚠ ${mine.warnings.map(esc).join('；')}</div>` : ''}
    <div style="margin-top:12px"><button class="btn ghost sm" type="button" data-gen-report="1" data-force="1">重新生成</button>
      <span class="muted small" id="gen-report-msg" style="margin-left:10px"></span></div>
  </section>`;
}

function pendingReportPanel(date) {
  return `<section class="card">
    <h2>我的晨报</h2>
    <p class="empty-inline">${esc(date)} 还没有用你自己的模型生成过综述。</p>
    <div style="margin-top:12px">
      <button class="btn" type="button" data-gen-report="1">生成我的晨报</button>
      <span class="muted small" id="gen-report-msg" style="margin-left:10px">会读取当天各 UP 主的视频摘要，约 10-30 秒</span>
    </div>
  </section>`;
}

function reportComparePanel(ref, mine, date) {
  return `<section class="card">
    <h2>并排对比 · ${esc(date)}</h2>
    <div class="cmp-grid">
      <div class="cmp-col">
        <div class="cmp-head"><span class="chip">A · 参考站（${esc(ref?.model || '')}）</span></div>
        <div class="md-body">${ref ? simpleMd(ref.content) : '（缺失）'}</div>
      </div>
      <div class="cmp-col">
        <div class="cmp-head"><span class="chip accent">B · 我的模型（${esc(mine?.model || '')}）</span></div>
        <p class="summary-text">${esc(mine?.summary || '（空）')}</p>
        ${
          (mine?.consensus || []).length
            ? `<ul class="cmp-points">${mine.consensus.map((c) => `<li>${esc(c.point || '')}</li>`).join('')}</ul>`
            : ''
        }
      </div>
    </div>
    <div class="vote-row" data-target="report" data-id="${esc(date)}">
      <span class="muted small">你的判断：</span>
      <button class="btn sm" type="button" data-winner="a">A 参考站更好</button>
      <button class="btn sm" type="button" data-winner="b">B 我的更好</button>
      <button class="btn ghost sm" type="button" data-winner="tie">平局</button>
      <span class="muted small" id="vote-msg"></span>
    </div>
  </section>`;
}

function bindReportGen(date, panel) {
  const btn = panel.querySelector('[data-gen-report]');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const msg = panel.querySelector('#gen-report-msg');
    btn.disabled = true;
    if (msg) msg.innerHTML = '<span class="spinner"></span> 正在生成…';
    try {
      const force = btn.dataset.force === '1';
      const res = await fetch(`/api/mine/report?date=${encodeURIComponent(date)}${force ? '&force=1' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      renderReport(date);
    } catch (err) {
      if (msg) msg.textContent = '失败：' + err.message;
      btn.disabled = false;
    }
  });
}

/* -------------------------------- 决策参考 -------------------------------- */

const TIER_CLASS = { 空仓观望: 't0', 轻仓试错: 't1', 半仓跟随: 't2', 重仓参与: 't3' };

async function loadDecisionStrip() {
  const slot = document.getElementById('decision-slot');
  if (!slot) return;
  try {
    const { data } = await api('/api/decision');
    if (!data?.tier) return;
    slot.innerHTML = `<a class="decision-strip ${TIER_CLASS[data.tier] || 't1'}" href="/decision" data-link>
      <span class="ds-tier">${esc(data.tier)}</span>
      <span class="ds-head">${esc(data.headline || '')}</span>
      <span class="ds-meta">情绪分 ${data.score} · 多${data.bull}/中${data.neutral}/空${data.bear} · ${esc(data.date)}</span>
      <span class="ds-arrow">看完整决策卡 →</span>
    </a>`;
  } catch {
    slot.innerHTML = '';
  }
}

async function renderDecision(date) {
  mountPage(`<a class="back" href="/" data-link>← 返回总览</a>
    <div id="decision-root"><div class="loading-row"><span class="spinner"></span> 正在读取决策参考…</div></div>`);
  const root = document.getElementById('decision-root');

  try {
    const [docRes, listRes, btRes] = await Promise.all([
      api(`/api/decision${date ? `?date=${encodeURIComponent(date)}` : ''}`).catch(() => null),
      api('/api/decision/list?limit=40').catch(() => ({ data: [] })),
      api('/api/decision/backtest').catch(() => ({ data: null })),
    ]);
    const doc = docRes?.data || null;
    const list = Array.isArray(listRes?.data) ? listRes.data : [];
    const bt = btRes?.data || null;

    if (!doc) {
      root.innerHTML = `<section class="hero" style="padding-top:0"><h1>决策参考</h1>
        <p>把当天各 UP 主的观点归纳成「现在该不该下场、多重、什么条件下改变主意」。</p></section>
        <div class="empty">还没有生成决策卡。${STATIC_DATA ? '' : '点下面的按钮生成最近一交易日的版本。'}
        ${STATIC_DATA ? '' : '<div style="margin-top:14px"><button class="btn" type="button" id="gen-decision">生成决策卡</button><span class="muted small" id="gen-dmsg" style="margin-left:10px"></span></div>'}
        </div>`;
      bindDecisionGen();
      return;
    }

    const tierCls = TIER_CLASS[doc.tier] || 't1';
    const scenarios = Array.isArray(doc.scenarios) ? doc.scenarios : [];
    const sources = Array.isArray(doc.sources) ? doc.sources : [];
    const dynSignals = Array.isArray(doc.dynamic_signals) ? doc.dynamic_signals : [];

    root.innerHTML = `<section class="hero" style="padding-top:0;padding-bottom:12px">
        <h1>决策参考 · ${esc(doc.date)}</h1>
        <p>把当天各 UP 主的观点翻译成「该不该下场、多重、什么条件下改变主意」。数字由规则计算，叙事由模型归纳。</p>
      </section>

      <div class="dc-card ${tierCls}">
        <div class="dc-top">
          <span class="dc-tier">${esc(doc.tier)}</span>
          <span class="muted small">${esc(doc.date)} · ${esc(doc.model || '')} · ${doc.generated_at ? fmtAgo(Math.round(doc.generated_at / 1000)) : ''}生成</span>
        </div>
        <p class="dc-headline">${esc(doc.headline || '')}</p>
        <div class="dc-bar" title="情绪分 ${doc.score}/100">
          <div class="dc-bar-fill" style="width:${Math.max(2, Math.min(100, doc.score))}%"></div>
          <span class="dc-bar-label">情绪分 ${doc.score}/100</span>
        </div>
        <div class="dc-metrics">
          <span class="chip">看多 ${doc.bull}</span>
          <span class="chip">中性 ${doc.neutral}</span>
          <span class="chip">看空 ${doc.bear}</span>
          <span class="chip">分歧度 ${doc.divergence}</span>
          <span class="chip">素材：视频 ${doc.material?.videos || 0} · 动态 ${doc.material?.dynamics || 0}${doc.material?.has_report ? ' · 晨报' : ''}</span>
          ${doc.low_sample ? '<span class="chip">样本不足</span>' : ''}
        </div>
        <p class="muted small" style="margin:10px 0 0">档位依据：${esc(doc.tier_basis || '')}</p>
        <p class="dc-disclaimer">这是对公开观点的归纳，不构成投资建议；档位只是作者表态的映射，不代表适合你的仓位。</p>
        ${STATIC_DATA ? '' : '<div style="margin-top:10px"><button class="btn ghost sm" type="button" id="gen-decision">重新生成</button><span class="muted small" id="gen-dmsg" style="margin-left:10px"></span></div>'}
      </div>

      <section class="card">
        <h2>市场叙事</h2>
        <p class="summary-text">${esc(doc.narrative || '（无）')}</p>
        ${doc.confidence_note ? `<p class="muted small" style="margin-top:10px">素材说明：${esc(doc.confidence_note)}</p>` : ''}
      </section>

      ${
        scenarios.length
          ? `<section class="card"><h2>三种结局与对应动作</h2><div class="scenario-grid">${scenarios
              .map(
                (s) => `<div class="scenario">
                  <div class="sc-name">${esc(s.name || '')}</div>
                  <div class="sc-row"><span>触发</span>${esc(s.trigger || '')}</div>
                  <div class="sc-row"><span>做法</span>${esc(s.action || '')}</div>
                </div>`
              )
              .join('')}</div></section>`
          : ''
      }

      <div class="two-col">
        ${renderTriggerCard('可以考虑提高参与度', doc.add_triggers, 'add')}
        ${renderTriggerCard('应该降低参与度', doc.cut_triggers, 'cut')}
      </div>

      <div class="two-col">
        <section class="card"><h2>接下来盯什么</h2><ul class="plain-list">${(doc.watch_list || []).map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">（无）</li>'}</ul></section>
        <section class="card"><h2>什么情况下这个判断失效</h2><ul class="plain-list warn-list">${(doc.invalidations || []).map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">（无）</li>'}</ul></section>
      </div>

      ${
        dynSignals.length
          ? `<section class="card"><h2>动态里的补充信号</h2><ul class="plain-list">${dynSignals
              .map((d) => `<li><b>${esc(d.author || '')}</b> <span class="chip">${esc(d.stance || '未明确')}</span> ${esc(d.quote || '')}</li>`)
              .join('')}</ul><p class="muted small">动态比较碎片，仅作参考，不作为主要依据。</p></section>`
          : ''
      }

      <section class="card">
        <h2>素材与溯源</h2>
        <ul class="source-list">${sources
          .map(
            (s) => `<li>
              <a href="/video/${encodeURIComponent(s.uid)}/${encodeURIComponent(s.bvid)}" data-link>${esc(s.title)}</a>
              <span class="muted small">${esc(s.name)} · ${esc(fmtDate(s.pub_ts))}${s.stance ? ` · ${esc(s.stance.market)}/${esc(s.stance.action)}` : ''}</span>
              <a class="small" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">原视频 ↗</a>
            </li>`
          )
          .join('')}</ul>
      </section>

      ${renderBacktest(bt)}
      ${renderDecisionHistory(list, doc.date)}`;

    bindDecisionGen();
    bindDecisionLinks();
  } catch (err) {
    root.innerHTML = errorBlock(err);
    bindRetry(() => renderDecision(date));
  }
}

function renderTriggerCard(title, items, kind) {
  const list = Array.isArray(items) ? items : [];
  return `<section class="card trigger-card ${kind}">
    <h2>${esc(title)}</h2>
    <ul class="plain-list">${list.map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">（模型未给出，可重新生成）</li>'}</ul>
  </section>`;
}

function renderBacktest(bt) {
  const rows = Array.isArray(bt?.rows) ? bt.rows.slice().reverse() : [];
  const stats = bt?.stats;
  if (!rows.length) {
    return `<section class="card"><h2>历史命中率</h2><p class="muted small">${esc(bt?.error || '还没有足够的历史决策卡（至少要有两期 + 指数数据）才能回测。')}</p></section>`;
  }
  return `<section class="card">
    <h2>历史命中率 <span class="chip">${stats?.hit ?? 0}/${stats?.count ?? rows.length} · ${stats?.rate ?? 0}%</span></h2>
    <p class="muted small">判定口径：空仓/轻仓看「次日涨幅≤+0.3%」；半仓看「次日涨跌≤0.8%」；重仓看「次日涨幅≥+0.3%」。上证指数来自东方财富公开接口，仅按收盘价对比。</p>
    <div class="bt-table">
      <div class="bt-row bt-head"><span>日期</span><span>档位</span><span>情绪分</span><span>次日涨跌</span><span>判定</span></div>
      ${rows
        .map(
          (r) => `<div class="bt-row"><span>${esc(r.date)}</span><span>${esc(r.tier)}</span><span>${r.score}</span>
            <span class="${r.next_change >= 0 ? 'up' : 'down'}">${r.next_change >= 0 ? '+' : ''}${r.next_change}%</span>
            <span>${r.hit ? '<span class="chip ok">对</span>' : '<span class="chip bad">错</span>'}</span></div>`
        )
        .join('')}
    </div>
  </section>`;
}

function renderDecisionHistory(list, current) {
  if (!list.length) return '';
  return `<section class="card">
    <h2>历史决策卡</h2>
    <div class="report-list">${list
      .map(
        (d) => `<a class="report-item${d.date === current ? ' current' : ''}" href="/decision/${esc(d.date)}" data-link>
          <span class="chip ${TIER_CLASS[d.tier] || ''}">${esc(d.tier)}</span>
          <span class="ri-title">${esc(d.headline || '')}</span>
          <span class="muted small">${esc(d.date)} · 情绪分 ${d.score}</span>
        </a>`
      )
      .join('')}</div>
  </section>`;
}

function bindDecisionGen() {
  const btn = document.getElementById('gen-decision');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const msg = document.getElementById('gen-dmsg');
    btn.disabled = true;
    if (msg) msg.innerHTML = '<span class="spinner"></span> 正在归纳（约 20-40 秒）…';
    try {
      const res = await fetch('/api/decision', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || `HTTP ${res.status}`);
      location.reload();
    } catch (err) {
      if (msg) msg.textContent = '失败：' + err.message;
      btn.disabled = false;
    }
  });
}

function bindDecisionLinks() {
  /* 决策卡里的站内链接交给全局 data-link 处理，无需额外绑定 */
}

/* -------------------------------- 启动 -------------------------------- */

render();
