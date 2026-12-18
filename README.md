# Codex-free-service

**Codex Relay** 是给 Sub2API 使用的 OpenAI HTTP 转发服务。你可以在网页上添加和切换出口代理，查看请求来自哪里、经哪个代理转发，以及最近一次响应的状态码。

Sub2API 负责账号、API Key、计费与重试。Codex Relay 按请求使用 Key，不保存 Key。**没有可用出口时，请求会失败，服务不会直连 OpenAI。**

[Docker 部署](#docker-部署) · [接入 Sub2API](#接入-sub2api) · [配置与排错](docs/operations.md) · [更新记录](CHANGELOG.md)

![Codex Relay 管理台，左侧列出当前出口和备用代理，右侧展示请求链路](docs/images/dashboard.png)

*图中使用示例地址。可在[手机界面](docs/images/mobile.png)上完成相同操作。*

## 请求如何转发

![Sub2API 通过 HTTP 入口代理访问 Codex Relay，服务再经选定的出口代理请求 OpenAI API](docs/images/route.svg)

| 配置位置 | 填什么 | 用途 |
| --- | --- | --- |
| Sub2API 的账号代理 | HTTP 代理 `codex-ingress:3128` | 只允许访问本服务的 API |
| Sub2API 的 Base URL | `http://codex-free-service:8080/v1` | 指定转发目标，保留末尾的 `/v1` |
| Codex Relay 的出口代理 | 自己的 HTTP、HTTPS 或 SOCKS5 代理 | 建立到 `api.openai.com:443` 的连接 |

一个实例可以保存多个代理，同时只启用一个出口。切换影响新请求，已有流式响应可继续完成。转发保留 SSE、工具调用和用量字段。支持的端点和请求处理规则见[接口说明](docs/operations.md#接口与请求处理)。

> [!IMPORTANT]
> 请使用有权访问目标模型的 OpenAI 官方 API Key。费用和赠送额度由上游账号决定，本项目不提供免费额度。

## Docker 部署

准备 Docker Engine、Compose v2 和一个能访问 OpenAI API 的出口代理。以下配置适用于 Sub2API 和本服务运行在同一台 Docker 主机的情况。

### 1. 拉取镜像并启动

[Docker Hub 镜像](https://hub.docker.com/r/shuanbaoai/codex-free-service) 支持 Linux AMD64 和 ARM64。入口代理与转发服务共用一个镜像。只需下载[部署文件](docker-compose.deploy.yml)，无需克隆源码。

```sh
mkdir -p codex-relay && cd codex-relay
curl -fsSLO https://raw.githubusercontent.com/shuanbao0/Codex-free-service/main/docker-compose.deploy.yml
docker compose -f docker-compose.deploy.yml pull
docker compose -f docker-compose.deploy.yml up -d --wait
docker compose -f docker-compose.deploy.yml ps
docker compose -f docker-compose.deploy.yml exec codex-free-service cat /data/admin-password
```

默认拉取 `latest`。要固定版本，在运行上述 Compose 命令前，在同一目录的 `.env` 中设置 `IMAGE_TAG=v0.1.1`。如需自行构建或发布镜像，参阅[镜像发布与升级](docs/operations.md#镜像发布与升级)。

首次启动时，两个容器都显示 `healthy` 后，打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)。账号为 `admin`，密码为最后一条命令输出的随机值。首次登录后请在「管理员」中修改密码。

默认只有本机能打开管理台。部署在远程服务器时，可在本机运行 `ssh -L 8787:127.0.0.1:8787 user@server`，再打开上面的地址。需要预设密码或修改端口时，参阅[环境变量](docs/operations.md#环境变量)。

### 2. 添加出口代理

在「出口代理」中点击「添加代理」，填写协议、主机和端口。需要认证时同时填写用户名和密码。容器中的 `127.0.0.1` 指容器本身，请填写容器可访问的代理地址。

<img src="docs/images/add-proxy.png" alt="添加 HTTP 出口代理，主机和端口分开填写，认证信息可选" width="460">

首个代理保存后自动启用。点击「测试连接」检查代理隧道和 TLS。测试不携带 OpenAI Key，收到上游的 401 认证挑战也表示链路可达。账号权限要在 Sub2API 中另行测试。

## 接入 Sub2API

### 1. 连接入口网络

将 Sub2API 容器接入 `codex-entry`。下面假设容器名为 `sub2api`。

```sh
docker network connect codex-entry sub2api
```

若由 Compose 长期管理 Sub2API，推荐改用[持久网络配置](docs/operations.md#持久网络配置)。只连接入口网络，保留 Sub2API 原有网络。

> [!WARNING]
> 入口使用内网 HTTP，请求中包含真实 API Key。只允许可信容器加入入口网络，切勿将 3128 或 8080 发布到公网。接入前请确认 Sub2API 的 [HTTP 上游策略](docs/operations.md#上游地址校验)允许此配置。

### 2. 绑定账号

1. 在 Sub2API 的「代理管理」添加 HTTP 代理。主机填 `codex-ingress`，端口填 `3128`，认证信息留空。
2. 在「账号管理」选择 **OpenAI → API Key**，填写官方 Key。Base URL 填 `http://codex-free-service:8080/v1`。
3. 将该账号绑定到刚添加的入口代理，关闭该账号的 Responses WebSocket，使用 HTTP 和 SSE。
4. 选择账号有权使用的文本模型，执行一次账号测试。回到 Codex Relay 刷新「请求概况」，核对请求计数、当前出口和最近响应。此步骤可能产生 API 费用。

通用代理测速可能访问其他站点，内置入口会拒绝这类请求。请以绑定代理后的**账号测试**和管理台记录为准。遇到错误可按[状态码排查](docs/operations.md#常见问题)。

## 开发与来源

[本机运行与测试](docs/operations.md#本机开发) · [部署与维护](docs/operations.md) · [贡献者](CONTRIBUTORS.md) · [来源记录](PROVENANCE.json) · [版权声明](NOTICE) · [MIT 许可证](LICENSE)

本项目基于 [YiyuZh/Codex-free-api](https://github.com/YiyuZh/Codex-free-api) 二次开发。独立 HTTP 服务、双代理部署和管理台由本仓库维护。请求清洗逻辑来自 [tdragon6/Codex-free-api-quota](https://github.com/tdragon6/Codex-free-api-quota)。
