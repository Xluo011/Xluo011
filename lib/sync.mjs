// 可复用的抓取流程（CLI 与定时器共用）。
import path from 'node:path';
import { DATA_DIR, CACHE_DIR, diskGet, diskPut, keyFor, readJsonFile, writeJsonFile } from './cache.mjs';
import * as src from './source.mjs';

const PAGE = 30;
const WAIT = 1200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runSync({
  videos: VIDEOS = 20,
  readings: READINGS = 10,
  dynamics: DYNAMICS = 60,
  only = '',
  force = false,
  wait = WAIT,
  log = console.log,
} = {}) {
  const stat = { uppers: 0, videos: 0, dynamics: 0, readings: 0, readingSkipped: 0, failed: 0, errors: [] };

  const uppers = await src.listUppers();
  if (!Array.isArray(uppers) || !uppers.length) throw new Error('上游返回空名单');

  const rosterFile = path.join(DATA_DIR, 'uppers.json');
  const existing = await readJsonFile(rosterFile, []);
  const notes = new Map((Array.isArray(existing) ? existing : []).map((x) => [String(x.uid), x.note || '']));
  const roster = uppers.map((u) => ({
    uid: String(u.uid),
    name: u.name || String(u.uid),
    note: notes.get(String(u.uid)) || '',
  }));
  await writeJsonFile(rosterFile, roster);
  log(`[sync] 名单：${roster.length} 位`);

  async function cacheThrough(pathStr, fetcher) {
    const key = keyFor(pathStr);
    if (!force) {
      const hit = await diskGet(key);
      if (hit) return { data: hit.data, cached: true };
    }
    const data = await fetcher();
    await diskPut(key, pathStr, data);
    return { data, cached: false };
  }

  for (const upper of roster) {
    if (only && upper.uid !== only) continue;
    stat.uppers += 1;

    const gotVideos = [];
    for (let offset = 0; offset < VIDEOS; offset += PAGE) {
      const pathStr = `/api/uppers/${upper.uid}/videos?limit=${PAGE}&offset=${offset}`;
      try {
        const { data, cached } = await cacheThrough(pathStr, () => src.listVideos(upper.uid, PAGE, offset));
        const arr = Array.isArray(data) ? data : [];
        gotVideos.push(...arr);
        log(`      视频 offset=${offset} → ${arr.length} 条${cached ? '（缓存）' : ''}`);
        if (arr.length < PAGE) break;
      } catch (err) {
        stat.failed += 1;
        stat.errors.push(`${upper.name} 视频 offset=${offset}: ${err.code || err.message}`);
        break;
      }
      if (gotVideos.length < VIDEOS) await sleep(wait);
    }
    stat.videos += gotVideos.length;

    let dynCount = 0;
    for (let offset = 0; offset < DYNAMICS; offset += PAGE) {
      const pathStr = `/api/uppers/${upper.uid}/dynamics?limit=${PAGE}&offset=${offset}`;
      try {
        const { data } = await cacheThrough(pathStr, () => src.listDynamics(upper.uid, PAGE, offset));
        const arr = Array.isArray(data) ? data : [];
        dynCount += arr.length;
        if (arr.length < PAGE) break;
      } catch (err) {
        stat.failed += 1;
        stat.errors.push(`${upper.name} 动态 offset=${offset}: ${err.code || err.message}`);
        break;
      }
      await sleep(wait);
    }
    stat.dynamics += dynCount;

    for (const v of gotVideos.slice(0, READINGS)) {
      const pathStr = `/api/uppers/${upper.uid}/videos/${encodeURIComponent(v.bvid)}/reading`;
      try {
        const { cached } = await cacheThrough(pathStr, () => src.getReading(upper.uid, v.bvid));
        if (cached) stat.readingSkipped += 1;
        else stat.readings += 1;
      } catch (err) {
        stat.failed += 1;
        stat.errors.push(`${upper.name} ${v.bvid}: ${err.code || err.message}`);
      }
      await sleep(wait);
    }
  }

  return { ...stat, cacheDir: CACHE_DIR, finished_at: Date.now() };
}
