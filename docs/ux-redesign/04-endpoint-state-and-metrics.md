# E4：统一接口状态和统计

- 已完成源码实现和自动化回归，待真实宿主与 Apifox 联调。
- 优先级：P0
- 所属阶段：Sprint 1，最先实施
- 依赖：无
- 被依赖：E1、E2、E3、E5、E6、E7、E8、E9、E11、E12
- 对应产品目标：用户看到一个数字就知道有多少事要做；面板、工作台、工具和同步确认对同一接口给出同一种状态，不重不漏。

## 实现与升级说明

统一计算入口为 [project](../../lib/endpoint-state/projector.js)。同一作用域的工作台按扫描快照和账本版本复用视图。`counts` 是全局统计，`changeList.total` 是当前筛选匹配数，`allCount` 是含待确认、不含忽略的变更列表行数。`diff.summary.total` 随 `includeUncertain` 变化。

首次成功上传冻结 `meta.initialIds`，`meta.hasPublished` 在最后一个已确认接口删除后仍保留。旧 v2 缺少这些字段时，使用已有观测 ID 与实际确认记录。开发版 v1 按空处理，仅成功建库后替换，不迁移旧 `synced`。

工具兼容字段 `endpoints` 对应 `counts.total`，`observed` 和 `publishable` 均对应 `counts.unpublished`，不能再与 `pending` 相加。监听工具通过 `dailyChanges` 返回有限的日常变更 ID，`pendingCount` 包含待首次发布。同步工具用 `failedCount` 表示本次失败数，`counts.pending` 表示整个项目的待处理数。

PHP 适配器沿用规范化方法和路径作为对外 ID。重复注册同一方法和路径时，按一个有歧义的目标展示，禁止提交。源码位置和普通代码注释不影响契约指纹，进入 OpenAPI 的摘要和字段说明仍参与比较。

## 1. 当前问题

当前由 lib/ledger.js、lib/diff.js、lib/auto/service.js 和 lib/watch-tools.js 各自解释统计，至少存在两类已复现问题：

1. summarize 只遍历当前扫描到的接口。本地删除一个接口后 current 为空，endpoints、observed、synced、pending 都为 0，但 diff 的 summary.removed 是 1，待处理被漏报。
2. unconfirmed 接口同时被计入 pending 和 publishable，初始状态与 watch 事件的 pending 定义不同；新增一个接口可能出现两个“待处理”字段互相矛盾。

根因是状态不是从唯一事实来源推导，而是多个地方按各自路径计算。只修一个 if 会继续在不同入口产生分歧，必须一次性统一模型并移除重复计数。

## 2. 目标与非目标

目标：

- 每个作用域中的每个接口有且只有一个主状态；计数是对这些接口的分组，满足总和守恒。
- 已删除但还需用户决定的接口仍属于总集合，直到被忽略或完成移除确认。
- 首次发布、日常变更、忽略、失败、不确定使用同一套定义，供所有 RPC 和界面消费。
- 旧字段如 pending、publishable、observed 若短暂保留，只能是由新模型派生的只读别名，不能独立计算。

非目标：

- 不改变远端删除确认和删除安全规则；只统一展示和计算。
- 不在本项里实现快捷同步或分页界面，它们依赖本项输出。
- 不把 uncertain 自动当作安全同步项。

## 3. 三个事实来源

模型必须明确区分三类持久事实，避免自动初始化把“刚扫描”误当“已上传”：

- 观测快照：最近一次完整且稳定的本地扫描结果，包含当前接口 contract、身份、指纹和源位置。仅由成功扫描替换。
- 确认账本：每个接口最近一次确认上传成功的指纹与时间、目标分支/项目信息，以及删除确认。只有成功返回并校验后的同步或明确删除操作才能更新。
- 用户决定与尝试记录：忽略 fingerprint、忽略原因；每次发布/删除尝试的 requestId、计划版本、目标、结果、错误。失败不写确认成功。

旧版把初始扫描接口直接标 synced 的逻辑必须删除。首次扫描只生成观测，确认只能来自真实上传成功。

## 4. 稳定接口身份

同一接口跨扫描的匹配优先使用规范化路由身份：方法 + 规范化路径 + 作用域内稳定的 controller 标识。路径参数统一占位符；方法大写；去除末尾斜杠但保留根路径。存在同级重复路由时加入 controller action 作为区分，不能按数组下标匹配。

接口 ID 不依赖源文件行号，因为改一行代码不应被当成删除再新增。远端确认需要匹配当前 identity；如果无法唯一匹配，进入 uncertain/conflict，不得猜测远端 ID。

当前扫描中没有、但确认账本或忽略记录中存在的接口也参与结果集合，这样本地删除不会从统计里消失。其身份来自账本中保存的路由身份与源位置摘要。

## 5. 主状态及优先级

主状态集合固定为八类：unpublished、synced、added、modified、removed、failed、ignored、uncertain。每项另带 underlyingKind（none、added、modified、removed）供失败或忽略后恢复时使用。

判定顺序（从上到下第一个命中即为主状态）：

1. uncertain：扫描不完整、路由歧义、目标身份或远端匹配无法确认。
2. ignored：当前 fingerprint（或 removed 状态对应已确认指纹）在有效忽略集合内，且用户未解除。
3. failed：该接口当前目标 fingerprint 有最近一次失败尝试且用户未改动或重新确认。保留 underlyingKind 说明它原本是新增、修改还是移除。
4. synced：存在成功确认，确认指纹等于当前有效 fingerprint，本地存在接口。
5. modified：存在成功确认且本地存在，当前有效 fingerprint 与确认不同。
6. removed：存在成功确认，本次完整扫描已无此接口，并且尚未确认删除或忽略。
7. added：从未成功确认，且该接口不属于首次初始观测集合（已有确认历史后新出现的本地接口）。
8. unpublished：从未成功确认，且属于首次初始观测集合，等待用户首次选择并发布。

“首次初始观测集合”由 baseline.meta.initialized 时的 endpoints 记录判定，不等同于“现在未确认”。这样首次只发布一半后，剩余初始接口仍然是待首次发布，不会被显示成新增；首次发布前新建的接口也仍属于未发布的初始工作。

有效 fingerprint 包含接口方法、路径、参数、请求体、响应结构等会影响文档的契约字段，不包含文件路径、行号、注释、修改时间和仅排版变化。E12 用户接受的 AI 说明进入有效文档后必须生成新的有效 fingerprint，并走 modified 流程。

## 6. 计数公式与不变量

作用域投影包含当前扫描的全部接口、账本中尚未处理完的 removed 项，以及因扫描不完整而无法判定的 uncertain 项；同一接口只出现一次。

~~~text
total = unpublished + synced + added + modified + removed + failed + ignored + uncertain
pending = unpublished + added + modified + removed + failed
changed = added + modified + removed + failed
actionable = pending
safe = added + modified
~~~
- total 是所有被跟踪接口数，包含 ignored，不能只统计当前本地文件。
- pending 是用户还需要处理的唯一数量，不包含 synced、ignored、uncertain。failed 已经占用原 underlyingKind 的一个名额，不能再算进 modified 或 added。
- safe 只供 E7 默认勾选和摘要使用，不表示自动发布。removed 默认不进入安全批量勾选。
- 如果产品以后需要“含不确定的总数”，新增字段 uncertainTotal 或显示“另有 N 项待确认”，不能修改总状态导致一次接口出现在两个分组。
- 所有计数字段为整数且不小于零。删除旧的定义模糊字段；为过渡保留的字段必须由 projector 函数填充并标记 deprecated，测试其恒等于新公式。

## 7. 服务接口与实现步骤

新增 lib/endpoint-state/projector.js 作为唯一投影器：

~~~text
project({ baseline, confirms, ignores, attempts, currentScan, completeness })
  -> { items, counts, byId }

classify(item, facts) -> { state, underlyingKind, reasonCode, fingerprint }
~~~

服务层提供：

- getWorkspaceProjection(scopeKey, revision)：返回 items 和 counts；分页 API 消费同一 projection，不允许自己重算。
- listEndpoints({ scopeKey, filter, cursor, limit })：过滤只影响返回行，不影响顶部 counts。
- change/auto/watch 状态派生：只读 counts，禁止修补数字。
- 诊断接口：compareProjection(shadow) 用于测试旧实现差异；生产只保留一份结果。

实现步骤：

1. 为状态分类写纯函数与真值表测试，先覆盖八类互斥和 underlyingKind 保留。
2. 实现 project。输入 currentScan 完整度不足时，只把确实受影响的项标 uncertain，不能把未扫描到的接口全部当 removed。
3. 接入 baseline/confirmations/ignores/attempts 存储读取，所有服务只调用 projector。
4. 删除初始扫描写 synced 的路径，修复 summarize 漏掉 removed 的问题；保留旧返回字段时改写为派生别名。
5. 替换自动初始化、监听、变更列表、发布计划的数量来源；在发布前用 plan 固定条目和 fingerprint，确认后用同一 projection 重算。
6. 更新工具输出、面板文案和测试快照，编写迁移说明：开发期旧基准按空处理并重建，不将旧 synced 猜测转换成新确认。

## 8. 一致性与验收

关键场景：

- 本地删除唯一接口：total 仍为 1，removed=1，pending=1，变更列表可见，不会因为 current 为空而归零。
- 首次扫描 10 个接口：unpublished=10、pending=10、synced=0；确认上传 4 个后为 synced=4、unpublished=6，总数仍 10。
- 再新增 1 个：added=1、unpublished=6、synced=4；只把 added 计入 changed=1。
- 修改一个 synced：modified=1、changed=1、pending=1，safe 包含它。
- 上传失败：该项变为 failed=1，原 modified/added 不再计数；重试成功回到 synced。
- 忽略一个 modified：ignored=1，pending 减少 1；解除后按当前指纹与确认重新成为 modified。
- 扫描不完整：不得把没扫描到的接口标 removed；受影响项为 uncertain，其余保留可靠状态。
- 任一 API 返回的 counts 必须满足公式和总和；列表筛选、分页、刷新、监听事件、工作台和工具输出取值一致。

测试要包含属性测试：随机生成接口事实后用独立 oracle 校验分类和计数；同时回归旧的 summarize removed 漏计和 pending/publishable 重复计两个具体缺陷。

## 9. 与后续事项的契约

E5 展示 pending 和 changed，不自己计算；E6 列表使用本项 items，选择只存稳定接口 ID 与 fingerprint；E7 默认勾选使用 safe，removed 单独确认；E8 的全部接口过滤作用于同一投影；E9 的增量扫描必须产出与全量扫描相同的观测快照，否则本项输入不正确。

风险是状态含义变化会影响所有界面，因此本项应先合入并跑完回归，再在其上开发其他 E 项；不要多份实现并行存在超过一个迭代。
