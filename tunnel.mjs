// 用 Cloudflare Quick Tunnel 把本机 8787 暴露到公网（随机域名，重启会变）。
// 用法：node tunnel.mjs          启动并打印公网地址
//       node tunnel.mjs --stop   停止
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './lib/cache.mjs';

const HOME = process.env.USERPROFILE || process.env.HOME || '';
const CLOUDFLARED =
  process.env.CLOUDFLARED ||
  path.join(HOME, '.dsh', 'cloudflared', '2026.11.0', 'win32-x64', 'cloudflared.exe');
const TARGET = process.env.TUNNEL_TARGET || 'http://127.0.0.1:8787';
const URL_FILE = path.join(DATA_DIR, 'public-url.txt');
const PID_FILE = path.join(DATA_DIR, 'tunnel.pid');

async function stop() {
  try {
    const pid = Number((await fs.readFile(PID_FILE, 'utf8')).trim());
    if (Number.isFinite(pid) && pid > 0) {
      process.kill(pid);
      console.log(`[tunnel] 已停止进程 ${pid}`);
    }
  } catch {
    console.log('[tunnel] 没有找到正在运行的隧道');
  }
  await fs.rm(PID_FILE, { force: true });
  await fs.rm(URL_FILE, { force: true });
}

async function start() {
  try {
    await fs.access(CLOUDFLARED);
  } catch {
    console.error(`[tunnel] 找不到 cloudflared：${CLOUDFLARED}`);
    console.error('  可设环境变量 CLOUDFLARED 指向 cloudflared.exe');
    process.exit(1);
  }

  const child = spawn(CLOUDFLARED, ['tunnel', '--url', TARGET, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(PID_FILE, String(child.pid), 'utf8');

  let announced = false;
  const scan = async (chunk) => {
    const text = String(chunk);
    process.stdout.write(text);
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m && !announced) {
      announced = true;
      const url = m[0];
      await fs.writeFile(URL_FILE, JSON.stringify({ url, at: Date.now(), target: TARGET }, null, 2), 'utf8');
      console.log(`\n[tunnel] 公网地址：${url}\n`);
    }
  };

  child.stdout.on('data', scan);
  child.stderr.on('data', scan);

  child.on('exit', async (code) => {
    console.log(`[tunnel] 进程退出（code=${code}）`);
    await fs.rm(PID_FILE, { force: true });
    await fs.rm(URL_FILE, { force: true });
    process.exit(0);
  });

  const bye = async () => {
    child.kill();
    await fs.rm(PID_FILE, { force: true });
    await fs.rm(URL_FILE, { force: true });
    process.exit(0);
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

if (process.argv.includes('--stop')) await stop();
else await start();
