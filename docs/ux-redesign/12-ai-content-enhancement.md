# E12：AI 内容增强

- 状态：待开发（可选增强）
- 优先级：P2（核心链路完成并有明确需求后再做）
- 所属阶段：Sprint 3 及之后
- 依赖：E8 的接口模型和稳定端点 ID；E4 的状态计算；E6 的文档预览与上传确认
- 对应产品目标：当接口名、字段或校验已经足够技术化时，用户可主动请 AI 补全中文说明、示例和字段业务含义，再把采纳的建议经过正常预览确认同步到 Apifox；默认完全不用 AI，不改变“本地监听与同步零模型 token”的边界。

## 1. 边界和原则

本项不是自动为每个接口生成文档，也不是让模型决定同步什么。没有用户点击“帮我补全”，插件不读取源码发给模型、不请求模型、不计费。监听、扫描、差异检测、生成 OpenAPI、上传与历史不经过模型；AI 不可用或超时不影响这些能力。不将 API Key、Apifox 远端响应或用户 API 请求示例发给模型；不自动保存模型建议，只有用户显式采纳才形成本地文档内容。

模型只对从本地源码推导出的接口契约提出“可审阅的文字与示例建议”，不能修改路径、方法、字段名、类型、必填、版本和上传目标；不能覆盖用户手写说明而不提示。所有模型输出是外部不可信文本，以数据解析，不执行其中命令或链接。生成内容是草稿，不能自动上传到 Apifox。

## 2. 用户操作闭环

1. 用户在 E8 接口详情或 E6 工作台主动点击“用 AI 补全说明”，先看到将发送的材料摘要：接口方法/路径、选中的字段结构、相关说明片段及大小。可展开逐项查看并取消字段；选择用途模板如“补全中文摘要与字段说明”“补充请求示例”。不默认选择完整项目。
2. 点击“开始生成”，前端调用插件 RPC aiSuggestPrepare/aiSuggestStart，传入当前 endpointId 和选择项，不传自由拼接的模型指令。宿主校验接口仍属于当前项目、大小在预算内，创建单独的草稿任务。浏览器关闭后建议是否继续由宿主决定；取消会停止下一次模型调用并丢弃未使用结果，已返回建议保留为待审阅直到用户清除。
3. 结果以并排/字段内联方式显示“原文”和“建议”。每个字段的建议说明可单独接受、拒绝或编辑；拒绝只是隐藏本稿，同一接口之后可重新生成，不写入永久忽略规则。
4. 用户点击“采纳所选”，宿主把被接受文本应用为本地文档增强层生成新的 OpenAPI 预览；不直接上传。接口进入E4的 modified（待确认）状态，后续走 E6/E7 正常确认。只接受说明变化而结构路径未变时仍标记文档内容变化并显示 diff。
5. 用户可随时撤销尚未上传的增强到上一次本地确认版本；若已经上传，撤销会生成新的待确认修改并通过正常发布恢复此前内容，绝不静默改远端。

## 3. 增强层与权威数据

不要把 AI 文本写进源码，也不要修改基准指纹或伪造成“已同步”。每个接口的已接受增强单独持久化，例如：

~~~json
{
  "version": 1,
  "scopeKey": "projectId+localRoot+branch",
  "endpoints": {
    "stable-endpoint-id": {
      "baseFingerprint": "scan-derived-contract-sha256",
      "fields": {
        "summary": "用户已接受的短摘要",
        "description": "用户已接受的详细说明",
        "response.200.properties.data.description": "用户已接受的字段说明"
      },
      "acceptedAt": "ISO-8601",
      "acceptedBy": "user",
      "sourceSuggestionId": "uuid"
    }
  }
}
~~~

- baseFingerprint 用来判断采纳文本对应的接口结构版本。若源码方法/路径/字段类型等结构变化导致 baseFingerprint 不再匹配，保留文本在“需复核”区，不自动应用到新结构或把说明挂到新字段；用户确认可迁移后再生成预览，无法对应的增强忽略并明确提示。
- 有效契约 = 静态扫描契约 + 匹配当前基础版本的已接受增强。静态基准仍只比较源码事实；E4 需同时纳入有效文档指纹与已同步文档，避免“扫描相同但增强已变化”被漏报。已接受增强的新变化就是 modified，不因内容是模型生成而跳过人工确认。
- 生成建议、拒绝建议、尚未采纳的草稿不进入有效契约、不计入待处理接口数量。建议文本含非控制字符，统一 Unicode/空白规范化，限制每字段长度和条目数；字段不在该接口时整项校验失败，不猜测写入。
- 若用户手改 PHP/doc 注释与服务端 description，增强与静态文本冲突时界面显示来源和当前原文，不静默覆盖。建议先以字段 description 的显式补充层呈现，是否替换或追加应有明确选择并保存在增强层。

## 4. 宿主模型能力与隐私

插件本身不保存模型 API Key，不直接访问任意模型 URL。通过 DSH 宿主提供的受支持模型调用能力或可选择的外部 provider 适配器获取，能力不可用或未获明确授权则入口禁用并解释原因，不绕过用户设置。具体宿主接口在开发时以已安装 DSH 版本核实，并用适配层隔离；本文不预设不存在的调用 API。

最小上下文原则：

- 仅当前选中接口的必要契约（method/path、相关参数/字段、已有说明、状态码）与少量本地源码定位片段；默认不发送整个仓库、其他接口、环境变量、.env、数据库连接、composer 凭据或 Git 历史。
- 读取源码片段前过滤明显敏感赋值（password、secret、token、api_key 等）并限制上下文窗口；注释可能包含密钥，需提供可检查预览和关闭项，无法安全脱敏的文件拒绝发送而非静默外传。
- 发送前由用户确认实际材料，外部 provider 的传输与数据保留条款由宿主/用户配置决定。日志只记操作 ID、字符数、耗时、结果状态，不记提示词和模型完整响应。
- 不把完整模型响应作为 markdown/html 渲染执行；只渲染转义后的纯文本，示例中 URL 不自动打开，避免提示注入窃取凭据或触发上传。

## 5. 结构化输出与校验

模型只返回约定的 JSON 建议，不直接写文件或调用工具。建议 schema 的稳定部分（实现时可映射到项目已有校验方式）：

~~~json
{
  "suggestionId": "uuid",
  "endpointId": "stable-id",
  "baseFingerprint": "sha256",
  "purpose": "summary-description|examples",
  "locale": "zh-CN",
  "summary": "建议摘要或省略",
  "description": "建议详细说明或省略",
  "fields": [
    { "pointer": "response.200.properties.data.name", "description": "建议说明", "confidence": "medium" }
  ],
  "examples": [
    { "direction": "response", "status": "200", "contentType": "application/json", "value": { "data": { "name": "示例" } } }
  ],
  "warnings": ["仅建议，需用户确认"],
  "model": "provider-model-id",
  "createdAt": "ISO-8601"
}
~~~

pointer 必须引用本条接口内已存在的字段，不能写任意 JSON Pointer 路径。schemaVersion、最大字段数、字符串长度、JSON 深度均有硬上限；多余未知字段忽略或拒绝，错误不把半截 JSON 当成可采纳建议。示例必须通过该接口已有 OpenAPI schema 的基本类型校验（必填与字段类型；不编造后端存在的数据），失败示例标为无效不能采纳为请求/响应契约。生成说明不改 schema 约束；如模型指出可能的校验缺口，只作为可点击的文本提示，由用户改代码后重新扫描，模型绝不改本地契约。

解析和校验由宿主完成，并产生本稿预览。建议按字段粒度接受；同字段多个建议后生成覆盖旧稿，不形成不明来源堆叠。

## 6. 调用预算、取消与缓存

- 首次点击时显示预计使用量：只计选中材料字符/估计 token 与最多一次调用次数；宿主返回实际上限则展示提供方的真实估算。用户可按摘要/说明/示例选择，默认只生成摘要和说明，不调用多种模型投票。
- 默认每接口每次最多 1 个请求，输出 token 上限由适配器设定（例如 800–1200，按材料规模调整），达到上限停止并保留已完整校验部分，未完成字段不采纳。单个建议任务超时 30–60 秒由配置决定，超时取消，不自动无限重试。
- 连续失败或限流采用用户可见的冷却和“重试”按钮，不后台刷调用；每日/会话配额可配置，只对 E12 生效，不用“剩余额度”暗示核心同步需要模型。宿主报告真实 token 用量或明确“无法统计”，不捏造精确数字。
- 取消先查任务是否仍运行，向适配器发取消信号并记录取消，忽略随后到达响应，不落地建议。并发限制例如同时一个生成任务，多接口请求排队但不能让用户误以为已开始；同一接口同选择项快速重复点击由幂等键合并为一次。
- 缓存可选：仅缓存成功解析且通过校验的建议，键包含 endpointId、baseFingerprint、所选字段、用途、locale、provider/model 版本与上下文摘要哈希。源码/契约变化后自然失效，不复用旧结构建议。提供清除 AI 建议缓存；不将建议缓存当作文档基准，不因缓存命中改变状态。因可能计费，默认仅在本次已付费任务结果上避免重复，跨接口的语义缓存需显式开启并提示隐私。
- provider 错误（未配置、额度、限流、网络、输出格式失败、取消）都只影响当前建议区域，展示人话原因；不把接口改成失败同步状态，不影响监听和已有增强内容。

## 7. 数据接口与模块建议

~~~text
aiCapability({ sessionId }) -> { available, providerLabel?, reasonCode? }
aiSuggestPrepare({ sessionId, scopeKey, endpointId, fields?, purpose }) ->
  { requestPreview, materialDigest, estimatedInputMax, options }
aiSuggestStart({ sessionId, scopeKey, endpointId, previewToken, idempotencyKey }) ->
  { jobId, state: "running"|"cached" }
aiSuggestGet({ sessionId, scopeKey, endpointId, jobId }) ->
  { state, suggestion?, error?, usage?: { inputTokens?, outputTokens?, costNote? } }
aiSuggestCancel({ sessionId, scopeKey, endpointId, jobId }) -> { state }
aiEnhanceApply({ sessionId, scopeKey, endpointId, suggestionId, accepted: [{ path, text?, example? }] }) ->
  { modified: true, preview, pendingCounts }
aiEnhanceRevert({ sessionId, scopeKey, endpointId, paths }) -> { modified: true, preview }
~~~

- requestPreview 绑定本次材料摘要和用户选择，Start 前重新核实 scope/权限/license，防止预览后被换绑或切换分支把源码发给错误任务上下文。previewToken 短期有效、不进入日志。
- 新增 lib/ai/{capability,context,provider,schema,suggestions,enhancements,service}.js 之类边界。provider 接口只接受规范化请求并产生原始文本+usage，schema 校验和文本落盘由本地服务完成。会话面板/工作台只发意图，不接触 provider 凭据。
- suggestions/{scopeHash}/{endpointId}/{suggestionId}.json 为草稿，enhancements/{scopeHash}.json 为已接受层；写入原子替换并单写者防竞态。若 Apply 时 baseFingerprint 已变化，拒绝并提示重新生成或复核，不把旧建议贴到新接口。
- E4 统一 projector 接收“静态契约 + 已接受增强”的有效契约及确认账本里的有效文档指纹；增强应用后产生 modified，发布成功后记录有效文档指纹为已同步。删除/换绑清理规则与 E1/E4 一致；草稿不跨目录复用。

## 8. 实现步骤

1. 与 E4/E8 对齐稳定 endpointId、field pointer、有效文档指纹的边界，先实现不调用模型的 enhancement store 与 projectModified 单测，证明手填增强也能进入 normal diff。
2. 验证当前 DSH 可用的模型能力并实现 capability adapter；没有能力时入口禁用，用 mock provider 实现结构化输出、错误和取消测试。
3. 实现材料最小化与 preview/digest/token；先支持用户选中的单个接口，不读取全项目。
4. 实现 schema 校验、字段级接受/拒绝、草稿与 enhancement store；再接 E6 预览和确认，不增加任何绕过确认的 AI 上传按钮。
5. 接入预算、并发、幂等、取消、超时及用量显示；在真实宿主可用时做一次受控调用，否则用 mock 标真模型未验证。
6. 完善无障碍与文案：清楚区分“建议/已采纳本地修改/已同步”，建议文本使用纯文本转义，键盘可逐字段接受。

## 9. 测试与验收

自动化：

- 不点击生成时无模型请求；监听扫描响应检测和发布链路测试中无模型依赖、无 token 增加。
- 输出非法 JSON、字段路径不存在、示例类型错误、超长文本、额外指令文本都按约定拒绝或仅展示安全纯文本，不写有效契约。
- 只接受选中字段后只有对应路径变化并进入 modified；拒绝不改变待处理数量；接受后 prepared 上传前仍需确认。
- 结构未变但说明被接受后有效指纹变化产生 modified；结构变化使 baseFingerprint 失效，旧增强不自动挂到新字段并标为复核；上传成功后新有效指纹才记 synced，撤销再产生正常修改。
- 上下文仅包含当前接口及选定字段，不包含环境变量/.env/凭据/其他接口或未授权项目；日志和磁盘草稿不含 API Key 与完整模型响应泄露。
- 取消后迟到响应不落地；同请求重复点击只调用一次；超时限流和 provider 不可用均显示可理解原因，核心状态与面板仍可用。
- token 预算和字符/时长上限有效，usage 未知时不显示伪造精确用量。

人工验收：

- 用户可从接口详情看到“用 AI 补全说明”，先看发送内容，再生成，逐字段接受或编辑；未接受前工作区的待处理数不变。
- 采纳后只出现一次 doc 变更预览，用户仍需手动确认才上传；已同步状态不提前改变。
- 不配置模型也可完整初始化、监听、同步；关闭 AI 区域不留下空壳按钮或报错。

## 10. 风险与非目标

- 模型建议可能不准确或编造，置信度不是正确保证；必须保留来源、差异和用户确认，不把建议描述成经过验证的业务事实。
- 源码注释也可能泄露敏感信息，任何发送范围扩展都必须重新取得明确同意。外部 provider 的数据处理政策由宿主/用户决定，本设计不承诺服务商零留存。
- 成本与延迟不可预测，预算硬上限和随时取消是上线门槛；不为了演示自动批量生成全项目。
- 本项不做模型训练、自动写代码/改校验、自动发布、语义搜索或跨项目知识库；也不以 AI 替代结构化扫描的可靠性。
