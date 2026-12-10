// 磁盘 + 内存双层缓存。server.mjs 与 sync.mjs 共用同一套 key/文件格式。
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROJECT_ROOT = ROOT;
export const DATA_DIR = process.env.BILI_DATA_DIR ? path.resolve(process.env.BILI_DATA_DIR) : path.join(ROOT, 'data');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 300000);

const mem = new Map();

export function keyFor(pathStr) {
  return createHash('sha1').update(String(pathStr)).digest('hex');
}

/** 命中且未过期才返回，否则 null。 */
export function memGet(key, ttl = CACHE_TTL_MS) {
  const entry = mem.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttl) return null;
  return entry;
}

export function memPeek(key) {
  return mem.get(key) || null;
}

export function memSet(key, data, ts = Date.now()) {
  mem.set(key, { ts, data });
}

export async function diskGet(key) {
  try {
    const raw = await fs.readFile(path.join(CACHE_DIR, key + '.json'), 'utf8');
    const obj = JSON.parse(raw);
    if (!obj || typeof obj.ts !== 'number') return null;
    return obj;
  } catch {
    return null;
  }
}

export async function diskPut(key, pathStr, data) {
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const tmp = path.join(CACHE_DIR, `${key}.${process.pid}.tmp`);
  const final = path.join(CACHE_DIR, key + '.json');
  await fs.writeFile(tmp, JSON.stringify({ key: pathStr, ts: Date.now(), data }), 'utf8');
  await fs.rename(tmp, final);
}

export async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export async function writeJsonFile(file, obj) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}
