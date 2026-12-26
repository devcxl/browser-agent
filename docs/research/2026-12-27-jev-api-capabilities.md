# 调研：Jev 分类 API 对任意候选类别分类的能力与限制

关联：wayfinder 工单 #534；现有客户端 `src/agent/jev-api-client.ts`（`POST https://api.typesafe.ai/v1/systemone`，`model: jev-1.13.0`，Noul 概率问题）。

> 证据标记：**[文档]** = TypeSafe 官方文档 / OpenAPI / SDK 源码 / Help Center 明确写出；**[推断]** = 由官方文档与现有客户端契约推出的结论；**[未公开]** = 官方公开资料未给出；**[需实测]** = 需用真实 API Key 与样本数据验证。本文未改生产代码。资料核对日期：2026-12-27。

## 0. 结论速览

| 问题                                  | 结论                                                                                                                                                                                                                                              | 证据                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 自定义 `questions` 数量上限           | **没有数量上限**。唯一约束是请求上下文：单请求 64k tokens（`state` + 全部 questions）、单问题 32k tokens（`state` + 任一 question）；开启长上下文头后两者均为 262k tokens。另受请求体 32 MiB、嵌套 64 层限制。                                    | [文档] [1][2][4]                                                |
| `state` 文本长度限制                  | 没有独立字符上限，按 token 计：默认单请求 64k / 单问题 32k tokens；`state` 可为 string、object 或 array（一个请求只有一个 state）。`TypeSafe-Danger-Zone-Long-Context: true` 提升到 262k tokens。                                                 | [文档] [1][2][3][4]                                             |
| 超时                                  | 服务端超时**未公开**。官方 SDK 客户端默认：JS 每次尝试 10s，Python 单次操作 10s / 重试总预算 30s；默认最多重试 2 次（408/429/5xx、连接错误、超时），退避 0.5s 起、上限 5s，尊重 `Retry-After`。官方 cookbook 对大文档示例显式设 `timeout=120.0`。 | [文档] [5][6][7]；服务端超时 [未公开]                           |
| 一次请求能否对多个标签页/多项内容分类 | **没有批量端点，也没有数组 `state` 批处理**。一个请求只有 1 个 `state`，所有 questions 看到同一个 state。但 `state` 可以是包含多个标签页的对象/数组，再按 `state.tabs[i]` 路径为每个标签页分别提问（问题 key 自拟）。                             | [文档] [2][3][8][9]；按路径逐项提问的可行性 [文档+推断] [3][10] |
| Noul 概率语义                         | `noul` ∈ [0,1]，是“答案为 yes/陈述为真”的概率；0.5 表示不确定；没有独立 `confidence` 字段。官方起点阈值：`> 0.7` 视为 yes、`< 0.3` 视为 no，中间带单独处理。多个 Noul 相互独立，**概率不归一化、不求和为 1**，可同时为高（适合多标签）。          | [文档] [8][11][12]                                              |
| 多类别取最高/阈值                     | 单标签封闭类别优先用 `choice`（`probabilities` 和为 1、`choice` 为最高项、附 `confidence`，最多 255 个选项）；用选中项概率做阈值，并建议加一个 companion Noul 判断“是否有任何类别适配”。多标签或类别可能共存时，每类别一个 Noul。                 | [文档] [9][12][13]                                              |
| 配额/费用/速率限制                    | 输入 $0.042 / 百万 tokens，输出免费；`jev-1.16.0` 促销价 $0.021（2026-12-31 UTC 前）。**无免费/试用额度**，预付费，余额耗尽返回 402。默认每组织 100k TPS / 80 RPS，超限 429，过载 529；美国专用端点 `api.us.typesafe.ai` 为 1.1× 费率。           | [文档] [14][15][16][17]                                         |
| 批量或数组 `state`/其他端点           | 公开端点只有 `POST /v1/systemone` 与 `GET /v1/models`（另有区域端点 `api.us.typesafe.ai`）；**无批量端点、无独立分类端点**。                                                                                                                      | [文档] [1][18]                                                  |

## 1. 端点与请求契约

- 唯一推理端点：`POST https://api.typesafe.ai/v1/systemone`，`Authorization: Bearer <API_KEY>`，`Content-Type: application/json`（或带图片时 `multipart/form-data`）。请求字段：`model`、`state`（必填）、`questions`（必填，`minProperties: 1`，无 `maxProperties`）、可选 `assets`。[文档] [1][4]
- 响应：`{ model, answers, usage }`；`answers` 的 key 与请求 `questions` 的 key 一一对应，每个 answer 带 `type`（`noul` / `choice` / `score` / `box`）及类型对应字段；`usage` 含 `input_tokens`、`output_tokens`。[文档] [1][4]
- 问题 key（id）只用于代码匹配，不发送给模型；完整问题写在 `instructions` 中。`instructions` 与 `criteria` 的值可以是 string、object 或 array。[文档] [8][12]
- 模型别名：当前 `jev-latest → jev-1.14.0`，`jev-preview → jev-1.16.0`（1.16 为首个 LTSafe 模型，承诺 24 个月）；`jev-1.13.0` / `jev-1.14.0` 仍可用。响应里的 `model` 是实际回答的版本号，可能与请求别名不同。概率/置信度会随模型版本变化，调过阈值需重新评估。[文档] [1][19][20]
- 区域端点：`api.us.typesafe.ai` 仅在美国处理，费率 1.1×；`api.typesafe.ai` 默认按位置与负载路由。[文档] [1][18]

## 2. 能力与限制明细

### 2.1 自定义 questions 数量上限

- 官方明确：“**There is no limit on the number of questions in a request.** What limits a request is its size: it has to fit the model's per-request context and per-question context.” [文档] [2]
- OpenAPI 中 `questions` 仅有 `minProperties: 1`，无 `maxProperties`；`ChoiceQuestion.criteria` 有 `maxProperties: 255`，`ScoreQuestion.criteria` 有 `minItems: 1` / `maxItems: 10`。[文档] [4]
- 单请求上限（默认，所有当前模型 1.13/1.14/1.16 相同）：
  - `per_request_context`：`state` + 全部 questions ≤ **64k tokens**；
  - `per_question_context`：`state` + 任一单个 question ≤ **32k tokens**。[文档] [1]
  - 发送 `TypeSafe-Danger-Zone-Long-Context: true` 后两者均为 **262k tokens**，按 token 同价，但官方说明长上下文下仍会变慢、可能更不准确。[文档] [1]
- 其他请求硬限制：请求体 ≤ **32 MiB**（压缩前后都算）、UTF-8 JSON 无 BOM、`state`/`instructions`/`criteria` 嵌套 ≤ 64 层、只接受有限数字；超限分别返回 413/400。[文档] [4]
- 文档建议：所有问题放进同一请求（questions 并行评估，增加问题几乎不增加延迟，只增加问题自身 token）；若装不下，把问题拆到多个请求复用同一 `state`。[文档] [2][3]

### 2.2 state 长度限制与上下文

- `state` 类型：`string | object | array`，表示“本请求所有问题共同针对的内容”。数组是“一个 state 内的序列/记录列表”，不是多个独立 state 的批处理。[文档] [3][4]
- 长度按 token 限制，不按字符：默认 `state` 加全部问题 ≤ 64k tokens；`state` 加任一问题 ≤ 32k tokens。官方未公开精确字符/token 换算比例。[文档] [1]；字符换算 [未公开]
- 超出上下文返回 `400 Bad Request`，错误类型含 `max_tokens_exceeded`。[文档] [4]
- 准确性与 state 大小：官方“Model jaggedness”明确警告“**Large state full of irrelevant detail**”会降低准确性（无关内容干扰、context rot），建议先在代码里过滤，只发问题所需字段。分类场景尤其应只发标题/URL/必要摘要，不要整页正文。[文档] [21]

### 2.3 超时与重试

- 服务端自身超时值：**未公开**。[未公开]
- 官方 SDK 默认（可作为客户端合理基线）：
  - JS/TS SDK：每次尝试 `timeout` 默认 **10000 ms**；`maxRetries: 2`；退避初始 500ms、上限 5000ms、抖动 0.25；重试状态码 `408, 429, 500–599`；尊重 `Retry-After`（上限 60s）；连接错误与超时也重试。[文档] [5][6]
  - Python SDK：`DEFAULT_TIMEOUT = 10.0` 秒（每次 HTTP 操作）；`RetryPolicy(max_retries=2, backoff_initial=0.5, backoff_max=5.0, timeout=30.0)`，`timeout` 为整个调用（含初始尝试与退避）的重试总预算。[文档] [7][22]
- 官方 cookbook 对较大文档显式把客户端超时调到 `120.0` 秒；13 个问题、约 5.4 万字符文章的一次请求实测约 0.24s（`jev-1.14.0`，缓存回放环境）。[文档] [23]
- 错误码：400（请求规则/超上下文）、401（key 无效）、402（余额耗尽）、413（>32 MiB）、415（压缩不支持）、422（字段校验失败）、429（限流）、529（过载）；429/529 建议指数退避重试。[文档] [4][16]
- 现有客户端 `JEV_REQUEST_TIMEOUT_MS = 5_000`、无重试；这是项目自选值，不是 API 限制。小 state 标签页分类通常够用，但 5s 低于官方 SDK 默认 10s，且在 529/网络抖动时没有重试。[推断]（依据 [5][6][7] 与 `src/agent/jev-api-client.ts:6-10,55-99`）

### 2.4 模型版本与阈值稳定性

- 现有客户端固定 `jev-1.13.0` 并严格校验响应 `model === 'jev-1.13.0'`。`jev-1.13.0` 仍受支持且与 1.14/1.16 同价、同上下文限制（1.13 无 Box 问题类型；分类只用 Noul/Choice/Score 不受影响）。[文档] [1][4]
- 官方建议生产环境固定版本号（pin），并在切换版本时用自有数据重新评估概率/置信度阈值；1.16 改进长上下文与抗注入，但概率分布会变。[文档] [1][19][20]

## 3. 一次请求能否对多个标签页/多项内容分类

### 3.1 官方契约

- “Each request evaluates **one state** against one or more questions. All questions see the same state and are evaluated independently.” [文档] [3]
- 没有批量端点，也没有 `states: [...]` 这种独立数组输入；`state` 为数组时仍是一个 state，所有问题都针对整个数组。[文档] [3][4][18]
- 问题可以在 `instructions` 中用点号+下标路径引用 `state` 的字段，例如 `` `ticket.messages[0].text` ``、`` `tabs[2].title` ``。[文档] [12]
- 官方多候选模式：
  - 结构化 instructions + 每个候选一个 question key（如 `same_as_record_18`），一个请求评估多个候选记录。[文档] [8]
  - `semantic_find` 在单请求中对 218 个行 id 用一个 Choice 排序，并配 companion Noul；文档注明 Choice 最多 255 个选项，超过则两阶段。[文档] [24]
  - `parallel_questions` 证明同一文档上 13 个问题合并成一个请求，答案与 13 次单问请求在噪声范围内一致，成本约为 1/12.2、串行耗时约为 1/11.8。[文档] [23]

### 3.2 对“多标签页”的可行做法与取舍

| 方案                                      | 请求粒度                                                                                                    | 优点                                                                                    | 代价/限制                                                                                                                                                         | 结论                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A. 每标签页一次请求                       | `state = { title, url, ... }`，`questions = 类别问题集合`                                                   | 每个标签页互不干扰，准确率最稳；失败隔离；单标签页 state 小，远低于 32k；易于并发与缓存 | 标签页数 = 请求数，受 RPS 与并发约束                                                                                                                              | **默认推荐** [推断，依据 [1][3][21]]                                                               |
| B. 多标签页合并进一个请求                 | `state = { tabs: [...] }`，为每个 `(tab, category)` 生成 question key，instructions 引用 `tabs[i].title` 等 | 单次 HTTP 往返；questions 并行；仍受单请求 64k / 单问题 32k 限制                        | 标签页越多 state 越大，无关/相似标签页互相干扰会拉低准确率；问题数 = 标签页数 × 类别数，问题 token 线性增长；任一字段超限整请求 400；错误定位与部分失败处理更复杂 | 仅在小批量（如 ≤5–10 个短标签页）且需要压 RPS 时考虑；必须分块并实测准确率 [推断，依据 [2][3][21]] |
| C. 用一个 Choice 跨标签页选“哪页属于类别” | 一个 Choice，选项为 tabs×categories                                                                         | 输出归一化概率                                                                          | Choice 只能选一个全局选项，无法给每个标签页各自分类；255 选项上限很快触顶；跨页竞争会扭曲概率                                                                     | **不推荐** [推断，依据 [9][12]]                                                                    |

**成本关键点**：Jev 按输入 token 计费，同一请求内 `state` 只计一次，但 questions 各自计 token。若每页都问同样多的类别问题，把 N 个标签页合并成一个请求（state 为全部标签页文本）与拆成 N 个请求的**总输入 token 基本相同**（每页 state 各算一次 + 每页问题各算一次），合并并不能省 token；它只省 HTTP 请求数/往返，代价是上下文上限与准确率风险。因此“合并多标签页”不是成本优化，主要是 RPS 受限时的权衡。[推断，依据 [1][14][23]；官方“state 只读一次”的节省发生在“同一 state 上问很多问题”，不是“多 state 合并”]

**单标签页内的类别问题应合并**：同一标签页上把全部候选类别问题放进一个请求，是官方明确推荐的模式：state 只付一次，问题并行，增加问题几乎不增加响应时间，只多付问题 token。[文档] [2][3][14]

## 4. noul 概率语义与多类别判定

### 4.1 Noul 语义

- `noul` 是“答案为 yes / 陈述为真”的概率，范围 0–1；接近 1 强 yes，接近 0 强 no，接近 0.5 不确定。它**不是程度刻度**，问“是否强”只判断命题，不表示强弱程度。[文档] [8][11]
- Noul **没有**独立 `confidence` 字段；若代码需要统一置信度，官方给出等价换算 `confidence = |2p - 1|`。[文档] [11]
- 官方建议起点：`YES = 0.7`、`NO = 0.3`；中间带（0.3–0.7）单独处理（人工复核/询问/跳过），不要硬归到 yes 或 no。阈值应按误判代价调整：错误 yes 代价高就提高阈值，漏掉 yes 代价高就降低阈值；避免只针对少量样例过拟合。[文档] [8][11]
- 写法建议：每个 Noul 只问一个 yes/no；高概率对应 yes；边界不清时用 `criteria.true` / `criteria.false` 描述；单条件、避免复合条件。[文档] [8]

### 4.2 多个 Noul 做多类别

- 同一请求中多个 Noul 相互独立，各自返回概率；**不做 softmax 归一化**，多个类别可以同时高于阈值（适合多标签/共存类别），也可能全部低于阈值（无类别适配）。[文档] [8][9]
- 取最高：若业务要求单标签，可在代码里取最大概率类别；但需注意“最大 Noul 概率”不等于“该类别正确的概率”（没有跨类别归一化）。需要更严格时同时检查：最高值 ≥ 阈值、最高与次高差值/比值、或中间带进复核。[推断，依据 [8][9][11][12]]
- 无适配判断：对 Noul 方案，所有类别都低于 NO 阈值即“无类别”；不需要额外 companion 问题。[文档] [13]

### 4.3 Choice 方案（单标签封闭类别集）

- 官方定位：答案是一个固定选项集合中的某一个时用 Choice（“which team handles a ticket, which category a product belongs to”）。`criteria` 为 `{选项名: 描述}`，选项名与描述都会发给模型；`maxProperties: 255`。响应含 `choice`（最高概率项）、`probabilities`（每项概率，和约为 1）、`confidence`（由最高概率与选项数计算）。[文档] [9][4][11]
- 判定建议：
  - 用**选中项概率** `probabilities[choice]` 做阈值（比 `confidence` 更直观，confidence 是 top probability 的单调变换）；官方示例阈值有 0.53 / 0.63 / 0.7 / 0.9，按风险设定。[文档] [11][12]
  - Choice 永远会选一个，即使没有任何类别适配；官方建议加一个 **companion Noul**（“是否属于任何候选类别？”）在同一请求中，先看 Noul：明确 no 就忽略 Choice；明确 yes 且 Choice 选中项概率高才采用；中间带复核。文档实测 companion Noul 通常优于 `other`/`none of the above` 选项（后者会与真实选项抢概率）。[文档] [13]
  - 选项顺序可能影响答案（官方 jaggedness 提到 Jev 倾向靠前选项），重要场景可重排验证。[文档] [21]
- 类别数超过 255：Choice 硬上限 255；官方方案是层级 Choice（逐层分类/beam search）或对候选集用 Noul/多请求。[文档] [9][24][25]
- 类别描述质量：选项名与描述都进模型；相似类别应写清“覆盖什么/不覆盖什么/示例”；`instructions` 与 `criteria` 要对齐，避免矛盾。[文档] [9][21]

### 4.4 对现有客户端契约的对照

- 现有实现：每个工具类别一个 Noul，`criteria.true` = 类别描述，`criteria.false` = 不需要该类别的描述；阈值 `JEV_POSITIVE_THRESHOLD = 0.8`、`JEV_NEGATIVE_THRESHOLD = 0.2`。[仓库代码] `src/agent/jev-api-client.ts:9-27`
- 该模式可直接扩展到“用户/设置定义的任意类别”：类别数无 API 数量上限（受 64k/32k token 约束），每个类别生成一个 Noul question 即可；但注意：
  - 它天然是**多标签**语义（每个类别独立判断），若标签页只允许一个主类别，需要上层再取最高/设 margin，或改用 Choice；
  - 现有 0.8/0.2 比官方建议起点 0.7/0.3 更保守，中间带更宽；对“快速分类”可考虑可配置阈值（0.7/0.3 起步，用自有样本调），并明确中间带行为（标为不确定/不归类）；
  - 类别描述是任意用户文本，必须保证非空、彼此可区分；类别过多时单请求 token 可能逼近 64k，需要分批或在客户端截断；
  - 类别 key 建议做稳定映射（用户可编辑类别名时，key 与展示名分离，避免非法/重复 key）。[推断，依据 [1][8][9][11][21]]

## 5. 费用、配额与速率限制

- 价格：**$0.042 / 百万输入 tokens**，输出 tokens 免费；`jev-1.16.0` 在 2026-12-31 23:59 UTC 前为 $0.021 / 百万输入 tokens（2027-01-01 UTC 起恢复标准价）。无每请求费、失败请求费、最低消费；所有账户同一标准方案。美国专用端点 1.1×。[文档] [14][15]
- 计费范围：一次请求的 `state` + 全部 `questions`（含 instructions/criteria）等输入 tokens；同一请求 `state` 只计一次。[文档] [1][14]
- 免费额度：官方 Help Center 明确“**We don't offer free or trial credits**”；新账户无免费额度。需在 console 预付费充值（Settings → Billing），余额耗尽请求返回 **402**。[文档] [15]
- 速率限制：默认每组织 **100k tokens/s（TPS）** 与 **80 requests/s（RPS）**；可在 console 查看当前值（限额可能调整）；超限返回 429，TypeSafe 过载返回 529；更高限额需小额预付费申请，受容量约束。[文档] [16][17]
- 成本量级估算（[推断]，按 $0.042/Mtok）：假设单标签页 state 约 500 tokens，20 个类别问题每个约 40 tokens，则单请求约 1,300 input tokens ≈ **$0.000055**；1,000 个标签页各一次请求 ≈ $0.055。标签页分类的 token 成本极低，瓶颈更可能是 RPS、延迟与准确率，而不是费用。
- 429/529 处理：按官方建议指数退避重试并尊重 `Retry-After`；官方 SDK 默认重试 2 次。现有客户端未实现重试，只把非 2xx 归为 `http` 失败。[文档] [4][5][7]；现有行为 [仓库代码] `src/agent/jev-api-client.ts:74`

## 6. 对「规格：Jev 标签页快速分类工具」的建议

1. **请求粒度：默认“每标签页一个请求，请求内包含该标签页的全部类别问题”。**
   - `state` 用结构化对象，只含分类所需字段（如 `{ title, url, host, description? }`），不发送整页正文；控制 state 在数百到数千 tokens。
   - 同一标签页的所有类别问题合并进一个请求：state 只付一次、问题并行、几乎不增延迟（官方推荐）。
   - 不要为多个标签页建批量请求作为默认路径；没有批量端点，合并多页不省 token，且带来上下文上限与准确率干扰。仅在 RPS 受限且标签页短小时，按 token 预算分块（每块少量标签页）并逐页生成带路径的问题，同时用样本验证准确率不下降。
   - 并发度建议保守（如 4–8 并发），遇到 429/529 指数退避；默认组织 80 RPS/100k TPS 对个人使用足够。[推断，依据 [1][2][3][16][21][23]]
2. **类别问题类型：**
   - 单标签、类别互斥且类别数 ≤ 255：优先 `choice`（一个 Choice 覆盖所有类别）+ 一个 companion Noul 判断“是否属于任一类别”；用 `probabilities[choice]` 阈值（如 0.7 起步，按风险调整）+ companion Noul 的 0.7/0.3 三段判定；不要依赖 `other` 选项兜底。
   - 多标签/类别可共存/类别动态且可能超过 255：每类别一个 `noul`（沿用现有客户端契约），所有类别放在同一请求；独立阈值（官方起点 0.7/0.3；现有 0.8/0.2 更保守，建议可配置）；中间带标记为“不确定”，不强行归类；单标签时上层取最高并检查 margin。
   - 类别描述进入 `criteria`，确保每个类别有清晰、互斥的边界说明；用户自定义类别需做空值/重复/长度清洗。
3. **阈值与不确定性：**
   - 区分“高置信归类”“中间带待复核/不确定”“明确不归类”三态，而不是二值硬切；阈值写进设置并可按风险调整。
   - 固定模型版本（现有 `jev-1.13.0` 或升级到 LTS `jev-1.16.0` 需评估），切换模型后必须用自有样本重标阈值；不要混用不同版本的阈值结论。
4. **超时与错误处理：**
   - 现有 5s 超时对小 state 可用，但低于官方 SDK 默认 10s；建议对分类请求允许 10s 左右超时，并对 429/529/网络错误做有限重试与退避；402（余额耗尽）不应重试，直接提示用户充值/检查配置；400（超上下文/请求规则）应作为配置或输入问题提示，不重试。
   - 请求失败按标签页隔离，单页失败不应阻塞其他页。
5. **隐私/数据：** 标签页标题、URL、摘要会发往远程 API（默认 `api.typesafe.ai`，可能按位置/负载路由；美国专用端点费率 1.1×）；需遵守仓库对 `resultSensitivity` / 远程 Provider 的既有约定，必要时只发送最小字段或允许用户关闭/本地回退。[推断，依据仓库约定与 [1][18]]

## 7. 未公开 / 需实测

- 服务端超时与排队上限：官方未公开。[未公开]
- 精确 tokenizer / 字符与 token 换算：官方未公开；上下文限制以 tokens 为准。[未公开]
- 大类别集（如 >100 个 Noul 或 >255 类别）在真实标签页数据上的准确率与延迟：无公开数据，需用自有样本实测。[需实测]
- 多标签页合并进一个 state 时，跨页干扰对准确率的影响程度：官方仅给出“无关内容降低准确性”的定性说明，需实测。[需实测]
- 新账户是否始终无免费额度、默认速率限制是否会调整：以 console 当前显示为准（Help Center 2026-12 核对为无免费额度、100k TPS/80 RPS）。[文档，可能变化] [15][17]

## 8. 来源

1. Models（模型、价格、上下文限制、长上下文、速率限制、别名）：https://docs.typesafe.ai/models.md
2. Primitives（问题数量无上限、多问题合并、按路径引用 state、Choice 255 选项）：https://docs.typesafe.ai/primitives.md
3. State（一个请求一个 state、string/object/array）：https://docs.typesafe.ai/concepts/state.md
4. API Reference / OpenAPI（`SystemOneRequest`、`questions` minProperties 1、Choice maxProperties 255、Score maxItems 10、错误码、32 MiB、嵌套 64）：https://docs.typesafe.ai/api/system-one.md 、https://api.typesafe.ai/openapi.json
5. Request rules and errors：https://docs.typesafe.ai/api/errors.md
6. JavaScript SDK / TypeSafeClientConfig / RetryPolicy / RequestOptions（默认 timeout 10000ms、maxRetries 2、退避 500–5000ms、重试状态码）：https://docs.typesafe.ai/sdk/javascript.md 、https://docs.typesafe.ai/sdk/javascript/api/interfaces/TypeSafeClientConfig.md 、https://docs.typesafe.ai/sdk/javascript/api/interfaces/RetryPolicy.md 、https://docs.typesafe.ai/sdk/javascript/api/interfaces/RequestOptions.md
7. Python SDK Retries / Constants（DEFAULT_TIMEOUT 10s、RetryPolicy timeout 30s）：https://docs.typesafe.ai/sdk/python/api/retries.md 、https://docs.typesafe.ai/sdk/python/api/constants.md
8. Noul（概率语义、阈值 0.7/0.3、无 confidence、多 Noul、结构化 instructions 多候选）：https://docs.typesafe.ai/primitives/noul.md
9. Choice（固定选项、probabilities/confidence、255 选项、companion Noul）：https://docs.typesafe.ai/primitives/choice.md
10. Classification using confidence（75 选项 Choice、confidence 0.9 分层、可靠至约 240 选项）：https://docs.typesafe.ai/cookbooks/classification_using_confidence.md
11. Confidence（Noul/Choice/Score 置信度公式与阈值建议）：https://docs.typesafe.ai/confidence.md
12. Routing by probability（用选中项概率设阈值、companion Noul、confidence 为何不额外用）：https://docs.typesafe.ai/patterns/probability-routing.md
13. Companion Noul（Choice 永远选一个、other 选项的缺陷）：https://docs.typesafe.ai/patterns/companion-noul.md
14. Pricing：https://typesafe.ai/pricing
15. Help Center — How much does Jev cost?（无免费额度、402、100k TPS/80 RPS、1.1×）：https://help.typesafe.ai/articles/5187202169-how-much-does-jev-cost
16. Help Center — What are the rate limits（TPS/RPS、429）：https://help.typesafe.ai/articles/8221043485-what-are-the-rate-limits-and-can-i-get-higher-ones
17. Help Center — Do you offer higher rate limits?（默认 100k TPS / 80 RPS）：https://help.typesafe.ai/articles/7646730650-do-you-offer-higher-rate-limits
18. Regional endpoints：https://docs.typesafe.ai/api/regional-endpoints.md
19. Model changelog（1.14/1.16 变化与阈值重评提示）：https://docs.typesafe.ai/changelog.md
20. Models / Listing models（`GET /v1/models`）：https://docs.typesafe.ai/api/list-models.md
21. Model jaggedness（大 state 无关细节降低准确性、Choice 选项顺序、字面理解）：https://docs.typesafe.ai/model-jaggedness.md
22. Python SDK Exceptions（RateLimitError 等）：https://docs.typesafe.ai/sdk/python/api/exceptions.md
23. Parallel questions cookbook（13 问题单请求、成本/耗时对比、客户端 timeout=120）：https://docs.typesafe.ai/cookbooks/parallel_questions.md
24. Line-by-line search cookbook（单请求 218 个候选行 Choice、255 选项上限）：https://docs.typesafe.ai/cookbooks/semantic_find.md
25. Hierarchical classification cookbook（深层分类与 beam search）：https://docs.typesafe.ai/cookbooks/hierarchical_classification.md
