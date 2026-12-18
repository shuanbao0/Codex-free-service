# 更新记录

## 2026-12-18 · 镜像发布与部署

- 新增 Docker Hub 手动发布工作流，支持 Linux AMD64 与 ARM64，发布后分别拉取并启动验证。
- 新增独立的 [Compose 部署文件](docker-compose.deploy.yml)。支持使用 `IMAGE_TAG` 选择版本，保留本地源码构建方式。

## 2026-12-18 · HTTP 服务首次发布

- 增加独立的 HTTP 转发服务和限定目标的入口代理，支持 Docker Compose 部署。
- 提供中文管理台，支持管理员登录、修改密码、维护和切换出口代理、测试连接及查看请求概况。
- 支持 HTTP、HTTPS 和 SOCKS5 出口。没有选定出口或连接失败时拒绝转发，避免自动直连。
- 支持 Responses、Chat Completions、模型列表和 embeddings，保留 SSE、工具事件、用量与上游错误。
- 增加本地 TLS 模拟上游和代理链路测试。提供[接入指南](README.md)和[运维手册](docs/operations.md)。
