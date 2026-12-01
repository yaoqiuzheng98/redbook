# 小红书网页版 X-s 签名复现（无浏览器）

记录一次可复现的成功实现：**不启动 Chrome，不使用 Playwright/Puppeteer，用 Node.js + jsdom 加载原始 anti-bot JS，生成网页版 `X-s`。**

---

## 1. 最终结论

成功链路：

```text
Node.js + jsdom
-> 加载真实 ds 脚本
-> 初始化 window.mnsv2
-> 生成 x3
-> Node 计算 x5 / x6 / x7
-> 拼出 XYS_...
-> 带 Cookie + X-S-Common 请求
-> HTTP 200
```

特点：

- 没有任何浏览器进程
- 不移植 233KB VM
- 不手动反混淆 WASM
- 直接用官方 JS 生成 `x3`
- 服务端接受 jsdom 生成的 `mns0101_...`，不要求浏览器的 `mns0301_...`

实测：

```text
HTTP 200
code: 0
success: true
用户：Miss.心想事橙
粉丝：856
```

---

## 2. 目录结构

```text
D:\learning\red-book
├── README.md
├── package.json
├── package-lock.json
├── server.mjs                  # HTTP 服务：/sign /search-user /proxy /health / 页面
├── xhs_signer.mjs              # jsdom + mnsv2 + X-s 签名核心
├── mnsv2_defining_script.js    # 当前版本的 ds 脚本（约 288KB）
├── index.html                  # 按 user_id / 小红书号查询并生成 cURL
├── Dockerfile                  # 容器镜像
├── docker-compose.yml          # 对外部署示例
├── docker-entrypoint.sh        # 容器启动、会话文件复制、降权
├── .dockerignore
├── .env.example                # 会话路径 / 可选鉴权示例
├── .env                        # 本机配置（gitignore）
├── data/
│   └── session.json            # 登录态（已从 ~/.config 迁移，gitignore）
└── node_modules/               # jsdom 依赖
```

会话配置已迁移到项目内：

```text
./data/session.json
```

它已在 `.gitignore` / `.dockerignore` 中排除，不会提交、不会打进镜像。也可以用 `XHS_SESSION` 环境变量覆盖。

---

## 3. X-s 结构

`X-s` 不是单个哈希，而是：

```text
XYS_ + customBase64(JSON.stringify(envelope))
```

JSON 结构：

```json
{
  "x0": "4.4.3",
  "x1": "xhs-pc-web",
  "x2": "Windows",
  "x3": "mns0101_...",
  "x4": "",
  "x5": "32位MD5",
  "x6": {"xhs-pc-web": "..."},
  "x7": {"xhs-pc-web": "..."}
}
```

自定义 Base64 字母表：

```text
ZmserbBoHQtNP+wOcza/LpngG8yJq42KWYj0DSfdikx3VT16IlUAFM97hECvuRX5
```

字段含义：

| 字段 | 含义 |
|---|---|
| `x0` | SDK/算法版本 |
| `x1` | 平台标识 `xhs-pc-web` |
| `x2` | 系统平台，例如 `Windows` |
| `x3` | MNS token，由 `window.mnsv2(...)` 生成 |
| `x4` | body 类型；GET 为空 |
| `x5` | 请求摘要 |
| `x6` | SSK 签名 |
| `x7` | SSK 加密串 |

---

## 4. x5：已完全确认

```text
B = path + "?" + query
x5 = MD5(B + bodyString)
```

GET 请求 body 为空，所以：

```text
x5 = MD5(path + "?" + query)
```

真实请求已逐字节验证。

---

## 5. x6 / x7：已完全确认

从登录态读取 SSK：

```text
localStorage.webSsk["xhs-pc-web"]
```

SSK 为 base64，解码后至少 32 字节。

签名流程：

```text
ssk   = base64decode(webSsk["xhs-pc-web"])
nonce = 4字节随机数 + 当前时间低32位，小端

S  = nonce || SHA1(ssk || nonce) || ssk[32:]
x7 = base64(S)
x6 = base64(SHA1(md5Bytes(x5) || S))
```

真实请求验证：

```text
x7_match: true
x6_match: true
```

---

## 6. x3：浏览器外的关键突破

浏览器里：

```js
x3 = window.mnsv2(input, x5, md5(path + "?" + query))
```

其中：

```text
input = path + "?" + query + bodyString
```

`mnsv2` 本身是 JS VM + WASM：

```text
_0x31ad27       调度器
_0x1233dd       VM 解释器
_0x30754b       233KB VM bytecode
mns.wasm        36KB 底层 WASM
```

但最终没有移植 VM，而是在 Node 里加载真实 ds 脚本：

```text
jsdom 空白页面
-> 注入浏览器 shim
-> eval mnsv2_defining_script.js
-> window.mnsv2 出现
```

jsdom 生成的是：

```text
mns0101_...
```

浏览器生成的是：

```text
mns0301_...
```

服务端两者都接受，因此不需要追求与浏览器完全相同的 token 版本。

---

## 7. X-S-Common 是必需的

只带 `X-s` / `X-t` 不够，服务端会返回：

```json
{"code":300015,"msg":"Browser environment abnormal"}
```

必须同时带：

```text
X-S-Common
```

当前实现从本地会话配置读取并缓存：

```text
./data/session.json -> xsCommon
```

`X-S-Common` 是 customBase64 后的 JSON，字段大致包括：

```text
s0 s1
x0-x12
```

其中包含设备 ID、浏览器指纹、校验值和时间戳，按会话/设备缓存即可。

---

## 8. 会话配置

默认文件：

```text
./data/session.json
```

权限：

```bash
chmod 600 data/session.json
```

> WSL 的 `/mnt/d` 是 Windows 文件系统，可能忽略 Unix 权限，`ls` 会显示 `777`。容器启动时会复制到 Linux 文件系统并强制设为 `0600`。如果介意宿主机权限，可以把项目放到 WSL 的 Linux 文件系统（例如 `~/red-book`）。

格式：

```json
{
  "sskBase64": "base64(32字节 SSK)",
  "cookieHeader": "a1=...; webId=...; web_session=...",
  "xsCommon": "缓存的 X-S-Common",
  "userAgent": "Mozilla/5.0 ..."
}
```

字段来源：

| 字段 | 来源 |
|---|---|
| `sskBase64` | 登录态 `webSsk["xhs-pc-web"]` |
| `cookieHeader` | 当前网页登录 Cookie |
| `xsCommon` | 有效 `X-S-Common` |
| `userAgent` | 与设备/会话一致的 UA |

### 8.1 实测 Cookie 有效时间

2026-11-27 在 Chrome 9222 有头浏览器里扫码登录后，通过 CDP `Storage.getCookies` 观测到的有效期如下。有效时间以登录/设置时刻为起点估算，不是固定承诺。

| Cookie | 有效时间 | 说明 |
|---|---|---|
| `web_session` | 约 1 年（365 天） | 核心登录会话，HttpOnly |
| `loadts` | 约 1 年 | 页面加载时间戳类 Cookie，服务端设置为长有效期 |
| `xsecappid` | 约 1 年 | 应用标识 |
| `gid` | 约 400 天 | 服务端 Max-Age 很大，被 Chrome 截断到 400 天 |
| `websectiga` | 约 3 天 | 短效风控字段 |
| `sec_poison_id` | 约 7 分钟 | 短效风控字段，最先过期 |
| `last_web_session` | 浏览器会话 | session cookie，关闭浏览器后失效 |
| `acw_tc` | 约 30 分钟 | WAF Cookie，页面会刷新 |
| `a1` / `webId` | 未测到真实 TTL | 本次调试上下文显示 session，因为是从 `session.json` 注入的 |
| `id_token` | 未测到真实 TTL | 登录 token，随会话/登录态变化 |

说明：

- 以上是 2026-11-27 的观测值，服务端可能随时调整。
- `web_session` 是核心登录态；本次观测约 1 年，但退出登录、修改密码、风控等都可能让它提前失效。
- `websectiga`、`sec_poison_id`、`acw_tc` 等风控字段明显更短，实际请求中可能先于登录态失效或轮换。
- 2026-11-27 已用 Chrome `9334` 的新登录会话覆盖 `data/session.json`，旧会话已过期。
- 如果请求出现 401 / 461 / 471 / 300015 / 300031，优先重新导出 `cookieHeader`、`sskBase64`、`xsCommon`、`userAgent`。

### 8.2 Cookie 硬性要求排查

2026-11-27 用新登录会话实测，固定以下内容不变：

```text
X-s / X-t       每次重新生成
X-S-Common      保持有效值
sskBase64       保持有效值
User-Agent      保持一致
```

只修改 `Cookie` 请求头，测试接口：

```text
GET  /api/sns/web/v1/user/otherinfo
POST /api/sns/web/v1/search/usersearch
```

结果：

| 测试 | otherinfo | search |
|---|---|---|
| 完整 Cookie | `code 0` | `code 1000` |
| 移除 metadata 组 | `code 0` | 未测 |
| 移除 `acw_tc` | `code 0` | 未测 |
| 移除 `websectiga` | `code 0` | 未测 |
| 移除 `sec_poison_id` | `code 0` | 未测 |
| 移除 `id_token` | `code 0` | 未测 |
| 移除 `gid` | `code 0` | 未测 |
| 移除 `xsecappid` | `code 0` | 未测 |
| 移除 `a1` | `code 0` | 未测 |
| 移除 `webId` | `code 0` | 未测 |
| 移除 `web_session` | `code -101` | `code -101` |
| 只保留 `web_session` | `code 0` | `code 1000` |
| `web_session + a1 + webId` | `code 0` | `code 1000` |

metadata 组包括：

```text
abRequestId, ets, loadts, unread, webBuild,
x-rednote-datactry, x-rednote-holderctry
```

结论：

- **Cookie 层面：`web_session` 是唯一硬性 Cookie。**
- `a1`、`webId`、`id_token`、`gid`、`xsecappid`、`acw_tc`、`websectiga`、`sec_poison_id` 以及 metadata 组，单独移除都不影响这两个接口。
- 不能因此认为 `a1` 等完全无关：`X-S-Common` 里仍携带设备/环境信息。
- 短效 Cookie 过期后请求仍可用，与本次排查结果一致：这些接口没有严格校验它们的新鲜度。
- 移除 `web_session` 的报错是：

```json
{"code":-101,"success":false,"msg":"无登录信息，或登录信息为空"}
```

### 8.3 请求头硬性要求

Cookie 固定为完整值或只保留 `web_session`，继续测试请求头：

| 测试 | otherinfo | search |
|---|---|---|
| 完整 Cookie + `X-S-Common` | `code 0` | `code 1000` |
| 完整 Cookie，无 `X-S-Common` | `code 300015` | `code 300011` |
| 只保留 `web_session`，无 `X-S-Common` | `code 300015` | `code 300011` |
| 只保留 `web_session`，无 `X-s` / `X-t` | HTTP 406 | 未测 |
| `GET /api/sns/web/v2/user/me`，无 `X-S-Common` | `code 0` | — |

对应报错：

```json
{"code":300015,"success":false,"msg":"Browser environment abnormal..."}
{"code":300011,"success":false,"msg":"Account abnormal..."}
```

结论：

- **Cookie 层面只有 `web_session` 是硬性要求。**
- **请求头层面仍然需要 `X-S-Common`、`X-s`、`X-t`**；缺少 `X-S-Common` 会导致 `300015` / `300011`，缺少 `X-s` / `X-t` 会返回 406。
- `sskBase64` 不随请求发送，但它是生成 `X-s` 的必要材料，不能省略。
- `GET /api/sns/web/v2/user/me` 对 `X-S-Common` 较宽松，不能把这个个例推广到 `otherinfo` 和搜索接口。

---

## 9. 启动

```bash
cd D:\learning\red-book
npm install
node server.mjs
```

默认监听：

```text
http://127.0.0.1:18080
```

环境变量：

```bash
PORT=18080
HOST=127.0.0.1
XHS_SESSION=./data/session.json
XHS_DS=./mnsv2_defining_script.js
AUTH_USER=          # 可选；和 AUTH_PASS 同时设置后启用 Basic Auth
AUTH_PASS=
```

本机使用保持 `HOST=127.0.0.1` 即可。对外部署见第 15 节 Docker 部分。

---

## 10. Web 页面

打开：

```text
http://127.0.0.1:18080/
```

输入 `user_id`，可选填 `xsec_token`，点击“生成 cURL”。

也可以在上方“按小红书号搜索用户”区域输入小红书号或昵称，点击搜索结果会自动填入 `user_id`、`xsec_token`，并把 `xsec_source` 设为 `pc_search`。

页面会生成：

1. **本地代理 cURL**  
   直接请求本机 `/proxy`，Cookie 和 SSK 不暴露在命令里。

2. **直连小红书 cURL**  
   带 `X-s`、`X-t`、`X-S-Common` 和本地 Cookie，可直接执行。

也可以点“直接请求并查看”，页面会显示用户信息和粉丝数。

---

## 11. API

> 本机默认不需要认证。Docker 对外部署设置 `AUTH_USER` / `AUTH_PASS` 后，除 `/health` 外所有接口都需要 Basic Auth，curl 加 `-u "$AUTH_USER:$AUTH_PASS"`。

### 健康检查

```bash
curl -s http://127.0.0.1:18080/health
```

### 生成签名

```bash
curl -s -X POST http://127.0.0.1:18080/sign \
  -H 'Content-Type: application/json' \
  -d '{
    "path": "/api/sns/web/v1/user/otherinfo?target_user_id=...&xsec_token=...&xsec_source=pc_user",
    "body": ""
  }'
```

返回：

```json
{
  "path": "...",
  "X-s": "...",
  "X-t": "...",
  "X-S-Common": "...",
  "Cookie": "..."
}
```

### 搜索用户（小红书号 / 昵称）

```bash
curl -s -X POST http://127.0.0.1:18080/search-user \
  -H 'Content-Type: application/json' \
  -d '{"keyword":"847449374"}'
```

`keyword` 可以是小红书号或昵称，`page` / `pageSize` 可选。

返回：

```json
{
  "status": 200,
  "code": 1000,
  "success": true,
  "users": [
    {
      "id": "5d35112f000000001203b85e",
      "red_id": "847449374",
      "name": "Miss.心想事橙",
      "fans": "856",
      "xsec_token": "...",
      "exact": true
    }
  ]
}
```

- `id` 就是 `user_id`，可直接用于 `otherinfo`
- `red_id` 是小红书号
- `xsec_token` 是用户详情请求应带的 token
- 搜索接口成功码是 `1000`，不是 `0`，判断成功看 `success`

### 用户搜索接口逆向细节

当前网页端接口：

```text
POST https://edith.xiaohongshu.com/api/sns/web/v1/search/usersearch
Content-Type: application/json;charset=UTF-8
```

请求体：

```json
{
  "search_user_request": {
    "keyword": "847449374",
    "search_id": "base36((Date.now() << 64) + random)",
    "page": 1,
    "page_size": 15,
    "biz_type": "web_search_user",
    "request_id": "秒级时间戳-毫秒级时间戳"
  }
}
```

| 字段 | 说明 |
|---|---|
| `keyword` | 小红书号或昵称 |
| `search_id` | `base36((Date.now() << 64) + random(0, 2147483646))`，大写 |
| `page` | 从 1 开始 |
| `page_size` | 实测 15 可用，常用 15/20 |
| `biz_type` | 固定 `web_search_user` |
| `request_id` | `${Math.floor(Date.now()/1000)}-${Date.now()}`，实测可用 |

签名与普通 POST 一致：

```text
x5 = MD5(path + 精确 body 字符串)
```

`Content-Type` 必须带上，否则上游会把 body 当成空，返回：

```json
{"code":-1,"success":false,"msg":"required param check: search_user_request ... but got none"}
```

响应里的 `data.users[]` 同时包含：

```text
id           -> user_id
red_id       -> 小红书号
name         -> 昵称
fans         -> 粉丝数（字符串）
note_count   -> 笔记数
xsec_token   -> 后续用户详情 token
image        -> 头像
link         -> xhsdiscover://...
```

拿到用户后，再请求：

```text
GET /api/sns/web/v1/user/otherinfo
    ?target_user_id=<id>
    &xsec_token=<xsec_token>
    &xsec_source=pc_search
```

实测链路：

```text
小红书号 847449374
-> usersearch 返回 id=5d35112f000000001203b85e
-> otherinfo HTTP 200, code 0, success true
-> 昵称 Miss.心想事橙，粉丝 856
```

注意：

- 旧接口 `/api/sns/web/v1/search/users` 已不稳定；`/web_api/sns/v1/search/user_info` 是创作者平台接口，不适用于网页端。
- 小红书号精确搜索通常返回一个主结果，昵称搜索可能返回多个；本项目的 `/search-user` 会把 `red_id` 或 `name` 精确匹配的结果排在前面。

### 代理请求

```bash
curl -s -X POST http://127.0.0.1:18080/proxy \
  -H 'Content-Type: application/json' \
  -d '{
    "path": "/api/sns/web/v1/user/otherinfo?target_user_id=...&xsec_token=...&xsec_source=pc_user",
    "body": ""
  }'
```

返回：

```json
{
  "status": 200,
  "path": "...",
  "data": {
    "code": 0,
    "success": true,
    "msg": "成功",
    "data": {}
  }
}
```

---

## 12. 失败/放弃的路线

记录一下，避免重复踩坑：

### 12.1 浏览器 CDP

能成功，但用户要求不能使用浏览器，放弃。

### 12.2 直接跑 `mns.wasm`

已提取：

```text
mns.wasm        36KB，无 import
xy_daa...       4 字节摘要
xy_18d...       输入变换
xy_ca4...       16 字节摘要
xy_6f...        16 字节摘要
```

但它不是完整 `mnsv2`，只是底层工具集；`mns0301_` 的组装在 JS VM 里，直接跑 WASM 不够。

### 12.3 完整移植 VM

需要移植：

```text
233KB bytecode
VM 解释器
全局上下文 $0/$1
```

工作量最大，未采用。

### 12.4 jsdom + `_webmsxyw`

`_webmsxyw` 能返回：

```text
XYW_...
```

但真实接口返回：

```text
HTTP 406
{"code":-1,"success":false}
```

说明当前接口不接受 `XYW_`，需要 `XYS_`。

---

## 13. 维护

### 13.1 Cookie / SSK 过期

如果出现：

```text
401 / 461
300015 Browser environment abnormal
```

需要同时更新：

```text
cookieHeader
sskBase64
xsCommon
```

### 13.2 前端版本更新

`mnsv2_defining_script.js` 是版本相关的。  
小红书网页版更新后，需要重新获取当前 ds 脚本，替换：

```text
D:\learning\red-book\mnsv2_defining_script.js
```

### 13.3 不要暴露服务

服务只监听：

```text
127.0.0.1:18080
```

不要改成 `0.0.0.0`，不要把带 Cookie 的 `/sign` 暴露到公网。

### 13.4 搜索接口更新

用户搜索当前走：

```text
POST /api/sns/web/v1/search/usersearch
```

如果开始返回 400 / 404，优先在网页请求里确认这个路径和 `search_user_request` 结构是否变化。相关接口还有：

```text
POST /api/sns/web/v1/search/onebox
GET  /api/sns/web/v1/search/filter
GET  /api/sns/web/v1/search/recommend
```

---

## 14. 安全注意

- `sskBase64`、`cookieHeader`、`X-S-Common` 都是敏感数据。
- 不要提交到 Git。
- 不要打印到日志。
- 页面直连 cURL 会包含 Cookie，只在本机使用。
- 截图、录屏、分享 cURL 前先删除 Cookie。
- `/sign` 会返回 Cookie；`/proxy` 能用登录态调用接口。只自己使用可以不启用鉴权；如果给其他人访问，建议启用。
- 服务支持 `AUTH_USER` + `AUTH_PASS` 的 Basic Auth，设置后除 `/health` 外所有路由都需要认证。
- Basic Auth 在 HTTP 下是明文，公网部署建议配合 HTTPS 反向代理。
- 个人内网使用可以直接暴露 18080；公网暴露前至少设置强密码。

---

## 15. Docker 部署（对外 API / Web）

### 15.1 使用项目内登录态（默认）

session 已迁移到项目内：

```text
./data/session.json
```

`docker compose` 默认读取它，不需要额外设置环境变量：

```bash
docker compose up -d --build
```

如果以后把 session 放到其他位置，修改 `.env` 里的 `XHS_SESSION_FILE` 即可。

### 15.2 可选：Basic Auth

个人使用可以跳过。需要时：

```bash
cp .env.example .env
```

在 `.env` 里取消注释并设置：

```bash
AUTH_USER=admin
AUTH_PASS=换成足够长的随机密码
```

未设置时服务不带鉴权，启动日志会打印警告。

### 15.3 启动

```bash
docker compose up -d --build
```

查看状态：

```bash
docker compose ps
docker compose logs -f
```

访问：

- Web：`http://<host>:18080/`
- API：`http://<host>:18080/sign`、`/search-user`、`/proxy`
- 健康检查：`http://<host>:18080/health`

默认无鉴权，直接访问。如果设置了 `AUTH_USER` / `AUTH_PASS`，浏览器会弹 Basic Auth 登录框，curl 使用 `-u`。

### 15.4 不用 Compose

```bash
docker build -t xhs-sign:latest .
docker run -d --name xhs-sign \
  -p 18080:18080 \
  -v "$PWD/data/session.json:/data/session.json:ro" \
  xhs-sign:latest
```

需要 Basic Auth 时追加：

```bash
-e AUTH_USER=admin \
-e AUTH_PASS='换成足够长的随机密码'
```

### 15.5 HTTPS（可选）

个人内网使用可以跳过。如果放到公网，建议在前面加 Caddy / Nginx / Traefik，由反向代理终止 TLS，再把请求转发到 `127.0.0.1:18080`。

如果不想让 18080 直接暴露，把 `docker-compose.yml` 的端口改成：

```yaml
ports:
  - "127.0.0.1:18080:18080"
```

然后由反向代理访问。

### 15.6 容器行为

- 容器内监听 `0.0.0.0:18080`
- 启动时把 `/data/session.json` 复制到 `/run/xhs/session.json`，权限 `0600`
- 随后降权到 `node` 用户运行 `server.mjs`
- 修改 `session.json` 后执行 `docker compose restart`
- 镜像不包含 Cookie / SSK / X-S-Common
- 服务端启动时若发现 session 缺失、字段不完整或权限过宽，会给出明确报错/警告

---

## 16. 一句话总结

**Node.js + jsdom 加载真实 ds 脚本，调用 `window.mnsv2` 生成 `x3`；Node 计算 `x5/x6/x7` 并拼出 `XYS_...`，配合 Cookie 和 `X-S-Common` 即可无浏览器请求小红书网页版接口。用户搜索走 `POST /api/sns/web/v1/search/usersearch`，可以先按小红书号或昵称拿到 `user_id` 和 `xsec_token`。项目可打包为 Docker 镜像，通过 Basic Auth 对外提供 Web 和 API 服务。**
