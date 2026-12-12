# 冬菜集微信小程序

冬菜集是一个面向高校学生的校园分享小程序。项目在当前 VS Code 工程内新增了原生微信小程序端 `miniprogram/`，后端继续与原有网页端共用，支持多人同时在线访问、实时发帖与互动。

小程序端包含注册、登录、持久化登录、安全退出、游客浏览、发帖、图片压缩、无限滚动、点赞、评论、WebSocket 实时同步和在线人数。网页端与原有 Cookie + CSRF 登录方式保持兼容。

## 技术方案

| 层级 | 方案 | 说明 |
| --- | --- | --- |
| 小程序 | 原生 WXML、WXSS、JavaScript | 无需额外前端框架或构建步骤 |
| 网页端 | 原生 HTML、CSS、ES Modules | 保留原有浏览器访问能力 |
| 后端 | Node.js 24、`node:http` | 普通 HTTP API、SSE 和 WebSocket 共用同一服务 |
| 数据库 | `node:sqlite`、SQLite WAL | 4 个只读连接、1 个写连接、事务写入 |
| 实时通信 | 小程序 WebSocket、网页 SSE | 推送新帖、点赞、评论和在线人数 |
| 密码 | 随机盐 `scrypt` | 安全的内存困难型密码哈希，不保存明文 |
| 登录凭证 | 随机不透明 Token | 小程序使用持久化 Bearer Token，网页使用 HttpOnly Cookie |
| 部署 | Docker Compose、Caddy | 自动 HTTPS、反向代理、持久卷和健康检查 |

Node.js 24 是唯一运行前提。开发模式不需要执行 `npm install`。

## 已实现功能

- 注册：用户名、冬菜号、密码；冬菜号统一转换为大写，用户名只用于展示。
- 登录：只接受冬菜号和密码；“记住我”保存可撤销的不透明 Token，不保存密码。
- 游客浏览：未登录用户可以浏览公开帖子、图片、评论和在线人数。
- 发帖：标题可选，正文最多 8000 字，最多 4 张 JPEG、PNG 或 WebP 图片。
- 图片：小程序端生成压缩原图和缩略图，列表懒加载缩略图，点击后预览大图。
- 信息流：最新帖子置顶，每页 10 条，下拉刷新，滚动到底加载更早内容。
- 点赞：登录后可点赞或取消，前端乐观更新，服务端事务和唯一键避免重复计数。
- 评论：按时间正序展示，分页加载更早评论，`clientId` 保证超时重试时幂等提交。
- 实时互动：新帖、点赞数、评论数和在线人数通过 WebSocket 推送。
- 安全退出：删除服务端会话、清除本地 Token，并断开该会话的实时连接。
- 输入限制：标题、正文、评论、冬菜号、密码和图片均有前后端双重校验。
- 并发保护：数据库索引、WAL、连接池、事务、TTL/LRU 缓存和接口限流。

## 快速启动

### 1. 启动后端

安装 Node.js 24 或更高版本，在项目根目录执行：

PowerShell：

```powershell
Copy-Item .env.example .env
npm start
```

macOS / Linux：

```bash
cp .env.example .env
npm start
```

后端默认地址为 <http://localhost:3000>，健康检查为 <http://localhost:3000/api/health>。首次启动会自动创建 `data/campus.db`、上传目录和演示数据。

### 2. 使用微信开发者工具导入

1. 安装微信开发者工具，使用小程序管理员或开发者微信扫码登录。
2. 选择“导入项目”。
3. 项目目录选择本仓库根目录，不要只选择 `miniprogram/`：

```text
C:\Users\tongyi\Desktop\东财校园小店分享站
```

4. 开发者工具会读取根目录的 `project.config.json`，并使用其中的：

```json
{
  "miniprogramRoot": "miniprogram/"
}
```

5. 将 `project.config.json` 中的 `appid` 替换成你在微信公众平台申请的真实小程序 AppID。当前值仅用于本地开发，正式上传发布前必须替换为你自己的 AppID。
6. 编译后即可看到首页。项目主页面为 `pages/feed/feed`。

### 3. 配置小程序接口地址

只修改 [miniprogram/config.js](miniprogram/config.js)：

```js
const API_BASE_URL = "https://campus.example.com";
const WS_URL = "wss://campus.example.com/api/ws";
```

说明：

- `API_BASE_URL` 只填写协议和域名，不要附加 `/api`。
- `WS_URL` 是完整的 WebSocket 地址，必须指向后端的 `/api/ws`。
- 本地开发者工具调试可以临时改成：

```js
const API_BASE_URL = "http://127.0.0.1:3000";
const WS_URL = "ws://127.0.0.1:3000/api/ws";
```

- 本地调试时，在开发者工具“详情 -> 本地设置”中勾选“不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书”。
- “不校验合法域名”只适用于开发者工具或开发版调试。真机体验版和正式版必须使用已配置的合法 HTTPS/WSS 域名。

## 添加小程序合法域名

仅有一个域名还不够，还需要在微信公众平台把该域名加入小程序的服务端域名白名单。

1. 先完成服务器部署，确保 `https://你的域名/api/health` 可以公网访问，证书链完整且未过期。
2. 登录微信公众平台，进入对应小程序。
3. 打开“开发 -> 开发管理 -> 开发设置 -> 服务器域名”。
4. 在“request 合法域名”中添加：

```text
https://campus.example.com
```

5. 在“socket 合法域名”中添加：

```text
wss://campus.example.com
```

6. 保存后重新编译小程序。正式上传前，将 `project.config.json` 中的 `setting.urlCheck` 改为 `true`。

域名要求：

- 域名必须已完成 ICP 备案。
- 必须使用有效 HTTPS/WSS 证书，不能使用自签名证书。
- 生产环境通常只允许标准 HTTPS/WSS 端口 `443`。
- 不能填写 IP 地址、`localhost`、带路径的地址或未备案域名。
- 请求域名和 WebSocket 域名需要分别配置，WebSocket 不会因为配置了 request 域名而自动放行。

如果使用子域名，例如 `api.example.com`，应把实际使用的子域名加入白名单。

## 隐私接口与审核

本项目使用 `wx.chooseMedia` 选择相册图片或拍照，因此上线前需要：

1. 在微信公众平台的“设置 -> 服务内容声明 -> 用户隐私保护指引”中声明相册、相机和图片用途。
2. 确认隐私保护指引通过平台审核。
3. 使用真机检查首次选择图片时是否会弹出隐私授权，以及拒绝后能否继续使用文字发帖。
4. 在开发者工具中执行“上传”，填写版本号和项目备注。
5. 在公众平台“版本管理”中提交审核，审核通过后发布。

`miniprogram/app.json` 已开启 `__usePrivacyCheck__`，发帖页也包含隐私授权弹窗。若后台没有配置隐私保护指引，真机调用相册或相机可能失败。

## 后端部署

### Docker Compose + Caddy

准备一个已解析到服务器的域名，将 DNS 的 A/AAAA 记录指向服务器，然后执行：

PowerShell：

```powershell
$env:APP_DOMAIN = "campus.example.com"
docker compose up -d --build
```

macOS / Linux：

```bash
APP_DOMAIN=campus.example.com docker compose up -d --build
```

Caddy 会自动申请和续期 HTTPS 证书，并将 HTTP/WebSocket 请求反向代理到 Node.js 服务。应用只通过 Docker 内网暴露 `3000`，公网入口为 `80/443`。SQLite 数据、上传图片和 Caddy 证书保存在命名卷中。

常用命令：

```bash
docker compose ps
docker compose logs -f app
docker compose logs -f caddy
docker compose down
```

不要执行 `docker compose down -v`，除非明确要删除数据库和上传文件。

### 直接运行

生产环境应放在 Caddy、Nginx 或其他支持 WebSocket 的 HTTPS 反向代理后，并设置：

```env
NODE_ENV=production
COOKIE_SECURE=true
TRUST_PROXY=true
APP_ORIGINS=https://campus.example.com
```

仅在本地 HTTP 调试时将 `COOKIE_SECURE` 设为 `false`。修改环境变量后需要重启服务。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` 启用 HSTS 等生产行为 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `3000` | 监听端口 |
| `DATA_DIR` | `./data` | 数据根目录 |
| `DATABASE_PATH` | `./data/campus.db` | SQLite 文件路径 |
| `UPLOAD_DIR` | `./data/uploads` | 图片持久化目录 |
| `APP_ORIGINS` | 空 | 额外允许的网页来源，逗号分隔 |
| `TRUST_PROXY` | `false` | 仅在可信反向代理后开启 |
| `COOKIE_SECURE` | 生产环境为 `true` | HTTPS 生产环境必须开启 |
| `SESSION_TTL_HOURS` | `12` | 普通会话有效期 |
| `REMEMBER_TTL_DAYS` | `30` | “记住我”有效期 |
| `SEED_DEMO` | `true` | 空数据库时写入演示内容 |
| `MAX_JSON_BYTES` | `33554432` | JSON 请求上限，需容纳 Base64 图片 |
| `MAX_IMAGE_BYTES` | `3145728` | 服务端单张原图上限 |
| `MAX_THUMBNAIL_BYTES` | `786432` | 服务端单张缩略图上限 |
| `MAX_IMAGES_PER_POST` | `4` | 单帖图片上限 |

## 接口设计

### 小程序鉴权

登录或注册请求带请求头：

```http
X-Client-Type: miniprogram
Content-Type: application/json
```

成功后响应包含：

```json
{
  "user": {},
  "accessToken": "opaque-token",
  "tokenType": "Bearer",
  "expiresAt": "2027-01-11T00:00:00.000Z"
}
```

之后请求带：

```http
Authorization: Bearer opaque-token
X-Client-Type: miniprogram
```

Bearer Token 由服务端生成并以 SHA-256 摘要形式保存。小程序本地只保存不透明 Token 和过期时间，不保存密码。Bearer 写请求不使用浏览器 CSRF Token；网页 Cookie 写请求仍必须带 `X-CSRF-Token`。

### 主要接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查和当前在线人数 |
| `GET` | `/api/auth/me` | 恢复当前登录状态 |
| `POST` | `/api/auth/register` | 注册并登录 |
| `POST` | `/api/auth/login` | 冬菜号与密码登录 |
| `POST` | `/api/auth/logout` | 删除当前会话 |
| `GET` | `/api/posts?limit=10&cursor=...` | 公开信息流分页 |
| `POST` | `/api/posts` | 发布文字或多图帖子 |
| `GET` | `/api/posts/:id` | 单帖详情 |
| `POST` | `/api/posts/:id/like` | 点赞或取消点赞 |
| `GET` | `/api/posts/:id/comments?limit=100&beforeId=...` | 评论分页 |
| `POST` | `/api/posts/:id/comments` | 发表评论 |
| `GET` | `/api/events` | 网页端 SSE 事件流 |
| `GET` | `/api/ws` | 小程序 WebSocket 事件流 |

### WebSocket 消息

小程序连接地址为 `wss://你的域名/api/ws`。消息格式：

```json
{
  "event": "post-created",
  "data": {}
}
```

事件类型包括：

- `connected`：连接成功，返回当前在线人数。
- `presence`：在线人数变化。
- `post-created`：新帖子。
- `post-liked`：点赞数变化。
- `comment-created`：新评论和评论数变化。

服务端每 20 秒发送 WebSocket Ping；小程序会自动回复 Pong。客户端断线后使用指数退避重连。

## 数据库设计

| 表 | 关键字段 | 用途 |
| --- | --- | --- |
| `users` | `student_id UNIQUE`, `password_hash`, `avatar_seed` | 用户与冬菜号身份 |
| `sessions` | `token_hash`, `csrf_token`, `expires_at` | 服务端会话、过期控制和撤销 |
| `posts` | `user_id`, `client_id`, `title`, `body`, `like_count`, `comment_count` | 帖子、计数和幂等键 |
| `post_images` | `post_id`, `image_path`, `thumbnail_path`, `width`, `height` | 原图与缩略图元数据 |
| `likes` | `PRIMARY KEY (post_id, user_id)` | 单用户单帖唯一点赞 |
| `comments` | `post_id`, `user_id`, `client_id`, `body` | 评论和幂等提交 |

主要索引包括信息流排序 `(is_public, created_at DESC, id DESC)`、评论分页 `(post_id, id)`、会话过期和用户级 `clientId` 唯一索引。SQLite 使用 WAL 模式；普通读取轮询只读连接，写操作经单写连接串行化，点赞和评论计数在事务内更新。

## 安全实现

- 密码采用随机盐 `scrypt` 派生，数据库不保存明文或可逆密文。
- 登录 Token 使用高熵随机值，数据库只保存摘要，并设置服务端过期时间。
- 网页 Cookie 设置 `HttpOnly`、`SameSite=Strict`，生产环境设置 `Secure`。
- 网页写请求校验 `Origin`、`Sec-Fetch-Site` 和 `X-CSRF-Token`。
- SQL 全部使用参数绑定；动态字段不拼接用户输入。
- 动态文本通过 `text` 或 `textContent` 渲染，避免把帖子、评论和用户名当作 HTML。
- 上传同时校验 Data URL MIME、文件签名、图片尺寸、文件大小和单帖数量。
- 登录、注册、发帖、点赞和评论分别限流。
- CSP、`nosniff`、防嵌入、权限策略和生产 HSTS 默认开启。
- 小程序图片控制在单张 1.25MB 以内，缩略图控制在 256KB 以内，避免一次请求超过微信客户端限制。
- 微信本地存储不是硬件安全隔离区。设备被完全控制时仍可能读取 Token，因此应设置较短有效期并支持服务端撤销。

## 性能与稳定性

- 信息流单页最多返回 10 条，评论单页最多返回 100 条。
- 图片在客户端压缩后上传，列表只加载缩略图，并启用 `lazy-load`。
- 信息流使用 TTL/LRU 缓存，减少重复查询。
- 点赞、评论和发帖使用事务与幂等键，处理并发和重试。
- WebSocket 支持心跳、断线重连和页面隐藏时暂停连接。
- 后端连接 SQLite 时启用 `busy_timeout`，并使用 `BEGIN IMMEDIATE` 处理写并发。

当前架构适合单台校园服务器部署。若以后需要多台应用实例水平扩容，应将 SQLite 迁移到 PostgreSQL，将在线状态、限流桶和广播迁移到 Redis，并将图片迁移到 S3 或 MinIO。

## 测试账号

所有演示账号密码均为 `Campus@2026`：

| 冬菜号 | 用户名 |
| --- | --- |
| `20260001` | 林小满 |
| `20260002` | 夜航船 |
| `20260003` | 半糖去冰 |
| `20260004` | 海盐汽水 |

## 自动化检查

```bash
npm test
```

测试使用临时数据库和端口，不会修改开发数据。测试覆盖注册、登录、Bearer Token、发帖、图片、点赞、评论、SSE 和 WebSocket。

小程序静态语法检查：

PowerShell：

```powershell
$node = "C:\Program Files\Lenovo\AIAgent\mcp\node-v24.18.0-win-x64\node.exe"
Get-ChildItem miniprogram -Recurse -Filter *.js | ForEach-Object { & $node --check $_.FullName }
```

如果使用普通 Node.js 安装，可将 `$node` 替换为 `node`。

## 项目结构

```text
.
├─ miniprogram/
│  ├─ app.js                    # 全局登录态、WebSocket 和在线人数
│  ├─ app.json                  # 页面、组件和隐私检查配置
│  ├─ app.wxss                  # 全局样式
│  ├─ config.js                 # API 与 WebSocket 地址
│  ├─ components/
│  │  ├─ avatar/                # 用户头像
│  │  └─ post-card/             # 帖子卡片、图片、点赞和评论预览
│  ├─ pages/
│  │  ├─ feed/                  # 信息流、分页和实时更新
│  │  ├─ auth/                  # 登录、注册和记住我
│  │  ├─ compose/               # 发帖、图片压缩和隐私授权
│  │  └─ post/                  # 帖子详情和评论
│  ├─ services/
│  │  ├─ api.js                 # Promise 请求和 Bearer Token
│  │  └─ realtime.js            # WebSocket 连接和重连
│  └─ utils/                    # 时间、图片、请求 ID 和隐私工具
├─ public/                      # 保留的网页端
├─ server/
│  ├─ app.js                    # HTTP 路由和业务 API
│  ├─ auth.js                   # Cookie / Bearer、CSRF 和会话
│  ├─ realtime.js               # SSE、WebSocket 和在线人数
│  ├─ database.js               # SQLite、连接池和事务
│  ├─ media.js                  # 图片校验、存储和清理
│  ├─ validation.js             # 输入标准化与校验
│  └─ seed.js                   # 演示账号和内容
├─ test/api.test.js             # 端到端 API、SSE 和 WebSocket 测试
├─ project.config.json          # 微信开发者工具项目配置
├─ Caddyfile
├─ docker-compose.yml
├─ Dockerfile
├─ .env.example
└─ package.json
```

