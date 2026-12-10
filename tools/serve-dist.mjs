// 本地预览静态版（模拟 GitHub Pages 子路径），用于验证 hash 路由。
// 用法：node tools/serve-dist.mjs [端口]
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../lib/cache.mjs';

const PORT = Number(process.argv[2] || 8899);
const PREFIX = '/bili-up-monitor/';
const DIST = path.join(PROJECT_ROOT, 'dist');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (!url.pathname.startsWith(PREFIX)) {
    res.writeHead(302, { Location: PREFIX });
    return res.end();
  }
  const rel = url.pathname.slice(PREFIX.length) || 'index.html';
  const file = path.join(DIST, rel);
  try {
    const buf = await fs.readFile(file);
    const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(buf);
  } catch {
    const idx = await fs.readFile(path.join(DIST, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(idx);
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`静态预览：http://127.0.0.1:${PORT}${PREFIX}`));
