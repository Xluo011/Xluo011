// 数据源适配器：当前实现 = 镜像参考站公开只读接口。
// 以后要换自建 B 站爬虫，只需要替换本文件导出的同名函数。
import http from 'node:http';
import https from 'node:https';

export const BASE = (process.env.MIRROR_BASE || 'https://82.157.178.52:10000').replace(/\/+$/, '');
const TIMEOUT = Number(process.env.MIRROR_TIMEOUT || 8000);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

// 参考站是自签证书；schannel（curl/.NET）会直接握手失败，必须走 Node 的 OpenSSL 栈。
const tlsAgent = new https.Agent({ rejectUnauthorized: false, keepAlive: true, maxSockets: 6 });
const plainAgent = new http.Agent({ keepAlive: true, maxSockets: 6 });

export class UpstreamError extends Error {
  constructor(message, code = 'UPSTREAM') {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
  }
}

function requestOnce(urlStr) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return reject(new UpstreamError('bad url', 'BAD_URL'));
    }
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request(
      {
        method: 'GET',
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        agent: isHttps ? tlsAgent : plainAgent,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        timeout: TIMEOUT,
        rejectUnauthorized: false,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 12 * 1024 * 1024) req.destroy(new UpstreamError('response too large', 'TOO_LARGE'));
        });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new UpstreamError(`upstream ${res.statusCode}`, `HTTP_${res.statusCode}`));
          }
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new UpstreamError('upstream returned invalid json', 'BAD_JSON'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new UpstreamError('upstream timeout', 'TIMEOUT')));
    req.on('error', (err) => {
      reject(err instanceof UpstreamError ? err : new UpstreamError(err.message || 'network error', 'NETWORK'));
    });
    req.end();
  });
}

/** 带一次重试的 GET JSON。 */
export async function upstreamJson(pathStr, { retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await requestOnce(BASE + pathStr);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr;
}

export const listUppers = () => upstreamJson('/api/uppers');
export const listVideos = (uid, limit = 30, offset = 0) =>
  upstreamJson(`/api/uppers/${encodeURIComponent(uid)}/videos?limit=${limit}&offset=${offset}`);
export const listDynamics = (uid, limit = 30, offset = 0) =>
  upstreamJson(`/api/uppers/${encodeURIComponent(uid)}/dynamics?limit=${limit}&offset=${offset}`);
export const getReading = (uid, bvid) =>
  upstreamJson(`/api/uppers/${encodeURIComponent(uid)}/videos/${encodeURIComponent(bvid)}/reading`);
export const listSummaries = (limit = 2) => upstreamJson(`/api/summaries?limit=${limit}`);
export const getStatus = () => upstreamJson('/api/status');

/** 从 B 站视频链接里取真实 BV 号（参考站 bvid 字段可能是 av 号）。 */
export function extractBv(url) {
  const m = String(url || '').match(/\/video\/(BV[0-9A-Za-z]+)/);
  return m ? m[1] : '';
}

/** 在当前 UP 主最近若干条视频里按 bvid 找详情，找不到返回 null。 */
export async function findVideoMeta(uid, bvid, { pages = 4, pageSize = 50 } = {}) {
  for (let page = 0; page < pages; page++) {
    const offset = page * pageSize;
    const list = await listVideos(uid, pageSize, offset);
    const arr = Array.isArray(list) ? list : [];
    const hit = arr.find((v) => String(v?.bvid) === String(bvid));
    if (hit) return hit;
    if (arr.length < pageSize) break;
  }
  return null;
}
