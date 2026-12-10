# 发布到 GitHub Pages（关机也能访问）

这条路线把站点变成**纯静态站点**放在 GitHub Pages 上，每天由 GitHub Actions（云端）自动跑两次：

```
云端 Actions（08:30 / 15:30 北京）
  → node sync.mjs          抓参考站最新视频/动态/精读
  → node tools/fill.mjs    用模型补最多 6 条「我的总结」（有 secret 才跑）
  → node build-static.mjs  打成单文件 HTML
  → 部署到 GitHub Pages
```

你的电脑关机不影响；缺点是不能在网页上现场点「生成总结」（要等下一次云端构建）。

## 一、建仓库并上传

1. 打开 <https://github.com/new>，仓库名建议用 **`你的用户名.github.io`**（这样地址是根路径，最省事）；
   如果不想用根路径，用 `bili-up-monitor` 也行——静态版已经改成 hash 路由（`#/upper/...`），子路径也能用。
2. 选 **Public**（Private 仓库的 Pages 需要付费），不要勾选加 README。
3. 在本目录执行 `node tools/make-repo.mjs`，会生成 `github-deploy/` 文件夹（只含源码，不含缓存与构建产物）。
4. 打开新仓库页面 → **Add file → Upload files** → 把 `github-deploy/` 里的内容全选拖进去 → **Commit changes**。

> 也可以在有 git 的机器上：`cd github-deploy && git init && git add . && git commit -m init && git branch -M main && git remote add origin <仓库地址> && git push -u origin main`

## 二、开启 Pages

仓库 → **Settings → Pages** → **Build and deployment → Source** 选 **GitHub Actions**。

## 三、加模型 key（可选）

仓库 → **Settings → Secrets and variables → Actions → New repository secret**：

- Name: `BANDAO_API_KEY`
- Value: 你的模型 key（不加也能部署，只是不会自动生成「我的总结」）

## 四、触发第一次构建

仓库 → **Actions** → 左侧 `build-and-deploy` → **Run workflow**。

等 3–5 分钟，地址是：

- `https://<用户名>.github.io/`（仓库名是 `<用户名>.github.io` 时）
- `https://<用户名>.github.io/bili-up-monitor/`（其它仓库名）

## 五、之后怎么维护

- 每天两次自动更新，不用管。
- 想立刻更新：Actions → Run workflow。
- 改 UP 主名单：改 `data/uppers.json` 提交即可。
- 加新视频的总结：每次构建最多补 6 条，会自动往前推进。

## 常见问题

**Q：Actions 里 sync 步骤失败，但站点还在更新？**
A：`sync` 设为 `continue-on-error`，抓取失败时会用上一轮缓存继续构建（站点显示旧数据），属于预期。

**Q：国内访问 GitHub Pages 慢？**
A：可以换 Cloudflare Pages（同样免费，构建命令一样），或给仓库绑自定义域名。

**Q：想在网页上现场生成总结？**
A：那需要常驻的 Node 服务（方案 B，VPS），静态托管做不到。
