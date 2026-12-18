# Codex Relay 配置与排错

[返回部署指南](../README.md) · [管理台截图](images/dashboard.png) · [镜像部署](../docker-compose.deploy.yml) · [源码构建](../compose.yaml)

## 环境变量

在部署文件所在目录创建 `.env`，参照 [`.env.example`](../.env.example) 按需设置。修改后执行 `docker compose -f docker-compose.deploy.yml up -d --wait`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `IMAGE_TAG` | `latest` | 两个容器共用的镜像标签，例如 `v0.1.1`。仅用于镜像部署 |
| `ADMIN_PASSWORD` | 留空 | 仅首次初始化有效。预设 12–128 个字符时不会生成密码文件 |
| `ADMIN_PORT` | `8787` | 管理台在宿主机回环地址上的端口 |
| `ENTRY_NETWORK` | `codex-entry` | Sub2API 与入口代理共享的网络名 |
| `SECURE_COOKIE` | `false` | 通过 HTTPS 访问管理台时设为 `true`，反向代理需保留原始 Host |

默认账号为 `admin`。未预设密码时，首次启动生成 `/data/admin-password`。修改密码会删除初始密码文件并使所有会话失效。配置卷已经存在时，修改 `ADMIN_PASSWORD` 不会重置密码。

## 镜像发布与升级

[发布工作流](https://github.com/shuanbao0/Codex-free-service/actions/workflows/docker-publish.yml) 由维护者手动运行。普通推送和拉取请求只运行测试，不会发布镜像。

1. 在 GitHub Actions 的 **Build & Push Docker image** 中选择 **Run workflow** 和 `main` 分支。
2. 输入一个新版本标签，例如 `v0.1.1`。取消勾选 `push` 可进行双架构试构建，不登录 Docker Hub，也不上传镜像。
3. 勾选 `push` 后，工作流使用 GitHub Actions Secrets 中的 `DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN`，向 `shuanbaoai/codex-free-service` 发布版本标签、`latest` 和 `sha-<七位提交号>`。上传令牌仅用于发布，无需设置在部署服务器上。
4. 上传后，AMD64 和 ARM64 运行器会分别拉取版本镜像，核对架构和源码提交号，并启动两个容器。检查管理台和未配置出口时的 503 响应，无需 OpenAI Key。请确认两个验证任务都通过后再升级。

升级时先备份配置卷，在 `.env` 中选择新标签，再执行以下命令。要回滚镜像，恢复之前的 `IMAGE_TAG` 并再次执行。查看[镜像标签](https://hub.docker.com/r/shuanbaoai/codex-free-service/tags)可找到历史版本。

```sh
docker compose -f docker-compose.deploy.yml pull
docker compose -f docker-compose.deploy.yml up -d --wait
docker compose -f docker-compose.deploy.yml ps
```

如需自行构建，可在仓库根目录运行 `docker compose -f compose.yaml up -d --build --wait`。两种部署方式默认共用项目名、网络及设置卷，切换时请保留原来的项目名和环境变量。

## 持久网络配置

先启动 Codex Relay 创建入口网络。将以下内容合并到 **Sub2API 自己的 Compose 文件**，保留原有服务、网络名称和配置。示例中原网络名为 `sub2api-network`。若修改了 `ENTRY_NETWORK`，请同步修改下方 `name`。

```yaml
services:
  sub2api:
    networks:
      - sub2api-network
      - codex-entry

networks:
  codex-entry:
    external: true
    name: codex-entry
```

重新创建 Sub2API 容器后，检查 `docker network inspect codex-entry`。该网络应包含 Sub2API 和 `codex-ingress`。转发服务留在独立的 backend 网络内。内置入口只转发指定服务的 `/v1/` 请求，不接受 CONNECT、管理路径或其他目标。

如使用自己的入口代理，需让该代理能够解析并访问服务地址，并将转发服务的 `INGRESS_HOST` 配置为该代理的固定 IP 或可信主机名。服务核对 TCP 对端地址，忽略 `X-Forwarded-For`。入口和服务之间的网络需单独隔离。

## 上游地址校验

对应 Sub2API 版本 `9c6fd08a`，明文 HTTP 上游需要 URL 白名单处于未启用状态，且 `SECURITY_URL_ALLOWLIST_ALLOW_INSECURE_HTTP=true`。不同部署的配置可能有差异，请先查看当前实例的实际设置。

这个开关影响整个 Sub2API 实例。若已有严格 HTTPS 或白名单策略，请保留已有保护，并为上游设计受信的 HTTPS 接入。默认入口仅用于可信内网 HTTP。

## 出口与请求限制

HTTP 和 HTTPS 出口需支持 CONNECT 到 `api.openai.com:443`。SOCKS5 使用 undici 的实验性实现。更换已认证代理的协议、地址、端口或用户名时需要重新输入密码，避免把旧凭据发送到新地址。

- 「启用」会切换整个实例的出口。若账号需要不同的固定出口，可分别部署实例，使用独立的 Compose 项目名、入口网络、管理端口和数据卷。
- 「暂停转发」或删除当前出口会阻止新请求。代理故障时可手动切换到已验证的备用出口。
- 「服务设置」可修改超时和请求体上限，保存后应用于新请求。超时包含连接上游及读取响应的时间，默认 600 秒。请求体默认上限 32 MiB，JSON 清洗需要将请求体读入内存，调高上限时应同时考虑并发量。

<img src="images/limits.png" alt="服务设置中可调整请求超时和请求体上限" width="560">

## 接口与请求处理

| 方法 | 路径 |
| --- | --- |
| POST | `/v1/responses`、`/v1/responses/compact`、`/v1/responses/input_tokens` |
| GET | `/v1/responses/{id}`、`/v1/responses/{id}/input_items` |
| DELETE | `/v1/responses/{id}` |
| POST | `/v1/responses/{id}/cancel` |
| GET | `/v1/models`、`/v1/models/{id}` |
| POST | `/v1/chat/completions`、`/v1/embeddings` |

API 请求需携带 `Authorization: Bearer <OpenAI API Key>`。POST 接受未压缩的 JSON 对象。服务使用[路由白名单](../lib/adapter.mjs)，不跟随上游重定向。当前未提供 WebSocket、图片生成和文件上传接口。

服务重建上游请求头，按[清洗规则](../vendor/sanitize.mjs)移除顶层的 `metadata`、`client_metadata`、`prompt_cache_key`、`safety_identifier`、`user` 及匹配特定标识的字段。提示词与工具定义保留。此处理可能影响缓存命中和请求归因。响应保留上游错误正文、SSE 事件、用量、请求 ID 和限流头。

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| Sub2API 提示 Base URL 无效 | 核对 HTTP 上游策略与末尾的 `/v1` |
| 通用代理测速失败 | 入口限制访问目标。请使用绑定入口后的账号测试 |
| 401 或 429 | 真实请求检查 Key、模型权限和限额。无 Key 的出口连接测试可能正常收到 401 |
| 403 | 核对代理目标、入口网络、受信来源，区分本地拒绝和上游错误 |
| 413 或 415 | 检查请求大小、Content-Type 和压缩设置 |
| 502 或 504 | 检查入口能否访问服务，再检查出口地址、代理认证、DNS、TLS 和超时 |
| 503 | 在管理台启用至少一个出口 |
| 流式响应中途断开 | 检查超时和客户端连接。流开启后发生错误会关闭流，不会插入 JSON 错误 |

## 维护与数据

```sh
docker compose -f docker-compose.deploy.yml ps
docker compose -f docker-compose.deploy.yml logs --tail=100
docker compose -f docker-compose.deploy.yml exec codex-free-service node -e "fetch('http://127.0.0.1:8080/health').then(r=>r.text()).then(console.log)"
```

`/health` 检查进程是否存活，`configured` 表示是否选择了出口。它不会访问 OpenAI，也不代表出口已通过测试。管理台的请求统计在进程重启后归零。

服务将设置写入命名卷中的 `/data/settings.json`，文件权限为 0600。管理密码使用 scrypt 散列，代理凭据以可读取形式保存在卷内。请限制数据卷和备份的访问，一个目录仅供一个进程写入。服务不记录 API Key、提示词或响应正文。

使用 `docker compose -f docker-compose.deploy.yml stop` 暂停服务并保留配置。移除入口网络前先断开外部容器。请避免执行 `docker compose down -v`，该命令会删除配置卷。

## 本机开发

使用 Node.js 22.19 以上版本，推荐 24。运行测试需要 OpenSSL。若系统把 SOCKS 地址设置为 HTTP_PROXY，导致 Node 启动时报代理协议错误，可在当前终端运行 `export NODE_USE_ENV_PROXY=0`。出口仍由管理台指定。

```sh
npm ci
npm test
npm start
```

在另一个终端运行入口代理。

```sh
RELAY_ORIGIN=http://127.0.0.1:8080 npm run ingress
```

默认管理地址为 `http://127.0.0.1:8787`，初始密码文件为 `.data/admin-password`。本机代理为 `127.0.0.1:3128`，Base URL 为 `http://127.0.0.1:8080/v1`。同机进程共享回环地址，来源 IP 无法区分它们。需要入口隔离时请使用 Compose。

直接运行时，`HOST` 控制监听地址，`PORT` 与 `ADMIN_PORT` 分别设置 API 和管理端口，`INGRESS_HOST` 限制来源，`DATA_DIR` 指定数据目录。入口进程的 `RELAY_ORIGIN` 只接受 HTTP 源地址，不含路径或末尾斜杠。
