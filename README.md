# Magpie Me

为共享 [Magpie](https://github.com/yetone/magpie) 网关的团队提供自助用量页面。成员用自己的网关密钥登录，即可查看用量趋势、请求明细、账号余额与订阅额度，以及可用模型的上下文大小。用量总览和请求明细默认查看今天。支持手机和桌面浏览器，需要 Node.js 22 或 Docker，无需安装 npm 依赖。

## 截图

截图使用模拟数据。

![用量总览，显示 Token、缓存命中率和调用趋势](docs/screenshots/overview.png)

| 请求明细 | 余额与额度 | 模型列表 |
| --- | --- | --- |
| [![请求明细](docs/screenshots/requests.png)](docs/screenshots/requests.png) | [![余额与额度](docs/screenshots/quotas.png)](docs/screenshots/quotas.png) | [![模型列表](docs/screenshots/models.png)](docs/screenshots/models.png) |

## 设置 Magpie 网关密钥

在 Magpie 的 **设置 → 网络与共享** 开启局域网共享，再到 **网关 → 网关密钥**，为每个使用者创建独立密钥。每条调用按实际使用的网关密钥记账。下表的 CLI 示例使用密钥 **ID**，可通过 `magpie gateway-key list` 查看。

| Magpie 设置 | 对 Magpie Me 的影响 | 示例 |
| --- | --- | --- |
| 模型范围 | 限定可用模型，并允许查看自己的请求明细。可以授权单个模型或整个供应商。 | `magpie gateway-key models KEY_ID 'claude/*'` |
| 账号范围 | 限定网关可以使用的上游账号，也能启用该 Key 的请求明细。 | `magpie gateway-key accounts KEY_ID 'claude/ACCOUNT_ID'` |
| 用量预算 | 按时间窗口设置 Token 或费用上限，并启用该 Key 的请求明细。页面会显示预算消耗。 | `magpie gateway-key limit KEY_ID week --tokens 10000000` |
| 可看额度 | 允许有范围限制的 Key 查看授权范围内的账号余额和订阅窗口。 | `magpie gateway-key quotas KEY_ID on` |
| 访问类型 | `full` 允许在现有范围内调用模型。`read-only` 只读统计和额度，可用模型列表为空。 | `magpie gateway-key access KEY_ID read-only` |
| 并发、会话和 MCP | 控制同时请求数、活跃会话数及可用工具。 | `magpie gateway-key concurrency KEY_ID 2`、`magpie gateway-key sessions KEY_ID 3`、`magpie gateway-key mcp KEY_ID none` |
| 管理与 Memory | 单独控制管理 API 和共享 Memory。普通成员可以保持关闭，页面查询无需这两项权限。 | `magpie gateway-key admin KEY_ID off`、`magpie gateway-key memory KEY_ID off` |
| 临时密钥与轮换 | 短期访问可以签发带期限的密钥。现有密钥需要换值时可轮换，旧值会失效。 | `magpie gateway-key issue --ttl 1h --name guest`、`magpie gateway-key rotate KEY_ID` |

### 为什么看不到请求明细

- **提示需要设置范围**。模型、账号、预算三项中至少配置一项。Magpie 会在服务端把受限密钥的明细按当前密钥过滤。无限制密钥的接口可能返回全局记录，所以 Magpie Me 会拦截这类查询。并发限制、只读访问和「可看额度」各自有独立用途。
- **明细页能打开但没有记录**。确认所选时间范围内有请求，并且模型客户端用的就是登录页面的同一把 Key。新创建的 Key 没有历史记录。
- **缓存命中率显示 `—`**。供应商没有报告缓存数据，或者该记录没有可统计的输入。命中率以缓存读取 Token 占已报告缓存的输入 Token 的比例计算，输入包含新输入、缓存读取和缓存写入。
- **筛选请求**。可以组合客户端、供应商、模型和失败状态，选项来自当前密钥在所选时间范围内的网关统计。模型筛选按 Magpie 记录的模型匹配，可能与请求的路由组或最终服务模型名称不同。
- **查看缓存命中异常**。输入超过 100,000 Token 且缓存命中率低于 40% 的请求会整行标红；缓存未知的请求不计为异常。在请求明细勾选「缓存命中异常」，或在用量总览点击「查看缓存异常」，可逐批筛查所选时间范围并按页浏览。筛查期间请求记录可能变化，刷新可重新筛查。
- **请求金额、次数和占比**。明细页汇总所选时间范围和筛选条件下的所有匹配请求，不受当前页码影响。普通筛选的占比以该时间范围的全部请求为基数；缓存异常的占比以同一时间范围和其他筛选条件下的请求为基数。缓存异常仍在筛查时，金额、次数和占比只反映已筛查部分。未计价的请求不计入金额并会单独提示；金额使用 Magpie 的网关计价。

### 为什么看不到账号余额或额度

确认受限 Key 已开启「可看额度」。Magpie 还要求它能使用该供应商目录中的**全部模型**，账号也必须在授权范围内。只允许个别模型时，该供应商的额度卡可能不可见。页面只显示 Magpie 已缓存的数据，具体余额、时间窗口和重置时间取决于供应商是否提供。Ollama 仅显示订阅额度，不显示充值余额。所显示的账号余额属于上游账号，多个密钥可以共享同一账号。

## 部署

### Node.js

```sh
MAGPIE_UPSTREAM=http://127.0.0.1:3425 node server.mjs
```

打开 `http://127.0.0.1:3440/me`。`MAGPIE_UPSTREAM` 应指向能处理网关 API 的 Magpie 地址，例如同机 `3425` 网关端口，或已转发网关 API 的 HTTPS 域名。浏览器默认记住会话 30 天。

### Docker Compose

让两个容器加入同一个 Docker 网络。已有可用的共享网络时，把它的名称写入 `MAGPIE_NETWORK`。这里以 `magpie-network`、Magpie 容器名 `magpie`、公网入口 `https://me.example.com` 为例。

```sh
docker network create magpie-network
# 已运行的 Magpie 容器首次加入这个网络时执行
# 长期部署可在 Magpie 自己的 Compose 中声明同一 external 网络
docker network connect magpie-network magpie

umask 077
test -e .env || printf 'PUBLIC_ORIGIN=https://me.example.com\nSESSION_SECRET=%s\n' "$(openssl rand -hex 32)" > .env
docker compose up -d --build --wait
```

可在 `.env` 中用 `MAGPIE_UPSTREAM` 指定不同的容器名、端口或 HTTPS 地址。Compose 在宿主机只监听 `127.0.0.1:3440`，反向代理或 Tunnel 可把公网 HTTPS 域名指向这个端口。`PUBLIC_ORIGIN` 要与浏览器打开的协议、主机和端口一致。已有 `.env` 时保留其中的 `SESSION_SECRET`，更换会让已记住的会话失效。公网 HTTPS 下会话 Cookie 加密，并设置 `HttpOnly` 和 `Secure`。

### GitHub Actions 镜像

Pull Request 会跑测试。提交到 `main` 会在测试通过后发布 `linux/arm64` 镜像，提供 `latest` 和 `sha-<完整提交 SHA>` 标签。有镜像读取权限的环境可在 `.env` 中设置 `MAGPIE_ME_IMAGE=ghcr.io/freebattle/magpie-me-release:latest` 后执行：

```sh
docker compose pull magpie-me
docker compose up -d --no-build --wait
```

## 开发

```sh
node --test server.test.mjs
```

供应商图标来自 [Magpie](https://github.com/yetone/magpie/tree/v0.1.5314/internal/gui/assets/icons)，商标归各权利人所有。对应许可见 [LICENSE-icons](LICENSE-icons)。
