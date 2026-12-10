# 股票 UP 主监控（本地版 · 二期）

复刻 [财经哨站](https://82.157.178.52:10000/) 的「名单 + 视频 + 总结精读」，并加上：**搜索/日期筛选、每日晨报页、自己的模型总结（与参考站并存对比）、思维导图、每天两次自动同步、公网隧道**。

## 两种形态

| 形态 | 命令 | 特点 |
|---|---|---|
| 本地服务版 | `node server.mjs` | 实时镜像 + 缓存 + 定时同步 + 生成总结 + 公网隧道 |
| 单文件前端版 | `node build-static.mjs` | 数据内嵌进 `dist/bili-up-monitor.html`，双击即看，无需 Node |

为什么不能纯前端直连参考站：它的接口只回 `Vary: Origin`、没有 `Access-Control-Allow-Origin`，浏览器跨域会被拦，所以要么本地小代理，要么把数据打包进页面。

## 启动

`node` 不在 PATH，用 DSH 自带运行时：

```powershell
$node = "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
cd C:\Users\Administrator\Documents\deepseek-harness\default-workspace\bili-up-monitor
& $node server.mjs          # http://127.0.0.1:8787
& $node tunnel.mjs          # 另开一个窗口：公网地址
```

## 页面

| 路由 | 内容 |
|---|---|
| `/` | 监控名单 9 位 + 各人最新投稿 |
| `/upper/:uid` | 视频 / 动态两个页签，视频卡带封面、播放量、参考站摘要 |
| `/video/:uid/:bvid` | **参考站总结 / 我的总结 / 并排对比 / 思维导图** 四态；播放器点击才加载 |
| `/search?q=&type=&from=&to=` | 跨 UP 主搜标题、总结、动态正文，可按日期过滤；空关键词 = 按日期浏览 |
| `/decision` | **决策参考**：当日档位（空仓/轻仓/半仓/重仓）、情绪分、市场叙事、三种结局、加/减仓触发、失效条件、动态信号、素材溯源、历史命中率 |
| `/decision/:date` | 历史某天的决策卡 |
| `/report` | 晨报列表（参考站每天一期，原样保留） |
| `/report/:date` | 单期晨报，同样是「参考站 / 我的 / 并排 / 脑图」四态 |

## 决策参考（核心功能）

把「当天各 UP 主的总结 + 动态 + 参考站晨报」翻译成一张可执行的卡片，回答三个问题：**该不该下场、多重、什么条件下改变主意**。

- **数字由代码算**（可复算、防模型编造）：
  - 情绪分 = 50 + 35×(看多−看空)/总人数 + 10×操作倾向均值（买入/加仓 +1，减仓/卖出 −1，持有/观望 0），夹在 0–100；
  - 分歧度 = 1 − |看多−看空|/总人数；
  - 档位：<30 空仓观望、30–45 轻仓试错、45–60 半仓跟随、>60 重仓参与；分歧度 >0.7 降一档；素材 <3 位作者标「样本不足」。
- **叙事与条件由模型写**：市场故事、三种结局（乐观/中性/悲观，各带触发条件与做法）、加仓/减仓触发、盯什么、什么情况判断失效；模型的输出必须通过 JSON 校验，失败自动重试一次，仍失败则降级并在页面标注。
- **可追溯**：每条结论都列出作者与视频链接；动态信号单独标注「碎片化，仅作参考」。
- **回测**：每天存档一张卡，用上证指数日线算「档位 vs 次日涨跌」。判定口径写死：空仓/轻仓看「次日涨幅 ≤ +0.3%」、半仓看「次日 |涨跌| ≤ 0.8%」、重仓看「次日涨幅 ≥ +0.3%」；当天 15:00 前不用盘中价。
- **自动生成**：每次定时同步后会为「最近有素材的一天」生成/补一张卡；也可在页面上点「重新生成」。
- **声明**：这是对公开观点的归纳，不构成投资建议；档位只是作者表态的映射。

接口：`GET /api/decision?date=`、`GET /api/decision/list`、`GET /api/decision/backtest`、`POST /api/decision`（仅本机）。

## 自己的模型总结

- 通道：`bandao`（OpenAI 兼容），默认 `https://sub.bandaoapi.com/v1` + `deepseek-v4.1-flash`。
- key 来源：环境变量 `BANDAO_API_KEY`，没有则读 `~/.dsh/.credentials.yaml` 里的同名项。**不会写日志、不下发前端、不进仓库。**
- 视频总结：读缓存里的字幕原文（截断 12k 字）+ 参考站要点，输出 `summary / key_points / stance / mindmap / warnings` 严格 JSON；失败自动重试一次，仍失败则降级为纯文本并标注。
- 日报总结：取当天（北京时间）各 UP 主视频摘要聚合，输出主线/共识/分歧/表态/脑图。
- 成本控制：只处理有字幕且还没总结过的视频，每次最多 `MINE_BATCH=6` 条（约 3 万 token/轮）；按字幕 sha1 幂等。
- 参考站内容**只读**，两份内容并列展示、互不覆盖；可以直接点「A 更好 / B 更好 / 平局」记录判断（`data/mine/votes.json`）。

## 思维导图

模型输出树（≤5 层、每层 ≤8 分支，超了前端也会截断），页面用原生 SVG 画横向树：点节点折叠/展开，支持导出 Markdown、OPML（XMind/幕布可导入）和复制 Mermaid。

## 定时同步（每天两次）

- 默认 `08:30` 与 `15:30`（北京时间，与机器时区无关），改 `SYNC_TIMES=08:30,15:30` 或 `lib/schedule.mjs`。
- 每次：抓名单/视频/动态/精读 → 补最多 6 条自建总结 → 重建静态版 → 写 `data/logs/sync-log.json`。
- 状态：`GET /api/schedule` 看下次触发时间与最近记录；`DISABLE_SCHEDULE=1` 可关掉。
- 服务不常驻就不会触发；机器睡眠/重启后不补跑。

## 公网访问

```powershell
& $node tunnel.mjs          # 启动，打印 https://xxx.trycloudflare.com
& $node tunnel.mjs --stop   # 停止
```

- 用的是 Cloudflare Quick Tunnel（免账号），**地址每次重启都变**，页脚会显示当前地址。
- 只读暴露：`POST /api/mine/*`、`/api/votes` 在公网返回 **403**（检测到 `cf-connecting-ip` 即判定为隧道流量），只有本机浏览器能触发生成。
- 要固定域名就换命名隧道（需要 Cloudflare 账号 + 域名），本期不做。

## 抓取与缓存

```powershell
& $node sync.mjs                            # 每人 20 条视频、前 10 条精读、60 条动态
& $node sync.mjs --videos 40 --readings 20 --dynamics 120
& $node sync.mjs --only 525121722 --force   # 只刷一个人并强制重抓
& $node build-static.mjs                    # 打包单文件前端
```

缓存 `data/cache/*.json`，默认 5 分钟过期（`CACHE_TTL_MS` 可改）；上游挂掉时回退旧缓存并在页面顶部提示。名单在 `data/uppers.json`。

## 测试

```powershell
& $node --test test/unit.test.mjs   # 定时器/脑图归一化/JSON 解析/搜索
& $node test/smoke.mjs              # 接口与页面（需先启动 server）
```

smoke 覆盖：名单、视频字段、精读结构、搜索命中与日期过滤、晨报列表/单期、自建总结 404、写接口 403/400/405、用量与定时状态、上游不可用时的 stale 回退。

## 换数据源 / 换模型

- 上游调用集中在 `lib/source.mjs`（换自建 B 站爬虫只改这里）。
- 模型调用集中在 `lib/llm.mjs` + `lib/config.mjs`（换 OpenAI 兼容服务只改 baseURL/model/key）。

## 已知边界

- 参考站自签证书，Node 侧 `rejectUnauthorized:false`；不要换回 curl/.NET（schannel 握手失败）。
- B站图床防盗链：封面必须 `<img referrerpolicy="no-referrer">`，不能用 CSS `background-image`。
- 参考站 `summary` 只是 150 字列表预览，视频页完整概述取自精读首段。
- 日报按北京时间自然日聚合；当天还没新视频时会提示最近有素材的日期。
- 模型可能不按 JSON 输出；此时降级为纯文本并在页面标注，不静默失败。
- `dsh-video-storyboard`（DSH 侧看画面的插件）本期未装：它不能嵌进网页，且需要 ffmpeg/yt-dlp；我们的总结走字幕 + 精读已够用。
