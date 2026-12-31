# pi-openuncensored-provider

将 [OpenUncensored](https://openuncensored.com) 作为原生模型 provider 接入 [Pi](https://pi.dev)。扩展注册原生 `Provider`（ID 为 `openuncensored`），复用 Pi 内置的 OpenAI Chat Completions 实现，并提供动态模型发现、`/login` 密钥验证、精确扣费统计和路由请求头。

## 功能

- 通过 `/login openuncensored` 交互式输入 API key，先调用只读的 `GET /v1/credits` 验证再交由 Pi 保存到 `auth.json`。
- 支持环境变量 `OPENUNCENSORED_API_KEY`（官方文档主变量名）和 `OU_API_KEY`（官方 agent 指南变量名）。
- 从 `GET /v1/models?available=true` 获取当前可用文本模型，自动映射上下文长度、输入价格、输出价格和图像输入能力。
- 从公开的 `models.md` 表格补充人类可读显示名；该请求不携带 API key，失败时回退到根据模型 ID 生成的名称，不影响目录加载。
- 复用 Pi 内置 Chat Completions 的文本、思考、工具调用、工具结果、图像输入、取消、重试和上下文溢出识别。
- 按模型家族映射上游支持的推理强度档位（如 DeepSeek-RSI / V4.1 Flash、Kimi K3.1 Pro 对应 `off / low / high / max`，Qwen4 对应 `off / low / high / xhigh`），未识别的推理模型回退为 `off` 发送 `none`、其余常用档位原样传递。
- 流式响应的总费用采用服务端返回的实际扣费 `usage.cost`（设置 `usage.cost.totalFromProvider = true`），而不是仅凭目录价格估算。
- 支持 `X-OU-Strategy` 与 `X-OU-Compliance` 请求头（通过环境变量或选项配置）。
- 最近一次成功刷新的目录由 Pi 持久化；启动时的即时发现失败不会阻断 Pi 启动，离线时恢复缓存目录。

只注册聊天模型（`type: "chat"`），不注册图像生成、视频或 embedding 模型。支持图像输入的聊天模型会声明 `input: ["text", "image"]`。

## 要求

- 已使用 Pi 1.12.0 实测；原生 `Provider` 接口与 Pi 1.8.0 起提供的接口兼容。
- Node.js 22.19 或更新版本。
- OpenUncensored 预付费 API key（以 `ou-` 开头）。可在 <https://openuncensored.com/credits> 购买或充值，无需注册账户。

## 安装与加载

从 npm 安装（推荐）：

```bash
pi install npm:pi-openuncensored-provider
```

从 GitHub 源码安装：

```bash
pi install git:github.com/Zhuocheng-Lang/pi-openuncensored-provider
```

从本地源码安装：

```bash
pi install /path/to/pi-openuncensored-provider
```

开发时无需安装，临时加载单个文件即可：

```bash
pi -e /path/to/pi-openuncensored-provider/src/index.ts
```

安装后可用 `pi list` 检查。修改已加载的扩展源码后，在 Pi 交互界面中执行 `/reload`。

## 配置密钥

### 交互式登录（推荐）

扩展加载后，在 Pi 交互界面执行：

```text
/login openuncensored
```

粘贴 `ou-` 开头的 key。扩展会请求 `GET /v1/credits` 验证：无效 key 返回 HTTP 401，不会保存；余额为 0 的合法 key 仍可验证通过并保存。凭据保存在 Pi 的 `auth.json` 中，请勿提交该文件。

注意：CLI 子命令 `pi auth login ...` 只加载内置 provider，不加载 `-e` 临时扩展，请使用交互界面中的 `/login` 或下面的环境变量方式。

### 环境变量

```bash
export OPENUNCENSORED_API_KEY='ou-...'
# 或者使用官方 agent 指南中的变量名：
# export OU_API_KEY='ou-...'
pi
```

请求时的凭据优先级遵循 Pi 的规则：`--api-key` 参数、`/login` 保存的凭据、`models.json` 的 `apiKey`、环境变量 `OPENUNCENSORED_API_KEY`、环境变量 `OU_API_KEY`。首次启动的模型目录发现会依次查找已保存凭据、`OPENUNCENSORED_API_KEY`、`OU_API_KEY`。

## 使用

列出可用模型（需已配置凭据）：

```bash
pi --list-models openuncensored
```

直接指定模型：

```bash
pi --model openuncensored/deepseek-v4.1-flash-1214-uncensored
```

也可以在 Pi 中通过 `/model` 选择，通过 `/thinking` 切换思考档位。官方 agent 指南默认推荐 `deepseek-v4.1-flash-1214-uncensored`，并列模型和排名可在 <https://openuncensored.com/models> 查看。

## 路由与合规请求头

| 环境变量 | 对应请求头 | 说明 |
|---|---|---|
| `OPENUNCENSORED_STRATEGY` | `X-OU-Strategy` | 路由策略，如 `default`/`auto`、`cost`/`cheapest`、`throughput`/`fastest`、`speed`/`latency`、`random` |
| `OPENUNCENSORED_COMPLIANCE` | `X-OU-Compliance` | 合规过滤，如 `zdr`、`gdpr`（取值见 OpenUncensored OpenAPI） |
| `OPENUNCENSORED_BASE_URL` | — | 覆盖默认 base URL `https://api.openuncensored.com/v1` |

扩展会拒绝包含换行或控制字符的路由头值。`models.json` 中显式配置的 `headers["X-OU-Strategy"]`（或每次请求的 `options.headers`）优先于这里的 provider 级环境变量/默认值。

官方说明中旧的 `https://openuncensored.com/api/v1` 仍可用，但经过网站代理且空闲 120 秒会断开，扩展默认使用直连入口 `https://api.openuncensored.com/v1`。

## 与 `models.json` 的关系

Pi 会把 `models.json` 的 `providers.openuncensored` 叠加在本扩展注册的原生 provider 之上：

- 同 `id` 的 `models` 条目会**整体替换**该模型的元数据；`modelOverrides` 则按字段合并。只想调整部分模型的 `maxTokens`、价格或思考档位时，优先用 `modelOverrides`。
- 如果之前手工在 `models.json` 里配置了 `providers.openuncensored.models`（例如只写了 2 个模型和固定的 `thinkingLevelMap` / `maxTokens`），扩展的动态目录仍会提供其余模型，但这几个手工条目会继续覆盖同 ID 模型的元数据（例如 `maxTokens` 保持手工值）。要让扩展的目录元数据对所有模型生效，请删除 `models` 数组或把个别调整迁移到 `modelOverrides`。
- 保留 provider 级 `baseUrl`、`headers`、`compat` 也会合并到所有动态模型上（例如 `compat.sendSessionAffinityHeaders: true` 会让请求附带会话亲和性头）。本扩展默认不开启它，因为官方文档未声明支持该头。

## 思考档位与模型行为

- OpenUncensored 的目录同时包含普通 ID 和 `-thinking` 后缀 ID。实测两类模型在 `deepseek-v4.1-flash-1214` 上都默认输出思考，也都接受 `reasoning_effort: "none"` 关闭思考。
- 扩展通过 Pi 的 `thinkingLevelMap` 按上游模型卡与官方说明配置档位：映射为字符串的档位才会出现在 `/thinking` 候选中（`null` 表示该档位不开放），`xhigh`/`max` 只在映射到实际字符串时开放。不同模型家族的 Pi 可选档位与发送的 `reasoning_effort` 如下：

| 模型家族（按模型 ID 或目录 `base_model` 识别） | `/thinking` 可选档位 | 发送的 `reasoning_effort` |
|---|---|---|
| DeepSeek-RSI（`deepseek-rsi*`）、DeepSeek V4.1 Flash 全系（`deepseek-v4.1-flash*` 及 `base_model` 匹配的衍生模型） | `off` / `low` / `high` / `max` | `none` / `low` / `high` / `max` |
| Kimi K3.1 Pro（`kimi-k3.1-pro*`） | `off` / `low` / `high` / `max` | `none` / `low` / `high` / `max` |
| GLM 5.3 Flash（`glm-5.3-flash*`） | `off` / `low` / `high` / `max` | `none` / `low` / `high` / `max` |
| Qwen4（`qwen4-*`） | `off` / `low` / `high` / `xhigh` | `none` / `low` / `high` / `xhigh` |
| Qwen3.8 27B（`qwen3.8-27b*`） | `off` / `low` / `medium` / `xhigh` | `none` / `low` / `medium` / `xhigh` |
| GLM 5.3 完整版 / GLM 5.4（非 Flash 的 `glm-5.3*`、`glm-5.4*`） | `low` / `high` / `max` | `low` / `high` / `max` |
| NemoChonk（`nemochonk*`） | `low` / `high` / `max` | `low` / `high` / `max` |
| Muse Glimmer（`muse-glimmer*`） | `low` / `medium` / `high` / `xhigh` | `low` / `medium` / `high` / `xhigh` |
| 其他未明确上游档位枚举的推理模型（回退） | `off` / `minimal` / `low` / `medium` / `high` | `none` / `minimal` / `low` / `medium` / `high` |

- 当会话或设置中保存了当前模型不支持的 Pi 档位（例如从其他模型切到 `deepseek-rsi-thinking` 时保存的是 `minimal` 或 `medium`），Pi 的 `streamSimple` 会通过 `clampThinkingLevel` 自动收敛到最接近的开放档位（如 `minimal` → `low`、`medium` → `high`、`xhigh` → `max`），不会把不支持的原始档位发给上游。离线或目录拉取失败而恢复本地缓存目录时，扩展也会刷新缓存模型的 `thinkingLevelMap`，避免旧缓存继续提供错误档位。
- 经典非推理模型族（`mythomax`、`cydonia`、`magnum`、`l3`/`l3.1`、`unslopnemo`、`venice-uncensored`）标记为 `reasoning: false`，`/thinking` 只提供 `off`。
- 按官方文档说明，GLM 5.3 Flash 在关闭思考（`none`）后偶尔仍会想一句；GLM 5.3 完整版、GLM 5.4、NemoChonk 和 Muse Glimmer 始终思考（上游未提供关闭档位，因此不提供 `off`）。这是模型/上游特性，不是参数未发送。

## 价格与扣费口径

- 每次响应（含流式最后一个 usage chunk）中的 `usage.cost` 是本次实际从余额扣除的美元金额，扩展把它写入 `usage.cost.total` 并标记 `totalFromProvider = true`，因此 Pi 显示的会话累计费用以真实扣费为准，缓存命中和跨上游价格差异都会如实反映。
- `cost` 明细中的 `input`/`output`/`cacheRead` 分项仍按 Pi 惯例保留目录推导值。目录列表 `/v1/models` 只公布 `pricing.prompt` 和 `pricing.completion`（每 token 美元价，扩展换算成每百万 token 美元价），不公布缓存读取单价；扩展把目录 `cacheRead` 保守设为 `input` 价格，`cacheWrite` 为 0（实测缓存写入 token 按普通输入价计费且不另加费用，Pi 计算缓存读取时会先从 `prompt_tokens` 扣除 `cached_tokens`）。
- 不同路由策略会选择不同上游价格，模型选择器里看到的目录输入/输出单价是基础参考价，实际扣费以服务端 `usage.cost` 为准。

## 为什么默认使用 Chat Completions

OpenUncensored 原生协议是 OpenAI Chat Completions（`POST /v1/chat/completions`）：工具定义直接透传给上游，`reasoning_effort` 与 `usage.cost` 都在该接口实测可用。官方文档说明其 `/responses` 与 `/messages` 端点是把请求转译成 Chat Completions 实现的无状态接口（Responses 会丢弃托管工具，Messages 会忽略 `cache_control`）。直接使用 Chat Completions 路径最短、行为最明确。

已针对真实服务验证的兼容设置：

- `maxTokensField: "max_tokens"`，`supportsStore: false`（不发送 `store`）。
- `supportsDeveloperRole: false`（统一发送 `system` 消息，兼容不同上游宿主）。
- `thinkingFormat: "openai"`，`supportsReasoningEffort: true`（只发送 `reasoning_effort`，不发送 `thinking`/`enable_thinking`）。
- `supportsUsageInStreaming: true`，不发送 `prompt_cache_key` / `prompt_cache_retention`（提示词缓存由服务端自动进行）。
- 上下文超长时服务端返回 HTTP 400、`code: "context_length_exceeded"` 且消息含 `prompt is too long`，Pi 内置的 `isContextOverflow` 已能识别并触发压缩，无需自定义改写。

输出上限方面，`/v1/models`、OpenAPI `ModelCard` 和单模型模型卡目前都不发布每模型最大输出 token 字段；扩展优先使用目录中若存在的 `top_provider.max_completion_tokens`、`max_completion_tokens` 或 `max_output_tokens`，没有时默认把 `maxTokens` 设为 `min(contextWindow, 384000)`。OpenUncensored 网关对偏大的 `max_tokens` 不做预检报错，且按实际生成的 token 扣费（实测 `max_tokens=10000000` 短请求正常返回且只计实际生成量），因此调高默认上限不会多扣费，也不会放宽上下文窗口——Pi 每次请求会按 `min(model.maxTokens, contextWindow - 输入估算 - 4096)` 自动收缩。设大上限的作用只是避免长代码或长思考在 32K 处被 `finish_reason: "length"` 提前截断。`context_length` 缺失时回退为 `128000`。

调整默认输出上限的优先级（从高到低）：目录自身的输出上限字段 > 创建选项 `defaultMaxTokens` > 环境变量 `OPENUNCENSORED_MAX_TOKENS` > 内置默认 `384000`；所有路径最终都受 `contextWindow` 和 Pi 的剩余上下文公式封顶。用环境变量调整示例：

```bash
export OPENUNCENSORED_MAX_TOKENS=65536
```

只想改个别模型的 `maxTokens` 时，仍推荐用 `models.json` 的 `modelOverrides`（如 `{"providers": {"openuncensored": {"modelOverrides": {"<model-id>": {"maxTokens": 65536}}}}}`）。

## 目录刷新与离线行为

- 扩展工厂异步执行首次目录发现，使首次启动、`--list-models`、print 和 RPC 模式都能直接拿到模型。设置 `--offline` 或 `PI_OFFLINE=1`（或 `true`/`yes`）时跳过联网发现。
- 首次发现或刷新失败是非致命的：内存已有模型保持不变；内存为空且 Pi 存有上次持久化目录时恢复缓存。
- Pi 的标准模型刷新机制只在 provider 已配置凭据时执行联网刷新阶段；刷新成功后通过 `context.publish` 同时更新内存列表和持久化缓存。服务端目录中 `available: false` 的模型会被过滤，不会出现在可选列表中。

## 错误排查

- **401 / `invalid_api_key`**：key 无效或已更换。重新 `/login openuncensored` 或检查环境变量。
- **402 / `insufficient_quota`**：预付费余额耗尽。到 <https://openuncensored.com/credits> 给同一 key 充值（不要新建 key 以免余额分散）。
- **404 / `model_not_found`**：模型 ID 错误或刚下线。执行 `pi --list-models openuncensored` 查看当前可用 ID。
- **429 / `rate_limit_exceeded` 或 `concurrency_limit`**：上游限流或单 key 超过 32 个并发请求。稍后重试或换模型；Pi 内置重试会处理可重试状态。
- **503 / `no_provider_available`**：该模型所有上游暂时离线。目录中的 `available: true` 只是刷新时快照，稍后重试或换模型。

扩展不会打印 API key、`Authorization` 请求头或完整错误响应体；校验错误信息最多截取服务端 `error.message` 的 300 个字符。目录与登录校验请求默认超时 15 秒，并响应 Pi 的取消信号。

## 开发

仓库地址：<https://github.com/Zhuocheng-Lang/pi-openuncensored-provider>

```bash
git clone https://github.com/Zhuocheng-Lang/pi-openuncensored-provider.git
cd pi-openuncensored-provider
npm install --ignore-scripts
npm run check
npm pack --dry-run
```

测试使用 `node:test`、mock `fetch` 和内存 SSE 流，不需要真实 key 或网络。覆盖目录映射、名称解析、密钥优先级与登录验证、刷新/离线恢复、思考与路由参数、精确扣费回填、工具调用、钩子透传、异常流、取消和上下文溢出识别。CI 在 Node.js 22.19 与 24 上运行相同检查；发布流程见 [`RELEASING.md`](https://github.com/Zhuocheng-Lang/pi-openuncensored-provider/blob/main/RELEASING.md)。

## 许可证

本项目依据 [Mozilla Public License 2.0（MPL-2.0）](https://mozilla.org/MPL/2.0/) 授权，许可证全文见 [`LICENSE`](LICENSE)。各源代码文件附有 MPL-2.0 Exhibit A 声明。

- 源代码形式（Source Code Form）始终公开在 <https://github.com/Zhuocheng-Lang/pi-openuncensored-provider>；npm 包中也直接发布 `src/` 下的 TypeScript 源代码。
- 根据 MPL-2.0 的条款，以源码或可执行形式分发对本项目中 MPL 覆盖文件所作的修改时，这些文件（及其修改版本）须继续以 MPL-2.0 提供源代码形式并保留许可证声明。
- 未修改的独立文件组合成更大工程时，MPL-2.0 不强制其他独立文件改用 MPL-2.0（具体以许可证正文第 1.7、3.3 节为准）。

## 设计依据

- [OpenUncensored API docs](https://openuncensored.com/docs.md)
- [OpenUncensored Agent guide](https://openuncensored.com/agents.md)
- [OpenUncensored OpenAPI](https://openuncensored.com/openapi.json)
- [Pi Custom Providers](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/custom-provider.md)
- [Pi Packages](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md)
