// 二期配置：模型通道、预算、鉴权开关。
// key 只从环境变量或 DSH 的凭据文件读取，不写日志、不下发前端、不进仓库。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULTS = {
  baseURL: 'https://sub.bandaoapi.com/v1',
  model: 'deepseek-v4.1-flash',
  timeoutMs: 90000,
  batch: 6, // 每次定时任务最多补 6 条自建总结（约 3 万 token/轮，控制成本）
};

function readKeyFromDshCredentials() {
  try {
    const file = path.join(os.homedir(), '.dsh', '.credentials.yaml');
    const raw = fs.readFileSync(file, 'utf8');
    const m = raw.match(/BANDAO_API_KEY:\s*(\S+)/);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

export const llmConfig = {
  baseURL: (process.env.BANDAO_BASE_URL || DEFAULTS.baseURL).replace(/\/+$/, ''),
  model: process.env.MINE_MODEL || DEFAULTS.model,
  timeoutMs: Number(process.env.MINE_TIMEOUT_MS || DEFAULTS.timeoutMs),
  batch: Math.max(1, Number(process.env.MINE_BATCH || DEFAULTS.batch)),
};

export const apiKey = (process.env.BANDAO_API_KEY || '').trim() || readKeyFromDshCredentials();
export const llmReady = Boolean(apiKey);

// 本机可见的写操作令牌（用于脱离浏览器/脚本调用）；浏览器页面不注入它。
export const localToken = process.env.LOCAL_TOKEN || '';

export const paths = {
  mineDir: path.join(process.cwd(), 'data', 'mine'),
  logsDir: path.join(process.cwd(), 'data', 'logs'),
};
