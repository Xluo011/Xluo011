// 跨缓存检索：把 data/cache 里已抓的视频、动态、日报收进内存索引。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CACHE_DIR } from './cache.mjs';

const VIDEO_RE = /^\/api\/uppers\/(\d+)\/videos\?/;
const DYN_RE = /^\/api\/uppers\/(\d+)\/dynamics\?/;
const SUM_RE = /^\/api\/summaries\?/;

const state = {
  builtAt: 0,
  building: null,
  videos: [],
  dynamics: [],
  reports: [],
  uppers: new Map(),
};

const norm = (s) => String(s ?? '').toLowerCase();

function tsFromDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return 0;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000);
}

async function scanCache(dir = CACHE_DIR) {
  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return;
  }

  const videos = [];
  const dynamics = [];
  const reports = [];
  const seenV = new Set();
  const seenD = new Set();
  const seenR = new Set();

  for (const name of files) {
    if (!name.endsWith('.json')) continue;
    let obj;
    try {
      obj = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    const key = String(obj?.key || '');
    const data = obj?.data;
    if (!key || !data) continue;

    const vm = VIDEO_RE.exec(key);
    if (vm && Array.isArray(data)) {
      for (const v of data) {
        if (!v?.bvid || seenV.has(v.bvid)) continue;
        seenV.add(v.bvid);
        videos.push({
          kind: 'video',
          uid: String(vm[1]),
          bvid: v.bvid,
          title: v.title || '',
          cover: v.cover || '',
          pub_ts: v.pub_ts || 0,
          play: v.play ?? 0,
          url: v.url || '',
          summary: v.summary || '',
          desc: v.desc || '',
          image_desc: v.image_desc || '',
        });
      }
      continue;
    }

    const dm = DYN_RE.exec(key);
    if (dm && Array.isArray(data)) {
      for (const d of data) {
        if (!d?.dyn_id || seenD.has(d.dyn_id)) continue;
        seenD.add(d.dyn_id);
        dynamics.push({
          kind: 'dynamic',
          uid: String(dm[1]),
          dyn_id: d.dyn_id,
          type: String(d.type || '').toLowerCase(),
          text: d.text || '',
          pub_ts: d.pub_ts || 0,
          url: d.url || '',
          image_desc: d.image_desc || '',
        });
      }
      continue;
    }

    const sm = SUM_RE.exec(key);
    if (sm && Array.isArray(data)) {
      for (const s of data) {
        if (!s?.id || seenR.has(s.id)) continue;
        seenR.add(s.id);
        reports.push({
          kind: 'report',
          id: s.id,
          date: s.date || '',
          period: s.period || 'morning',
          content: s.content || '',
          model: s.model || '',
          created_ts: s.created_ts || tsFromDate(s.date),
        });
      }
    }
  }

  videos.sort((a, b) => b.pub_ts - a.pub_ts);
  dynamics.sort((a, b) => b.pub_ts - a.pub_ts);
  reports.sort((a, b) => (a.date < b.date ? 1 : -1));

  state.videos = videos;
  state.dynamics = dynamics;
  state.reports = reports;

  for (const item of [...videos, ...dynamics]) {
    const cur = state.uppers.get(item.uid) || { videos: 0, dynamics: 0 };
    if (item.kind === 'video') cur.videos += 1;
    else cur.dynamics += 1;
    state.uppers.set(item.uid, cur);
  }
  state.builtAt = Date.now();
}

/** 建索引（并发安全：同时只跑一次）。dir 仅测试时覆盖。 */
export async function ensureIndex({ maxAgeMs = 60000, dir = CACHE_DIR } = {}) {
  if (state.builtAt && Date.now() - state.builtAt < maxAgeMs) return state;
  if (state.building) return state.building;
  state.uppers = new Map();
  state.building = scanCache(dir)
    .catch(() => {})
    .then(() => {
      state.building = null;
      return state;
    });
  return state.building;
}

export function indexStats() {
  return {
    built_at: state.builtAt,
    videos: state.videos.length,
    dynamics: state.dynamics.length,
    reports: state.reports.length,
    uppers: state.uppers.size,
  };
}

function inRange(ts, from, to) {
  if (from && ts && ts < tsFromDate(from)) return false;
  if (to && ts && ts > tsFromDate(to) + 86399) return false;
  return true;
}

function matches(text, needles) {
  const hay = norm(text);
  return needles.every((n) => hay.includes(n));
}

/**
 * 搜索。q 支持空格分词（全部命中），type: video|dynamic|report|all。
 */
export async function search({ q = '', type = 'all', from = '', to = '', uid = '', limit = 40 } = {}) {
  await ensureIndex();
  const needles = norm(q).split(/\s+/).filter(Boolean);
  const hits = { videos: [], dynamics: [], reports: [] };

  if (type !== 'dynamic' && type !== 'report') {
    hits.videos = state.videos.filter(
      (v) =>
        (!uid || v.uid === String(uid)) &&
        inRange(v.pub_ts, from, to) &&
        (needles.length === 0 || matches(`${v.title} ${v.summary} ${v.desc} ${v.image_desc}`, needles))
    );
  }
  if (type !== 'video' && type !== 'report') {
    hits.dynamics = state.dynamics.filter(
      (d) =>
        (!uid || d.uid === String(uid)) &&
        inRange(d.pub_ts, from, to) &&
        (needles.length === 0 || matches(`${d.text} ${d.image_desc}`, needles))
    );
  }
  if (type === 'report' || (type === 'all' && needles.length > 0)) {
    hits.reports = state.reports.filter(
      (r) =>
        inRange(tsFromDate(r.date), from, to) &&
        (needles.length === 0 || matches(r.content, needles))
    );
  }

  const slice = (arr) => arr.slice(0, limit);
  return {
    q,
    type,
    from,
    to,
    total: hits.videos.length + hits.dynamics.length + hits.reports.length,
    groups: {
      videos: slice(hits.videos),
      dynamics: slice(hits.dynamics),
      reports: slice(hits.reports),
    },
  };
}

export function listReports({ from = '', to = '', limit = 60 } = {}) {
  return state.reports
    .filter((r) => inRange(tsFromDate(r.date), from, to))
    .slice(0, limit)
    .map((r) => {
      const titleMatch = r.content.match(/^#\s+(.+)$/m);
      return {
        id: r.id,
        date: r.date,
        period: r.period,
        model: r.model,
        chars: r.content.length,
        created_ts: r.created_ts,
        title: titleMatch ? titleMatch[1].trim() : '',
      };
    });
}

export function getReport(date) {
  return state.reports.find((r) => r.date === String(date)) || null;
}

export function listAllReports() {
  return state.reports;
}
