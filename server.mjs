import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CACHE_TTL_MS,
  DATA_DIR,
  diskGet,
  diskPut,
  keyFor,
  memGet,
  memPeek,
  memSet,
  readJsonFile,
} from './lib/cache.mjs';
import * as src from './lib/source.mjs';
import { localToken, llmConfig, llmReady } from './lib/config.mjs';
import { ensureIndex, getReport, indexStats, listReports, search } from './lib/search.mjs';
import { createScheduler, appendLog, readLog, formatLocal } from './lib/schedule.mjs';
import { runSync } from './lib/sync.mjs';
import {
  addVote,
  fillMine,
  readMineReport,
  readMineVideo,
  readVotes,
  summarizeReport,
  summarizeVideo,
  voteStats,
} from './lib/summarize.mjs';
import { readUsage } from './lib/llm.mjs';
import { backtest, buildDecision, latestMaterialDate, listDecisions, readDecision } from './lib/decision.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const ROSTER_FILE = path.join(DATA_DIR, 'uppers.json');

const UID_RE = /^\d{3,20}$/;
const BVID_RE = /^[A-Za-z0-9]{4,24}$/;
const PORT_CANDIDATES = [Number(process.env.PORT || 8787), 8788, 8789, 8790];
const SYNC_TIMES = String(process.env.SYNC_TIMES || '08:30,15:30')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const PUBLIC_URL_FILE = path.join(DATA_DIR, 'public-url.txt');

let scheduler = null;
let syncing = false;

async function readPublicUrl() {
  try {
    return JSON.parse(await fs.readFile(PUBLIC_URL_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/* ------------------------------- 缓存包装 ------------------------------- */

/**
 * 缓存优先：内存未过期 → 直接返回；否则打上游并落盘；
 * 上游失败 → 回退磁盘旧快照，标记 stale。
 */
async function cached(pathStr, fetcher, { ttl = CACHE_TTL_MS } = {}) {
  const key = keyFor(pathStr);
  const hit = memGet(key, ttl);
  if (hit) return { data: hit.data, ts: hit.ts, stale: false, source: 'memory' };

  try {
    const data = await fetcher();
    const ts = Date.now();
    memSet(key, data, ts);
    await diskPut(key, pathStr, data).catch(() => {});
    return { data, ts, stale: false, source: 'upstream' };
  } catch (err) {
    const disk = await diskGet(key);
    if (disk) {
      memSet(key, disk.data, disk.ts);
      return { data: disk.data, ts: disk.ts, stale: true, error: err?.code || 'UPSTREAM', source: 'disk' };
    }
    const peek = memPeek(key);
    if (peek) return { data: peek.data, ts: peek.ts, stale: true, error: err?.code || 'UPSTREAM', source: 'memory' };
    throw err;
  }
}

/* --------------------------------- 工具 --------------------------------- */

function json(res, body, status = 200, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function withCacheHeaders(res, result) {
  const headers = {
    'X-Cache': result.stale ? 'stale' : result.source === 'memory' ? 'hit' : 'miss',
    'X-Cache-Ts': String(result.ts || 0),
  };
  if (result.stale && result.ts) {
    res.setHeader('Warning', `110 - "Response is Stale"`);
  }
  return headers;
}

/** 只允许本机、且不经过公网隧道的写请求（用于触发总结）。 */
function isLocalWrite(req) {
  if (localToken) return req.headers['x-local-token'] === localToken;
  const ip = req.socket.remoteAddress || '';
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const viaTunnel = Boolean(req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for']);
  return loopback && !viaTunnel;
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > limit) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function bad(res, message, status = 400) {
  json(res, { error: 'bad_request', message }, status);
  return true;
}

function clampInt(raw, def, min, max) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** 严格校验 YYYY-MM-DD（挡住 2026-13-99 这类）。 */
function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/* -------------------------------- 名单合并 ------------------------------- */

async function buildUppers() {
  const roster = await readJsonFile(ROSTER_FILE, []);
  let mirror = null;
  let result = null;

  try {
    result = await cached('/api/uppers', src.listUppers);
    mirror = Array.isArray(result.data) ? result.data : [];
  } catch {
    mirror = [];
  }

  const byUid = new Map(mirror.map((u) => [String(u?.uid), u]));
  const list = (Array.isArray(roster) ? roster : [])
    .map((item) => {
      const uid = String(item?.uid || '').trim();
      if (!UID_RE.test(uid)) return null;
      const m = byUid.get(uid);
      return {
        uid,
        name: item?.name || m?.name || uid,
        note: item?.note || '',
        space: `https://space.bilibili.com/${uid}`,
        video_count: m?.video_count ?? null,
        dynamic_count: m?.dynamic_count ?? null,
        last_crawl_ts: m?.last_crawl_ts ?? null,
        history_status: m?.history_status ?? 'unknown',
        had_data: Boolean(m),
      };
    })
    .filter(Boolean);

  return {
    data: list,
    ts: result?.ts || 0,
    stale: result?.stale ?? true,
    source: result?.source || 'local',
  };
}

/* ---------------------------------- API --------------------------------- */

async function handleApi(req, res, url) {
  const segments = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const [, a, b, c, d] = segments;
  const q = url.searchParams;

  const method = (req.method || 'GET').toUpperCase();
  const isWrite = method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH';
  if (isWrite) {
    const knownWrite = a === 'mine' || a === 'votes' || a === 'admin' || a === 'decision';
    if (!knownWrite) return json(res, { error: 'read_only', message: '本站只读，不代理任何写操作' }, 405);
    if (!isLocalWrite(req)) {
      return json(res, { error: 'forbidden', message: '生成类操作只允许本机访问，公网隧道下不可用' }, 403);
    }
  } else if (method !== 'GET' && method !== 'HEAD') {
    return json(res, { error: 'read_only' }, 405);
  }

  // GET /api/health
  if (a === 'health') {
    return json(res, {
      ok: true,
      base: src.BASE,
      roster_file: ROSTER_FILE,
      cache_ttl_ms: CACHE_TTL_MS,
      now: Date.now(),
    });
  }

  // GET /api/uppers
  if (a === 'uppers' && !b) {
    const merged = await buildUppers();
    return json(res, merged.data, 200, withCacheHeaders(res, merged));
  }

  // GET /api/uppers/:uid/videos?limit&offset
  if (a === 'uppers' && b && c === 'videos' && !d) {
    if (!UID_RE.test(b)) return bad(res, 'uid 只能是数字');
    const limit = clampInt(q.get('limit'), 30, 1, 50);
    const offset = clampInt(q.get('offset'), 0, 0, 5000);
    const upstreamPath = `/api/uppers/${encodeURIComponent(b)}/videos?limit=${limit}&offset=${offset}`;
    let result;
    try {
      result = await cached(upstreamPath, () => src.listVideos(b, limit, offset));
    } catch (err) {
      // 上游对这个 uid 没有数据（404）时按空列表处理，交给前端显示空态
      if (/^HTTP_4/.test(String(err?.code))) return json(res, [], 200, { 'X-Cache': 'empty' });
      throw err;
    }
    const arr = Array.isArray(result.data) ? result.data : [];
    const data = arr.map((v) => ({
      bvid: v?.bvid || '',
      uid: v?.uid || b,
      title: v?.title || '(无标题)',
      cover: v?.cover || '',
      pub_ts: v?.pub_ts || 0,
      play: v?.play ?? 0,
      url: v?.url || '',
      bv: src.extractBv(v?.url),
      desc: v?.desc || '',
      summary: v?.summary || '',
      image_desc: v?.image_desc || '',
    }));
    return json(res, data, 200, withCacheHeaders(res, result));
  }

  // GET /api/uppers/:uid/dynamics?limit&offset
  if (a === 'uppers' && b && c === 'dynamics' && !d) {
    if (!UID_RE.test(b)) return bad(res, 'uid 只能是数字');
    const limit = clampInt(q.get('limit'), 30, 1, 50);
    const offset = clampInt(q.get('offset'), 0, 0, 5000);
    const upstreamPath = `/api/uppers/${encodeURIComponent(b)}/dynamics?limit=${limit}&offset=${offset}`;
    let result;
    try {
      result = await cached(upstreamPath, () => src.listDynamics(b, limit, offset));
    } catch (err) {
      if (/^HTTP_4/.test(String(err?.code))) return json(res, [], 200, { 'X-Cache': 'empty' });
      throw err;
    }
    const arr = Array.isArray(result.data) ? result.data : [];
    const typeLabels = { video: '投稿', av: '投稿', text: '动态', word: '动态', draw: '图文', opus: '图文', forward: '转发' };
    const data = arr.map((d) => ({
      dyn_id: d?.dyn_id || '',
      uid: d?.uid || b,
      type: String(d?.type || '').toLowerCase(),
      type_label: typeLabels[String(d?.type || '').toLowerCase()] || '动态',
      text: d?.text || '',
      pub_ts: d?.pub_ts || 0,
      url: d?.url || '',
      pics: Array.isArray(d?.pics) ? d.pics.slice(0, 9) : [],
      image_desc: d?.image_desc || '',
      is_charge_exclusive: d?.is_charge_exclusive === true,
    }));
    return json(res, data, 200, withCacheHeaders(res, result));
  }

  // GET /api/video/:uid/:bvid  →  { meta, reading }
  if (a === 'video' && b && c && !d) {
    if (!UID_RE.test(b)) return bad(res, 'uid 只能是数字');
    if (!BVID_RE.test(c)) return bad(res, 'bvid 格式不正确');

    const readingPath = `/api/uppers/${b}/videos/${c}/reading`;
    const [readingSettled] = await Promise.allSettled([
      cached(readingPath, () => src.getReading(b, c)),
    ]);

    const reading = readingSettled.status === 'fulfilled' ? readingSettled.value : null;

    let meta = null;
    let metaState = null;
    try {
      metaState = await cached(`/api/uppers/${b}/videos/${c}/meta`, () => src.findVideoMeta(b, c));
      meta = metaState.data;
    } catch {
      meta = null;
    }

    if (!reading && !meta) {
      return json(res, { error: 'not_found', message: '该视频没有数据（可能超出已抓取范围）' }, 404);
    }

    const stale = Boolean(reading?.stale || metaState?.stale);
    const ts = Math.max(reading?.ts || 0, metaState?.ts || 0);
    const video = reading?.data?.video || {};
    const mergedMeta = {
      bvid: c,
      uid: b,
      title: meta?.title || video?.title || '(无标题)',
      url: meta?.url || video?.url || '',
      bv: src.extractBv(meta?.url || video?.url),
      cover: meta?.cover || '',
      pub_ts: meta?.pub_ts || video?.pub_ts || 0,
      play: meta?.play ?? 0,
      desc: meta?.desc || '',
      summary: meta?.summary || '',
      image_desc: meta?.image_desc || '',
    };

    return json(
      res,
      { meta: mergedMeta, reading: reading?.data || null },
      200,
      withCacheHeaders(res, { stale, ts })
    );
  }

  // GET /api/summaries?limit=2
  if (a === 'summaries' && !b) {
    const limit = clampInt(q.get('limit'), 2, 1, 10);
    const result = await cached(`/api/summaries?limit=${limit}`, () => src.listSummaries(limit));
    return json(res, result.data, 200, withCacheHeaders(res, result));
  }

  // POST /api/admin/sync-now  手动跑一次完整同步（仅本机，用于验证定时链路）
  if (a === 'admin' && b === 'sync-now' && isWrite) {
    if (syncing) return json(res, { started: false, message: '已经有一轮在跑' }, 409);
    runScheduledSync('manual').catch((err) => console.error('[admin] 手动同步失败：' + (err?.message || err)));
    return json(res, { started: true }, 202);
  }

  // GET /api/admin/state
  if (a === 'admin' && b === 'state') {
    return json(res, { syncing, next_at: scheduler ? scheduler.nextAt : 0, next_local: scheduler ? formatLocal(scheduler.nextAt) : '' });
  }

  // GET /api/search?q=&type=&from=&to=&uid=&limit=
  if (a === 'search') {
    const result = await search({
      q: q.get('q') || '',
      type: q.get('type') || 'all',
      from: q.get('from') || '',
      to: q.get('to') || '',
      uid: q.get('uid') || '',
      limit: clampInt(q.get('limit'), 40, 1, 200),
    });
    return json(res, result);
  }

  // GET /api/report/list?limit&from&to
  if (a === 'report' && b === 'list') {
    await ensureIndex();
    return json(res, listReports({ from: q.get('from') || '', to: q.get('to') || '', limit: clampInt(q.get('limit'), 60, 1, 200) }));
  }

  // GET /api/report?date=YYYY-MM-DD  → { date, reference, mine }
  if (a === 'report' && !b) {
    await ensureIndex();
    let date = q.get('date') || '';
    if (!/\d{4}-\d{2}-\d{2}/.test(date)) {
      const latest = listReports({ limit: 1 })[0];
      date = latest?.date || new Date().toISOString().slice(0, 10);
    }
    const reference = getReport(date);
    const mine = await readMineReport(date);
    if (!reference && !mine) return json(res, { error: 'not_found', message: `没有 ${date} 的日报` }, 404);
    return json(res, { date, reference, mine, mine_ready: llmReady });
  }

  // POST /api/mine/report?date=  （生成我的日报总结）
  if (a === 'mine' && b === 'report' && isWrite) {
    await readBody(req);
    const date = q.get('date') || '';
    if (!isValidDate(date)) return bad(res, 'date 必须是 YYYY-MM-DD');
    try {
      const r = await summarizeReport({ date, force: q.get('force') === '1' });
      return json(res, { ok: true, cached: r.cached, data: r.data });
    } catch (err) {
      return json(res, { error: 'llm_failed', message: String(err?.message || err) }, 502);
    }
  }

  // GET/POST /api/mine/video/:uid/:bvid
  if (a === 'mine' && b === 'video' && c && d) {
    if (!UID_RE.test(c)) return bad(res, 'uid 只能是数字');
    if (!BVID_RE.test(d)) return bad(res, 'bvid 格式不正确');
    if (isWrite) {
      await readBody(req);
      try {
        const r = await summarizeVideo({ uid: c, bvid: d, force: q.get('force') === '1' });
        return json(res, { ok: true, cached: r.cached, data: r.data });
      } catch (err) {
        const code = err?.code === 'NO_TRANSCRIPT' ? 409 : 502;
        return json(res, { error: err?.code || 'llm_failed', message: String(err?.message || err) }, code);
      }
    }
    const data = await readMineVideo(c, d);
    if (!data) return json(res, { error: 'not_found', message: '这条视频还没有自建总结' }, 404);
    return json(res, data);
  }

  // GET/POST /api/votes
  if (a === 'votes') {
    if (isWrite) {
      const body = await readBody(req);
      const winner = String(body.winner || '');
      if (!['a', 'b', 'tie'].includes(winner)) return bad(res, 'winner 必须是 a / b / tie');
      if (!body.target || !body.id) return bad(res, '缺少 target 或 id');
      await addVote({ target: String(body.target), id: String(body.id), winner, note: body.note || '' });
    }
    const items = await readVotes();
    return json(res, { stats: voteStats(items), items: items.slice(0, 50) });
  }

  // GET /api/usage
  if (a === 'usage') {
    const [usage, votes] = await Promise.all([readUsage(), readVotes()]);
    await ensureIndex();
    return json(res, {
      llm_ready: llmReady,
      model: llmConfig.model,
      usage,
      votes: voteStats(votes),
      index: indexStats(),
    });
  }

  // GET /api/schedule
  if (a === 'schedule') {
    const [log, publicUrl] = await Promise.all([readLog(10), readPublicUrl()]);
    return json(res, {
      times: SYNC_TIMES,
      next_at: scheduler ? scheduler.nextAt : 0,
      next_local: scheduler ? formatLocal(scheduler.nextAt) : '',
      recent: log,
      public_url: publicUrl?.url || '',
    });
  }

  // GET /api/public-url
  if (a === 'public-url') {
    return json(res, (await readPublicUrl()) || { url: '', at: 0 });
  }

  // GET /api/decision?date=YYYY-MM-DD（缺省取最近一期）
  // POST /api/decision?date=...  生成（仅本机）
  if (a === 'decision' && !b) {
    if (isWrite) {
      await readBody(req);
      let date = q.get('date') || '';
      if (!date) date = await latestMaterialDate();
      if (!isValidDate(date)) return bad(res, '没有可用素材日期或 date 非法');
      try {
        const r = await buildDecision({ date, force: q.get('force') === '1' });
        return json(res, { ok: true, cached: r.cached, data: r.data });
      } catch (err) {
        return json(res, { error: 'decision_failed', message: String(err?.message || err) }, 502);
      }
    }
    const date = q.get('date') || '';
    if (date && !isValidDate(date)) return bad(res, 'date 必须是 YYYY-MM-DD');
    const doc = date ? await readDecision(date) : (await latestDecisionDoc());
    if (!doc) return json(res, { error: 'not_found', message: '还没有生成决策参考' }, 404);
    return json(res, doc);
  }

  // GET /api/decision/list
  if (a === 'decision' && b === 'list') {
    return json(res, await listDecisions(clampInt(q.get('limit'), 30, 1, 200)));
  }

  // GET /api/decision/backtest
  if (a === 'decision' && b === 'backtest') {
    const result = await backtest();
    return json(res, result);
  }

  return json(res, { error: 'not_found', message: '未知接口' }, 404);
}

/** 最近一期已生成的决策卡。 */
async function latestDecisionDoc() {
  const list = await listDecisions(1);
  return list.length ? readDecision(list[0].date) : null;
}

/* --------------------------------- 静态 --------------------------------- */

const STATIC_FILES = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

async function serveFile(res, file, type) {
  try {
    const buf = await fs.readFile(path.join(PUBLIC, file));
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': type.startsWith('text/html') ? 'no-store' : 'public, max-age=300',
    });
    res.end(buf);
    return true;
  } catch {
    return false;
  }
}

async function handleStatic(req, res, pathname) {
  const file = STATIC_FILES[pathname];
  if (file) {
    if (await serveFile(res, file[0], file[1])) return;
    return json(res, { error: 'not_found' }, 404);
  }

  // 前端路由统一回落到 index.html
  const isPage =
    pathname === '/' ||
    pathname === '/index.html' ||
    /^\/search\/?$/.test(pathname) ||
    /^\/report(\/\d{4}-\d{2}-\d{2})?\/?$/.test(pathname) ||
    /^\/decision(\/\d{4}-\d{2}-\d{2})?\/?$/.test(pathname) ||
    /^\/upper\/[^/]+\/?$/.test(pathname) ||
    /^\/video\/[^/]+\/[^/]+\/?$/.test(pathname);

  if (isPage) {
    if (await serveFile(res, 'index.html', 'text/html; charset=utf-8')) return;
  }
  return json(res, { error: 'not_found', message: '页面不存在' }, 404);
}

/* --------------------------------- 启动 --------------------------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  let pathname = url.pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    /* 保留原始 pathname */
  }

  try {
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await handleStatic(req, res, pathname);
    }
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const code = err?.code || 'INTERNAL';
    const status = /^HTTP_4/.test(code) ? 404 : code === 'TIMEOUT' || code === 'NETWORK' ? 502 : 500;
    json(res, { error: 'upstream_error', code, message: err?.message || '请求失败' }, status);
  }
});

server.on('clientError', (err, socket) => {
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

async function listen(port) {
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

let listeningPort = 0;
for (const port of PORT_CANDIDATES) {
  try {
    await listen(port);
    listeningPort = port;
    break;
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
  }
}

if (!listeningPort) {
  console.error('所有候选端口都被占用：' + PORT_CANDIDATES.join(', '));
  process.exit(1);
}

console.log(`[bili-up-monitor] http://127.0.0.1:${listeningPort}`);
console.log(`[bili-up-monitor] 数据源 ${src.BASE}（镜像只读，缓存 ${Math.round(CACHE_TTL_MS / 1000)}s）`);
console.log(`[bili-up-monitor] 自建总结 ${llmReady ? `已就绪（${llmConfig.model}）` : '不可用（无可用 key）'}`);

/* ------------------------------- 定时同步 ------------------------------- */

async function runScheduledSync(reason) {
  if (syncing) return { skipped: true };
  syncing = true;
  const started = Date.now();
  try {
    const stat = await runSync({ videos: 24, readings: 8, dynamics: 60 });
    let mineDone = 0;
    let mineFailed = 0;
    try {
      const mine = await fillMine({ limit: llmConfig.batch });
      mineDone = mine.done.length;
      mineFailed = mine.failed.length;
    } catch {
      mineFailed += 1;
    }
    await ensureIndex({ maxAgeMs: 1 });
    let decisionDate = null;
    try {
      const d = await latestMaterialDate();
      if (d) {
        await buildDecision({ date: d });
        decisionDate = d;
      }
    } catch (err) {
      console.log(`[schedule] 决策卡生成失败：${err?.message || err}`);
    }
    await appendLog({
      ok: true,
      reason,
      ms: Date.now() - started,
      videos: stat.videos,
      dynamics: stat.dynamics,
      mine_done: mineDone,
      mine_failed: mineFailed,
      decision: decisionDate,
    });
    console.log(`[schedule] 同步完成：视频 ${stat.videos} · 动态 ${stat.dynamics} · 新增总结 ${mineDone}`);
    return { ok: true, videos: stat.videos, dynamics: stat.dynamics, mine_done: mineDone };
  } finally {
    syncing = false;
  }
}

if (process.env.DISABLE_SCHEDULE !== '1') {
  scheduler = createScheduler({ times: SYNC_TIMES, onRun: runScheduledSync });
} else {
  console.log('[schedule] 已禁用（DISABLE_SCHEDULE=1）');
}

// 预热检索索引，避免第一次搜索等扫描
ensureIndex({ maxAgeMs: 1 }).catch(() => {});
