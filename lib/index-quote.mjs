// 上证指数行情：实时点位 + 日线（用于决策卡的回测）。
// 数据源：东方财富公开接口，本地缓存 30 分钟。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './cache.mjs';

const CACHE_FILE = path.join(DATA_DIR, 'index-sh000001.json');
const TTL_MS = 30 * 60 * 1000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' } });
  if (!res.ok) throw new Error(`指数接口 ${res.status}`);
  return res.json();
}

/** 实时：{ close, prev, pct, at }；close/prev 单位是点。 */
export async function fetchRealtime() {
  const url = 'https://push2.eastmoney.com/api/qt/stock/get?secid=1.000001&fields=f43,f57,f58,f60,f170,f86';
  const json = await getJson(url);
  const d = json?.data;
  if (!d) throw new Error('指数接口返回空');
  return {
    close: Number(d.f43) / 100,
    prev: Number(d.f60) / 100,
    pct: Number(d.f170) / 100,
    at: Number(d.f86 || 0) * 1000 || Date.now(),
  };
}

/** 日线：{'2026-12-09': 3639.12, ...}，按日期升序。 */
export async function fetchDailyBars({ beg = '20200101' } = {}) {
  const url =
    'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=1.000001' +
    '&fields1=f1,f2,f3&fields2=f51,f53&klt=101&fqt=1' +
    `&beg=${beg}&end=20500101`;
  const json = await getJson(url);
  const lines = json?.data?.klines;
  if (!Array.isArray(lines)) throw new Error('日线接口返回空');
  const bars = {};
  for (const line of lines) {
    const [date, close] = String(line).split(',');
    if (date && close) bars[date] = Number(close);
  }
  return bars;
}

/** 带缓存的行情包：{ fetched_at, bars }。 */
export async function loadIndex({ maxAgeMs = TTL_MS, force = false } = {}) {
  if (!force) {
    try {
      const cached = JSON.parse(await fs.readFile(CACHE_FILE, 'utf8'));
      if (cached?.fetched_at && Date.now() - cached.fetched_at < maxAgeMs && cached.bars) return cached;
    } catch {
      /* 没缓存 */
    }
  }
  const bars = await fetchDailyBars();
  const payload = { fetched_at: Date.now(), bars };
  await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
  await fs.writeFile(CACHE_FILE, JSON.stringify(payload), 'utf8');
  return payload;
}

/** 某日收盘（不存在则取该日之前最近一个交易日）。 */
export function closeOn(bars, date) {
  if (bars[date] != null) return { date, close: bars[date] };
  const dates = Object.keys(bars).sort();
  let last = null;
  for (const d of dates) {
    if (d <= date) last = d;
    else break;
  }
  return last ? { date: last, close: bars[last] } : null;
}

/** 某日之后的下一个交易日。 */
export function nextTradingDay(bars, date) {
  const dates = Object.keys(bars).sort();
  for (const d of dates) if (d > date) return { date: d, close: bars[d] };
  return null;
}
