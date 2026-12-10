// 定时器：固定 UTC+8，与机器时区无关（避免夏令时/容器时区漂移）。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './cache.mjs';

export const DEFAULT_TIMES = ['08:30', '15:30'];
const TZ_SHIFT_MS = 8 * 3600 * 1000;

/** nowMs 之后最近一次触发时间（epoch ms）。times 形如 ['08:30','15:30']。 */
export function nextRunAt(nowMs, times = DEFAULT_TIMES) {
  const local = new Date(nowMs + TZ_SHIFT_MS);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  const d = local.getUTCDate();
  const candidates = [];
  for (const t of times) {
    const [hh, mm] = String(t).split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) continue;
    const today = Date.UTC(y, m, d, hh, mm) - TZ_SHIFT_MS;
    if (today > nowMs) candidates.push(today);
    candidates.push(Date.UTC(y, m, d + 1, hh, mm) - TZ_SHIFT_MS);
  }
  if (!candidates.length) throw new Error('times 全部非法');
  return Math.min(...candidates);
}

/** 下一次触发的本地时间文案（测试/日志用）。 */
export function formatLocal(ms) {
  const d = new Date(ms + TZ_SHIFT_MS);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const LOG_FILE = path.join(DATA_DIR, 'logs', 'sync-log.json');

export async function appendLog(entry) {
  let list = [];
  try {
    list = JSON.parse(await fs.readFile(LOG_FILE, 'utf8'));
  } catch {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  list.unshift({ at: Date.now(), ...entry });
  await fs.mkdir(path.dirname(LOG_FILE), { recursive: true });
  await fs.writeFile(LOG_FILE, JSON.stringify(list.slice(0, 60), null, 2), 'utf8');
}

export async function readLog(limit = 20) {
  try {
    const list = JSON.parse(await fs.readFile(LOG_FILE, 'utf8'));
    return Array.isArray(list) ? list.slice(0, limit) : [];
  } catch {
    return [];
  }
}

/**
 * 启动定时器。onRun(reason) 由调用方实现。
 * 返回 { stop, nextAt, times }。
 */
export function createScheduler({ times = DEFAULT_TIMES, onRun, logger = console } = {}) {
  let timer = null;
  let stopped = false;
  let nextAt = 0;

  async function tick() {
    if (stopped) return;
    timer = null;
    const reason = `scheduled:${formatLocal(Date.now())}`;
    try {
      await onRun(reason);
    } catch (err) {
      logger.error?.(`[schedule] 任务失败：${err?.message || err}`);
      await appendLog({ ok: false, reason, error: String(err?.message || err) });
    }
    scheduleNext();
  }

  function scheduleNext() {
    if (stopped) return;
    nextAt = nextRunAt(Date.now(), times);
    const delay = Math.max(1000, nextAt - Date.now());
    timer = setTimeout(tick, Math.min(delay, 2 ** 31 - 1));
    if (timer.unref) timer.unref();
    logger.log?.(`[schedule] 下次同步 ${formatLocal(nextAt)}（${times.join(' / ')}）`);
  }

  scheduleNext();

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    get nextAt() {
      return nextAt;
    },
    times,
  };
}
