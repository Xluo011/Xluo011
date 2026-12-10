// 把已抓取的数据打包成一个单文件前端：dist/bili-up-monitor.html
// 双击即可打开（file://），也可以丢到任意静态托管。无需 Node、无需后端。
// 用法：node build-static.mjs
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CACHE_DIR, DATA_DIR, PROJECT_ROOT, diskGet, keyFor, readJsonFile } from './lib/cache.mjs';
import { ensureIndex, listAllReports } from './lib/search.mjs';
import { backtest, listDecisions, readDecision } from './lib/decision.mjs';

const PUBLIC = path.join(PROJECT_ROOT, 'public');
const DIST = path.join(PROJECT_ROOT, 'dist');

const UID_RE = /^\d{3,20}$/;
const PAGE = 30;
const MAX_VIDEOS = 60;
const MAX_DYNAMICS = 60;

function pageKeys(uid, kind, max, pageSize) {
  const keys = [];
  for (let offset = 0; offset < max; offset += pageSize) keys.push({ offset, path: `/api/uppers/${uid}/${kind}?limit=${pageSize}&offset=${offset}` });
  return keys;
}

function extractBv(url) {
  const m = String(url || '').match(/\/video\/(BV[0-9A-Za-z]+)/);
  return m ? m[1] : '';
}

async function collectVideos(uid) {
  const out = [];
  for (const { path: p } of pageKeys(uid, 'videos', MAX_VIDEOS, PAGE)) {
    const hit = await diskGet(keyFor(p));
    const arr = Array.isArray(hit?.data) ? hit.data : [];
    out.push(...arr);
    if (arr.length < PAGE) break;
  }
  const seen = new Set();
  return out
    .filter((v) => {
      const key = String(v?.bvid);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_VIDEOS)
    .map((v) => ({
      bvid: v.bvid || '',
      uid,
      title: v.title || '(无标题)',
      cover: v.cover || '',
      pub_ts: v.pub_ts || 0,
      play: v.play ?? 0,
      url: v.url || '',
      bv: extractBv(v.url),
      desc: v.desc || '',
      summary: v.summary || '',
      image_desc: v.image_desc || '',
    }));
}

async function collectDynamics(uid) {
  const out = [];
  const typeLabels = { video: '投稿', av: '投稿', text: '动态', word: '动态', draw: '图文', opus: '图文', forward: '转发' };
  for (const { path: p } of pageKeys(uid, 'dynamics', MAX_DYNAMICS, PAGE)) {
    const hit = await diskGet(keyFor(p));
    const arr = Array.isArray(hit?.data) ? hit.data : [];
    out.push(...arr);
    if (arr.length < PAGE) break;
  }
  return out.slice(0, MAX_DYNAMICS).map((d) => {
    const type = String(d?.type || '').toLowerCase();
    return {
      dyn_id: d?.dyn_id || '',
      uid,
      type,
      type_label: typeLabels[type] || '动态',
      text: d?.text || '',
      pub_ts: d?.pub_ts || 0,
      url: d?.url || '',
      pics: Array.isArray(d?.pics) ? d.pics.slice(0, 9) : [],
      image_desc: d?.image_desc || '',
      is_charge_exclusive: d?.is_charge_exclusive === true,
    };
  });
}

async function main() {
  const roster = await readJsonFile(path.join(DATA_DIR, 'uppers.json'), []);
  const mirrorHit = await diskGet(keyFor('/api/uppers'));
  const mirror = Array.isArray(mirrorHit?.data) ? mirrorHit.data : [];
  const byUid = new Map(mirror.map((u) => [String(u.uid), u]));

  const uppers = (Array.isArray(roster) ? roster : [])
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

  if (!uppers.length) throw new Error('data/uppers.json 为空，先跑一次 sync.mjs');

  const videos = {};
  const dynamics = {};
  const details = {};
  let detailCount = 0;

  for (const u of uppers) {
    videos[u.uid] = await collectVideos(u.uid);
    dynamics[u.uid] = await collectDynamics(u.uid);

    for (const v of videos[u.uid]) {
      const hit = await diskGet(keyFor(`/api/uppers/${u.uid}/videos/${encodeURIComponent(v.bvid)}/reading`));
      if (!hit?.data) continue;
      details[`${u.uid}/${v.bvid}`] = {
        meta: {
          bvid: v.bvid,
          uid: u.uid,
          title: v.title,
          url: v.url,
          bv: v.bv,
          cover: v.cover,
          pub_ts: v.pub_ts,
          play: v.play,
          desc: v.desc,
          summary: v.summary,
          image_desc: v.image_desc,
        },
        reading: hit.data,
      };
      detailCount += 1;
    }
    console.log(
      `[static] ${u.name}: 视频 ${videos[u.uid].length} · 动态 ${dynamics[u.uid].length} · 含精读视频 ${
        Object.keys(details).filter((k) => k.startsWith(u.uid + '/')).length
      }`
    );
  }

  await ensureIndex({ maxAgeMs: 1 });
  let reports = [];
  try {
    reports = listAllReports();
  } catch {
    reports = [];
  }

  const mineVideos = {};
  const mineReports = {};
  try {
    for (const f of await fs.readdir(path.join(DATA_DIR, 'mine', 'videos'))) {
      if (!f.endsWith('.json')) continue;
      const obj = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'mine', 'videos', f), 'utf8'));
      if (obj?.uid && obj?.bvid) mineVideos[`${obj.uid}/${obj.bvid}`] = obj;
    }
  } catch {
    /* 没有自建总结 */
  }
  try {
    for (const f of await fs.readdir(path.join(DATA_DIR, 'mine', 'reports'))) {
      if (!f.endsWith('.json')) continue;
      const obj = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'mine', 'reports', f), 'utf8'));
      if (obj?.date) mineReports[obj.date] = obj;
    }
  } catch {
    /* 没有自建晨报 */
  }

  const decisions = {};
  for (const item of await listDecisions(200)) {
    const doc = await readDecision(item.date);
    if (doc) decisions[item.date] = doc;
  }
  let decisionBacktest = { rows: [], stats: null };
  try {
    decisionBacktest = await backtest();
  } catch {
    /* 没网也能打包 */
  }

  const dataset = {
    built_at: Date.now(),
    source: 'mirror',
    uppers,
    videos,
    dynamics,
    details,
    reports,
    mineVideos,
    mineReports,
    decisions,
    decisionBacktest,
  };

  const css = await fs.readFile(path.join(PUBLIC, 'styles.css'), 'utf8');
  const jsRaw = await fs.readFile(path.join(PUBLIC, 'app.js'), 'utf8');
  const js = jsRaw.replace(/<\/script/gi, '<\\/script');

  // 防止 JSON 里出现 </script> 提前闭合标签
  const json = JSON.stringify(dataset).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>股票 UP 主监控 · 静态快照</title>
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%23fb7299'/%3E%3Cpath d='M9.5 7.5v9l8-4.5z' fill='white'/%3E%3C/svg%3E" />
    <style>
${css}
    </style>
  </head>
  <body>
    <div id="app">
      <noscript>需要启用 JavaScript 才能浏览。</noscript>
    </div>
    <script>window.__BILI_HASH_ROUTER__ = true; window.__BILI_DATA__ = ${json};</script>
    <script>
${js}
    </script>
  </body>
</html>
`;

  await fs.mkdir(DIST, { recursive: true });
  const outFile = path.join(DIST, 'bili-up-monitor.html');
  await fs.writeFile(outFile, html, 'utf8');
  await fs.writeFile(path.join(DIST, 'index.html'), html, 'utf8');

  const sizeMb = (Buffer.byteLength(html) / 1024 / 1024).toFixed(2);
  const builtAt = new Date(dataset.built_at).toLocaleString('zh-CN');
  console.log(`\n[static] 已生成 ${outFile}（${sizeMb} MB，快照时间 ${builtAt}）`);
  console.log(`[static] 名单 ${uppers.length} 位 · 视频 ${Object.values(videos).flat().length} 条 · 动态 ${Object.values(dynamics).flat().length} 条 · 精读 ${detailCount} 条`);
  console.log(`[static] 晨报 ${reports.length} 期 · 自建视频总结 ${Object.keys(mineVideos).length} 条 · 自建晨报 ${Object.keys(mineReports).length} 期`);
  console.log(`[static] 决策卡 ${Object.keys(decisions).length} 期 · 回测 ${decisionBacktest.rows?.length || 0} 条`);
  console.log('[static] 双击该文件即可离线浏览；也可把 dist/index.html 放到任意静态托管。');
}

main().catch((err) => {
  console.error('[static] 失败：' + (err?.message || err));
  process.exit(1);
});
