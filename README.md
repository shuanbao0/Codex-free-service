# Codex-free-service

**将 GPT 免费 API 额度用于 Codex。** 通过 Sub2API 和 Codex Relay，你可以用 OpenAI 账号已有的免费 API 额度抵扣符合条件的 Codex 编程请求费用。

Codex Relay 只需一个 Docker 容器。在 Sub2API 填写自定义 Base URL 和对应的 OpenAI API Key，账号代理留空。通过管理台统一添加、测速和切换出口代理。

Sub2API 负责账号、API Key、计费与重试。Codex Relay 按请求使用 Key，不保存 Key。**没有可用出口时，请求会失败，服务不会直连 OpenAI。**

[Docker 部署](#docker-部署) · [接入 Sub2API](#接入-sub2api) · [配置与排错](docs/operations.md) · [更新记录](CHANGELOG.md)

![Codex Relay 管理台，左侧列出当前出口和备用代理，右侧展示请求链路](docs/images/dashboard.png)

*图中使用示例地址。可在[手机界面](docs/images/mobile.png)上完成相同操作。*

## 请求如何转发

![Sub2API 通过自定义 Base URL 直接访问 Codex Relay，服务再经选定的出口代理请求 OpenAI API](docs/images/route.svg)

| 配置位置 | 填什么 | 用途 |
| --- | --- | --- |
| Sub2API 的账号代理 | 留空或选择「无代理」 | 直接请求 Codex Relay |
| Sub2API 的 Base URL | `http://codex-free-service:8080/v1` | 指定转发目标，保留末尾的 `/v1` |
| Codex Relay 的出口代理 | 自己的 HTTP、HTTPS 或 SOCKS5 代理 | 建立到 `api.openai.com:443` 的连接 |

一个实例可以保存多个代理，同时只启用一个出口。切换影响新请求，已有流式响应可继续完成。转发保留 SSE、工具调用和用量字段。支持的端点和请求处理规则见[接口说明](docs/operations.md#接口与请求处理)。

> [!IMPORTANT]
> 免费额度指 OpenAI API 组织已获赠的额度，与 ChatGPT 免费版的对话次数分开计算。请使用该组织的 API Key。额度用完或请求不符合赠送条件时，可能产生费用，实际抵扣以 OpenAI 账单为准。

## Docker 部署

准备 Docker Engine、Compose v2 和一个能访问 OpenAI API 的出口代理。以下配置适用于 Sub2API 和本服务运行在同一台 Docker 主机的情况。

> [!WARNING]
> Compose 默认在宿主机所有网络接口发布管理台（8787）和 API（8788）。两个端口都使用明文 HTTP。部署前请用安全组限制访问来源，跨公网访问请使用 HTTPS 或 SSH 隧道。

> [!IMPORTANT]
> 从 v0.1.1 双容器版升级时，请先[迁移旧数据](docs/operations.md#从旧版迁移)。新版把管理员和代理配置写入部署文件旁的 `./data/`，不会自动读取旧命名卷。

### 1. 拉取镜像并启动

[Docker Hub 镜像](https://hub.docker.com/r/shuanbaoai/codex-free-service) 支持 Linux AMD64 和 ARM64。API 和管理台在同一个容器中运行。只需下载[部署文件](docker-compose.deploy.yml)，无需克隆源码。

```sh
mkdir -p codex-relay && cd codex-relay
mkdir -p -m 700 data
curl -fsSLO https://raw.githubusercontent.com/shuanbao0/Codex-free-service/main/docker-compose.deploy.yml
docker compose -f docker-compose.deploy.yml pull
docker compose -f docker-compose.deploy.yml up -d --wait
docker compose -f docker-compose.deploy.yml ps
cat ./data/admin-password
```

默认拉取 `latest`。要固定版本，在运行上述 Compose 命令前，在同一目录的 `.env` 中设置 `IMAGE_TAG=v0.2.0`。如需自行构建或发布镜像，参阅[镜像发布与升级](docs/operations.md#镜像发布与升级)。

容器显示 `healthy` 后，在宿主机打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)，或在可信内网中访问 `http://服务器IP:8787`。账号为 `admin`，密码为最后一条命令输出的随机值。首次登录后请在「管理员」中修改密码。

配置保存在 `./data/settings.json`，重建容器后仍然有效。需要预设密码、修改端口或限制监听地址时，参阅[环境变量与端口配置](docs/operations.md#环境变量)。

### 2. 添加出口代理

在「出口代理」中点击「添加代理」，填写协议、主机和端口。需要认证时同时填写用户名和密码。容器中的 `127.0.0.1` 指容器本身，请填写容器可访问的代理地址。

<img src="docs/images/add-proxy.png" alt="添加 HTTP 出口代理，主机和端口分开填写，认证信息可选" width="460">

首个代理保存后自动启用。点击「测试连接」检查代理隧道和 TLS。测试不携带 OpenAI Key，收到上游的 401 认证挑战也表示链路可达。账号权限要在 Sub2API 中另行测试。

## 接入 Sub2API

### 1. 选择 Base URL

| Sub2API 运行位置 | Base URL |
| --- | --- |
| 同一 Docker 网络中的容器 | `http://codex-free-service:8080/v1` |
| 直接运行在同一台宿主机上 | `http://127.0.0.1:8788/v1` |
| 可信内网中的另一台主机 | `http://服务器IP:8788/v1` |

如果 Sub2API 运行在 Docker 中，将它加入服务网络。已加入 `codex-entry` 的容器无需重复连接。以下示例假设容器名为 `sub2api`。

```sh
docker network connect codex-entry sub2api
```

长期部署建议使用[持久网络配置](docs/operations.md#持久网络配置)。容器中的 `127.0.0.1` 指向自身，请使用上表中的服务名。

> [!WARNING]
> 请求中包含真实 API Key。只允许可信容器加入共享网络，不要把 API 和管理端口暴露到公网。接入前请确认 Sub2API 的 [HTTP 上游策略](docs/operations.md#上游地址校验)允许该地址。

### 2. 设置账号

1. 在「账号管理」选择 **OpenAI → API Key**，填写官方 Key。
2. 填写上表中的 Base URL，保留末尾的 `/v1`。**账号代理选择「无代理」**，旧账号需要解除原有代理绑定。
3. 关闭该账号的 Responses WebSocket，使用 HTTP 和 SSE。
4. 在 Codex Relay 启用出口代理后，选择账号有权使用的文本模型进行账号测试。刷新管理台的「请求概况」，核对请求计数、当前出口和最近响应。测试可能产生 API 费用。

## 开发与来源

[本机运行与测试](docs/operations.md#本机开发) · [部署与维护](docs/operations.md) · [贡献者](CONTRIBUTORS.md) · [来源记录](PROVENANCE.json) · [版权声明](NOTICE) · [MIT 许可证](LICENSE)

本项目基于 [YiyuZh/Codex-free-api](https://github.com/YiyuZh/Codex-free-api) 二次开发。独立 HTTP 服务、单容器部署和管理台由本仓库维护。请求清洗逻辑来自 [tdragon6/Codex-free-api-quota](https://github.com/tdragon6/Codex-free-api-quota)。
