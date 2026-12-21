# E4：统一接口状态和统计

- 范围：八种同步状态及独立本地变化。真实宿主与 Apifox 联调待验证。
- 优先级：P0
- 所属阶段：Sprint 1，最先实施
- 依赖：无
- 被依赖：E1、E2、E3、E5、E6、E7、E8、E9、E11、E12
- 对应产品目标：用户看到一个数字就知道有多少事要做；面板、工作台、工具和同步确认对同一接口给出同一种状态，不重不漏。

## 实现与升级说明

统一计算入口为 [project](../../lib/endpoint-state/projector.js)。同一作用域的工作台按扫描快照和账本版本复用视图。`counts` 是全局统计，`changeList.total` 是当前筛选匹配数，`allCount` 是含待确认、不含忽略的变更路径数。`diff.summary.total` 随 `includeUncertain` 变化。

首次成功上传冻结 `meta.initialIds`，`meta.hasPublished` 在最后一个已确认接口删除后仍保留。旧 v2 缺少发布标记时参考实际上传记录。旧远端观测没有核实证据时，不凭相同路径或指纹判为内容已核实。遇到不支持的基线版本时保留原文件，不能将旧 `synced` 当成真实上传确认。

工具和会话状态统一读取 `counts.total`、`counts.unpublished`、`counts.pending` 等计数。基线摘要使用 `baseline.counts`。监听工具通过 `dailyChanges` 返回有限的日常变更 ID。同步工具的 `failedCount` 仅表示本次失败数。

PHP 适配器沿用规范化方法和路径作为对外 ID。重复注册同一方法和路径时，按一个有歧义的目标展示，禁止提交。源码位置和普通代码注释不影响契约指纹，进入 OpenAPI 的摘要和字段说明仍参与比较。

### 本地变化不是第九种同步状态

[本地观测服务](../../lib/local-changes/service.js) 回答「自开始跟踪以来，哪些本地改动还没处理？」；同步投影回答「哪些路径需要发布、核对或执行其他同步操作？」。同一接口可以同时是 `unpublished` 和 `localModified`，也可能只剩本地移除记录，当前没有对应同步行（`syncState: none`）。

- **起点。** 同一实际目录、项目身份（含 Git 分支及 Apifox 项目、分支、模块和目录）、扫描范围共享一份 `local-observations` 记录。首次完整稳定扫描静默记录可识别接口，含待确认项。旧基线没有本地记录时从此刻开始，不追溯；列表显示 `startedAt`。重启或切回原范围后继续比较。
- **比较。** [比较器](../../lib/local-changes/compare.js) 区分 `localAdded / localModified / localRemoved / reviewRequired`。连续编辑 A→B→C 展示 A→C，恢复 A 后撤销净变化。参数、请求体、响应按区保留可信版本；有疑问的变化只报「需核对」，仍展示可信差异。未知不算删除，只有同范围完整扫描才能确认本地消失。
- **查询。** [工具](../../lib/tools.js) `apifox_docs_local_changes` 默认 `list`，续页传 `offset: nextOffset` 和 `expectedVersion`（列表版本）；`detail` 和 `dismiss` 使用条目 `id` 与 `version`。列表和详情只读，不推进观测。详情区分本地上次可信版本与远端最近确认版本，不能互相替代。
- **处理。** 打开有效通知只标记已读。`dismiss` 仅关闭当前本地版本，既不全局忽略，也不写同步确认。过期操作需重新读取；成功上传匹配的版本可清除对应待办，预览、失败、旧版本成功或仅观察到远端路径都不能清除新变化。本地移除不授权远端删除。
- **升级和故障。** [独立存储](../../lib/local-changes/store.js) 不修改同步账本。解析器语义升级后重建可比数据，旧待办仅保留摘要（`LOCAL_UPGRADED`）。扫描不完整（`LOCAL_INCOMPLETE`）保留上次结果；读写失败（`LOCAL_STORAGE`）检查空间和权限，单份记录超过 32 MiB（`LOCAL_LIMIT`）缩小扫描范围。这三种故障下不处理旧记录；修复后重扫，不按空记录推断全量新增。

## 1. 原始问题

原先由 lib/ledger.js、lib/diff.js、lib/auto/service.js 和 lib/watch-tools.js 各自解释统计，至少存在两类已复现问题：

1. summarize 只遍历当前扫描到的接口。本地删除一个接口后 current 为空，endpoints、observed、synced、pending 都为 0，但 diff 的 summary.removed 是 1，待处理被漏报。
2. unconfirmed 接口同时被计入 pending 和 publishable，初始状态与 watch 事件的 pending 定义不同；新增一个接口可能出现两个“待处理”字段互相矛盾。

根因是状态不是从唯一事实来源推导，而是多个地方按各自路径计算。只修一个 if 会继续在不同入口产生分歧，必须一次性统一模型并移除重复计数。

## 2. 目标与非目标

目标：

- 同步投影中每个方法与路径组合只有一个主状态。方法计数满足总和守恒；面板按路径去重，不能把各分类直接相加。
- 已删除但还需用户决定的接口仍属于总集合，直到被忽略或完成移除确认。
- 首次发布、日常变更、忽略、失败、不确定使用同一套定义，供所有 RPC 和界面消费。
- 旧字段如 pending、publishable、observed 若短暂保留，只能是由新模型派生的只读别名，不能独立计算。

非目标：

- 不改变远端删除确认和删除安全规则；只统一展示和计算。
- 不在本项里实现快捷同步或分页界面，它们依赖本项输出。
- 不把 uncertain 自动当作安全同步项。

## 3. 同步投影的三个事实来源

模型必须明确区分三类持久事实，避免自动初始化把“刚扫描”误当“已上传”：

- 同步基线观测：初始化时保存确定接口的契约、身份、指纹和源位置。它不等于包含待确认项的独立本地观测。
- 确认账本：区分真实上传、远端观测和删除事实。远端路径存在可用于防重复上传；核实内容需要匹配方法、路径及可比契约。仅有远端观测不授予删除权限。
- 用户决定与尝试记录：忽略 fingerprint、忽略原因；每次发布/删除尝试的 requestId、计划版本、目标、结果、错误。失败不写确认成功。

首次扫描只生成观测，不作为已上传的证据。

## 4. 稳定接口身份

在作用域内以规范化的 `METHOD + path` 识别接口。相同方法和路径重复注册时视为歧义，不靠源码行号或数组下标拆分。

接口 ID 不依赖源文件行号，因为改一行代码不应被当成删除再新增。远端确认需要匹配当前 identity；如果无法唯一匹配，进入 uncertain/conflict，不得猜测远端 ID。

当前扫描中没有、但仍需处理的已确认移除项也参与统计。未发布路径即使从同步投影消失，仍可能出现在独立的本地变化列表。

## 5. 主状态及优先级

主状态集合固定为八类：unpublished、synced、added、modified、removed、failed、ignored、uncertain。每项另带 underlyingKind（none、added、modified、removed）供失败或忽略后恢复时使用。

主要判定规则（以[投影器](../../lib/endpoint-state/projector.js)中的路径归并和校验为准）：

1. uncertain：扫描不完整、路由歧义、目标身份或远端匹配无法确认。
2. ignored：当前 fingerprint（或 removed 状态对应已确认指纹）在有效忽略集合内，且用户未解除。
3. failed：当前版本尝试失败，或原操作结果仍待核实。后者不能只靠修改源码解除。
4. synced：已有确认且版本一致，或有核实一致的远端观测。仅路径匹配不能证明另一方法的契约一致。
5. modified：存在成功确认且本地存在，当前有效 fingerprint 与确认不同。
6. removed：存在真实上传确认，同范围完整扫描已无该路径，并且尚未确认删除或忽略。
7. added：首次成功上传后新出现的路径，或确认远端已缺失而本地仍存在的接口。
8. unpublished：从未成功确认，且属于首次初始观测集合，等待用户首次选择并发布。

首次上传前，新建的可发布接口仍属于首次发布。首次成功上传时冻结初始集合；即使只上传一部分，剩余初始路径仍为待首次发布，不算日常新增。

有效 fingerprint 包含接口方法、路径、参数、请求体、响应结构等会影响文档的契约字段，不包含文件路径、行号、普通代码注释、修改时间和仅排版变化。E12 用户接受的 AI 说明进入有效文档后必须生成新的有效 fingerprint，并走 modified 流程。

<a name="metrics"></a>

## 6. 计数公式与不变量

`operationCounts` 按投影中的方法和路径组合统计；八种主状态互斥，满足以下公式：

~~~text
total = unpublished + synced + added + modified + removed + failed + ignored + uncertain
pending = unpublished + added + modified + removed + failed
changed = added + modified + removed + failed
actionable = pending
safe = 满足安全条件的 added 或 modified 数量
~~~
- `counts` 和工作台按路径统计。对每个状态或状态集合先取路径并集，再计数。`total` 含已忽略及仍需处理的移除项；同一路径可能出现在不同方法对应的多个筛选里。
- `changed` 是日常新增、修改、移除与失败的路径并集；`pending` 再并入待首次发布路径，不含单纯的已同步、已忽略、待确认。`failed` 不重复计入原类型。
- `safe` 是同步候选，不表示自动发布。远端缺失或原记录未核实不默认选中；工作台还要校验实际可同步性。
- `localChanges.total` 按未处理本地路径去重，`operations` 按方法与路径计数。列表按操作分页，不能把行数当路径数。
- [通知](./03-change-notifications.md)的 `pending` 保持同步口径，`localPending` 对应本地路径数，`badgeCount` 是两份待办的路径并集。未读只影响提示，不参与计数。

## 7. 服务接口与实现步骤

[同步投影器](../../lib/endpoint-state/projector.js) 从 `baseline` 读取确认、忽略与尝试记录：

~~~text
project({ baseline, currentScan, completeness = true })
  -> { items, counts, operationCounts, byId, canRetryUpload }

classify(item, facts) -> { state, underlyingKind, reasonCode, fingerprint }
~~~

服务层设计约束：

- [工作台视图](../../lib/changes/view.js) 复用同步投影，分页 API 不另算全局统计。
- [列表筛选](../../lib/changes/catalog.js) 只影响返回行，不影响顶部 `counts`。
- change/auto/watch 状态派生：只读 counts，禁止修补数字。
- 诊断时可用独立算法核对结果，生产环境只保留一份同步投影。

实现步骤：

1. 为状态分类写纯函数与真值表测试，先覆盖八类互斥和 underlyingKind 保留。
2. 实现 project。输入 currentScan 完整度不足时，只把确实受影响的项标 uncertain，不能把未扫描到的接口全部当 removed。
3. 接入 baseline/confirmations/ignores/attempts 存储读取，所有服务只调用 projector。
4. 删除初始扫描写 synced 的路径，修复 summarize 漏掉 removed 的问题；保留旧返回字段时改写为派生别名。
5. 替换自动初始化、监听、变更列表、发布计划的数量来源；在发布前用 plan 固定条目和 fingerprint，确认后用同一 projection 重算。
6. 更新工具输出、面板文案和测试快照。用隔离副本检查兼容读取，遇到不支持的基线版本时保留文件、提示用户。

## 8. 一致性与验收

关键场景：

- 本地删除唯一一条已确认上传的接口：total 仍为 1，removed=1，pending=1，变更列表可见，不会因为 current 为空而归零。
- 首次扫描 10 个接口：unpublished=10、pending=10、synced=0；确认上传 4 个后为 synced=4、unpublished=6，总数仍 10。
- 再新增 1 个：added=1、unpublished=6、synced=4；只把 added 计入 changed=1。
- 修改一个 synced：modified=1、changed=1、pending=1，safe 包含它。
- 上传失败：该项变为 failed=1，原 modified/added 不再计数；重试成功回到 synced。
- 忽略一个 modified：ignored=1，pending 减少 1；解除后按当前指纹与确认重新成为 modified。
- 扫描不完整：不得把没扫描到的接口标 removed；受影响项为 uncertain，其余保留可靠状态。
- 同一路径 GET、POST 均有本地变化，`operations=2`、本地路径数为 1。若该路径还在日常修改中且无其他待办，`pending=1`、`localPending=1`、`badgeCount=1`。
- 仅有新出现的需核对接口时，`pending=0`、`localPending=1`、`badgeCount=1`。
- 各入口按同一单位核对公式；列表筛选和分页不改变全局计数。

测试要包含属性测试：随机生成接口事实后用独立 oracle 校验分类和计数；同时回归旧的 summarize removed 漏计和 pending/publishable 重复计两个具体缺陷。

## 9. 与后续事项的契约

E5 展示 pending 和 changed，不自己计算；E6 列表使用本项 items，选择只存稳定接口 ID 与 fingerprint；E7 默认勾选使用 safe，removed 单独确认；E8 的全部接口过滤作用于同一投影；E9 的增量扫描必须产出与全量扫描相同的观测快照，否则本项输入不正确。

风险是状态含义变化会影响所有界面，因此本项应先合入并跑完回归，再在其上开发其他 E 项；不要多份实现并行存在超过一个迭代。
