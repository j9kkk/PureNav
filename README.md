# PureNav（澄窗版 v2）

清爽 iOS 毛玻璃风格的轻量化自托管个人导航与书签工作台。服务端仅基于 Node.js 22 内置模块实现，**零第三方依赖**，完整兼容原 `j9kkk/PureNav` 的 Docker 部署、GHCR 多架构自动打包机制与旧版数据结构无缝迁移。

## 核心特性

- **iPadOS 悬浮毛玻璃侧边栏 + 两级分类体系**：左侧圆角悬浮毛玻璃两级手风琴目录树，支持目录实时拼音过滤、按 `⌘\` / `Ctrl+\` 一键收起为纯净起始页，移动端自动切换为滑出抽屉。
- **1 秒快速收录（`N` 快捷键 + 小书签）**：管理员按 `N` 或点顶栏「快速收录」，粘贴网址即自动抓取标题、描述与图标，URL 归一化查重命中已有项时弹出琥珀色预警并支持**一键合并更新**或**定位查看**；内置可拖至浏览器书签栏的 Bookmarklet（跳回 `/?capture=1&url=...&title=...` 自动回填）。
- **千级书签性能优化**：总览保留分组与栅格占位，接近视口才生成卡片；批量管理仍可全选当前总览。大书签库会暂停背景动画、关闭卡片实时模糊，保留侧栏等控件的毛玻璃。三档密度切换仅为视口附近的卡片执行 FLIP 动画，并尽量保持滚动锚点；图标按需加载并缓存。
- **无缝兼容旧版 PureNav 数据迁移**：
  - **SQLite 自动无损迁移**：直接挂载旧版 `./data:/data`（含 `purenav.db` 与 `assets/`）启动容器，Node 22 内置 `node:sqlite` 会自动读取旧版 `groups`、`items`、`settings`、`assets` 与管理员 `scrypt$` 密码哈希生成新版配置，**不改动也不删除原 `purenav.db`**，原管理员密码和已上传的 `/uploads/*` 图标全部无缝延续。
  - **JSON / HTML 兼容导入**：导入弹窗同时支持旧版 `purenav/v1` JSON 导出文件、本站 JSON 备份以及 Chrome / Edge / Safari 导出的两级 HTML 书签。

## 快速开始

### Docker 运行（与原 PureNav 完全一致）

```bash
docker run -d --name purenav \
  -p 8090:8080 \
  -v $(pwd)/data:/data \
  --restart unless-stopped \
  ghcr.io/j9kkk/purenav:latest
```

或使用 Docker Compose：

```bash
docker compose up -d
```

容器内固定监听 `8080`，宿主机端口默认 `8090`（可用 `PURENAV_PORT=9000 docker compose up -d` 调整）。默认初始管理员密码为 `admin123`（若 `/data/purenav.db` 存在且未传 `ADMIN_PASSWORD`，则自动沿用你旧版的管理员密码）。

### Node.js 直接运行（零依赖，无需 npm install）

需要 Node.js 22+：

```bash
PORT=8080 PURE_DATA_DIR=./data node server.js
```

运行测试与语法校验：

```bash
npm run check
npm test
```

## GitHub Actions 自动打包镜像

沿用原仓库的 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml`：

- 推送语义化 tag（如 `git tag v0.12.2 && git push origin v0.12.2`）时触发 `release.yml`：自动构建 `linux/amd64` + `linux/arm64` 多架构镜像并推送至 `ghcr.io/j9kkk/purenav`（含 `latest`、版本号与短 SHA 标签），自动创建带变更日志与镜像拉取命令的 GitHub Release 说明，并在成功后触发 `secrets.DEPLOY_WEBHOOK_URL`（如已配置）。
- 每次 PR 与 `main` 推送会运行 `ci.yml`：执行语法检查、`node:test` 集成与迁移测试，以及真实容器 `/health` 冒烟验证（不再因推送 `main` 触发镜像发布）。

## 键盘快捷键

| 按键 | 功能 |
| --- | --- |
| `/` 或 `⌘K` / `Ctrl+K` | 聚焦 Spotlight 搜索框 |
| `N` | 打开 1 秒快速收录（管理员） |
| `⌘\` / `Ctrl+\` | 收起 / 展开左侧悬浮毛玻璃目录栏 |
| `↑` / `↓` + `Enter` | 切换并打开搜索结果（`Shift+Enter` 跳转外部搜索引擎） |
| `Esc` | 关闭弹窗 / 清空搜索 / 收起移动端抽屉 |
