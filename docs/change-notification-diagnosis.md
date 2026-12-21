# 接口改了，为什么没有更新提醒？

> 2026-12-21 · dsh-apifox-docs 0.1.0 · Webman 实例排查。本文记录当时的行为，最后两节是改进建议和验收标准，不代表已实现。

**结论：文件监听正常，5 个 GET 接口都被扫描到了，但没有一个进入日常变更提醒。** 其中 1 个接口的参数已正确识别，仍属「待首次发布」；另外 4 个接口的校验规则未能静态解析，归入「待确认」。这两类状态都不会触发新的未读点或桌面通知。

## 一、现场证据

项目 `lonsdor-center`，Git 分支 `hotfix/起亚数据导出`。以下是排查时的本地快照，不代表 Apifox 远端文档现状。

| 检查项 | 观测结果 |
| --- | --- |
| 监听与扫描 | `watching`，最近一次文件事件触发的扫描于 13:40:35（北京时间）完成，`failureCount=0`，`lastError=null` |
| 本地基线 | 已存在，`meta.hasPublished=false`，`confirmations` 为空 |
| 按路径统计 | 共 955 条：待首次发布 534、待确认 421；已同步、新增、修改、移除、失败均为 0 |
| 通知能力 | `capability=badge`，`lastDeliveryResult=badge`，`lastFailureCode=null` |

### 五个接口的实际结果

下表按业务代码的大小写展示路径。该次扫描报告中的路径已转为小写，查报告时应同时核对 HTTP 方法和控制器位置。

| GET 路径 | 结果 | 证据 |
| --- | --- | --- |
| `/apps/vehicleKey/list` | 待首次发布 | 基线仅有 `ecu_pn`、`page`、`page_size`。本次扫描正确识别全部 9 个参数，且该路径属于初始清单。 |
| `/apps/log/tirePressureActivationProgramRecordList` | 待确认 | 接口指纹已变化，但提示「验证规则无法静态读取」，参数列表为空。 |
| `/apps/vehicleConfig/list` | 待确认 | 接口指纹已变化，校验规则同样未能解析，参数列表为空。 |
| `/apps/log/exportTirePressureActivationProgramRecord` | 待确认 | 新路径；校验规则未解析，另提示控制器第 42 行的返回格式无法自动识别。 |
| `/apps/vehicleConfig/export` | 待确认 | 新路径；校验规则未解析，另提示控制器第 41 行的返回格式无法自动识别。 |

钥匙列表新增的 6 个参数为 `vin`、`key_pn`、`key_type`、`key_software_id`、`remote_button_functions`、`status`。这说明即使参数解析完全成功，也不一定有日常变更提醒。

## 二、变化在哪一步被排除

### 1. 本地有旧版本，不等于远端已确认

插件区分「本地曾扫描到」和「已有同步或远端核对的确认记录」。本例中，钥匙列表虽有旧指纹，但没有确认记录，且在初始清单中。因此它仍为 `unpublished`，而不是 `modified`。日常差异工具也会过滤掉 `unpublished`；即使传 `includeUncertain: true`，仍需用完整扫描报告查看该接口。

依据：[状态判定](../lib/endpoint-state/projector.js#L15-L33)、[初始清单与待确认判定](../lib/endpoint-state/projector.js#L127-L143)、[日常差异过滤](../lib/diff.js#L236)。

### 2. 复用 PHP 校验规则时，静态解析丢失了参数

两个列表与各自的导出共用筛选规则。以下是车辆配置控制器的简化示例：

```php
// 列表：分页字段加公共规则。
$input = v::input($request->get(), [
    'page' => v::intVal()->positive()->setName('page'),
    'page_size' => v::intVal()->between(1, 100)->setName('page_size'),
] + self::filterRules());

// 导出：直接使用公共规则。
$filters = v::input($request->get(), self::filterRules());
return VehicleConfigService::export($filters);
```

当前 [readRespectInput](../lib/adapters/php/validation.js#L370-L379) 要求第二个参数经解析后为数组节点。这两种写法在本例中均未满足条件，解析器直接返回空参数列表，连内联的分页字段也未保留。两个导出还通过 Service 返回 XLSX 下载响应，扫描器未确定其响应格式。**空参数列表是解析失败，不是接口删除了参数。**

### 3. 角标、未读点与桌面通知不是同一件事

[通知协调器](../lib/notifications/coordinator.js#L5-L12) 只从 `added`、`modified`、`removed`、`failed` 生成通知签名。`unpublished` 可计入角标总数，但不会产生新的日常提醒；`uncertain` 也不会。此次没有符合条件的变化，所以即使桌面通知可用，也不会为这 5 个接口弹窗。

现场的 `badge` 只说明当时可用的是角标，不能单凭它断定用户关闭了开关或拒绝了系统授权。权限、客户端连接、会话标题栏和冷却时间仅在已有可提醒变化时才值得继续排查。参见 [通知说明](../README.md#L155-L163)。

## 三、如何复查和处理

1. 用 `apifox_docs_status({})` 和 `apifox_docs_watch({action: "status"})` 检查项目根目录、分支、监听状态、最近扫描时间和错误。先确认扫描结果未过期。
2. 用 `apifox_docs_scan({full: true})` 在完整报告中按方法、路径查找目标接口，核对 `params`、`confidence` 和 `notes`。不要只看截断的摘要。
3. 用 `apifox_docs_baseline({action: "show"})` 核对基线。已有基线时执行 `apifox_docs_diff({includeUncertain: true})`，查看 `kind`、`reasons`、新旧指纹。没有基线时，首次完整差异扫描会初始化本地基线。
4. 在会话面板查看「待首次发布」，在变更工作台筛选「待确认」。如果远端已有接口，先点「立即检查」核对项目、分支、模块和已有文档，**不要为了触发提醒而重置基线或全量上传**。参数缺失时先核实接口定义，避免把空参数当作真实契约发布。
5. 若确有新增或修改却没有弹窗，再到「设置 → Apifox 文档 → 变更提醒」检查「有新变化时提醒我」、系统授权和客户端连接状态。详见 [首次上传与日常变更](../README.md#L43-L69)。

## 四、改进建议（未实施）

- **分开记录本地变化与远端同步状态。** 首次完整扫描只建立本地快照；后续保存时比较上次可信快照，提示「本地接口已变化」，不把未发布接口标记为已同步，也不赋予删除权限。
- **解析公共校验规则。** 优先支持同一控制器内无参、静态返回字面量数组的方法和 PHP 数组 `+`，重复键遵循左侧优先。限制递归深度并检测循环，不执行 PHP。无法完整解析时保留已知字段和诊断，不推断缺失字段已删除。
- **让新增的待确认项可见。** 对首次出现或从可识别变成不可识别的接口，提示「需人工核对」，不纳入自动勾选。对下载响应，只有在能确定文件类型时才生成二进制响应说明，否则保留待确认原因。
- **避免重复或批量骚扰。** 不将全部 `unpublished` 和 `uncertain` 直接加入现有通知集合。按项目、分支、远端目标、方法、路径及变化指纹去重，沿用已有多会话合并和冷却机制。

## 五、建议验收用例

| 场景 | 预期结果 |
| --- | --- |
| 首次绑定已有大量接口的项目 | 建立本地快照，不为存量接口逐个提醒，不自动上传。 |
| 未首次发布，修改钥匙列表增加 6 个参数 | 显示一次本地契约变更，列出 6 个新增字段；远端状态仍是待首次发布。 |
| 两个列表使用数组 `+`，两个导出直接调用公共规则方法 | 列表保留分页字段；导出不带分页字段。每组列表与导出的筛选字段一致，包含 `start_time`、`end_time`。 |
| 修改公共规则而不修改控制器调用行 | 依赖该规则的列表和导出均重新分析，通知合并展示。 |
| 新增无法推断返回格式的导出，或原有规则变为动态表达式 | 提醒人工核对并展示原因，不把未知参数当作删除，不自动同步。 |
| 保存相同内容、仅改格式或多个会话同时监听 | 不重复提醒；通知权限不可用时仍能在面板查看变化。 |
| 已确认接口再次修改 | 保留原有日常 `modified` 及预览、确认流程，不额外重复发送本地提醒。 |

相关设计：[自动初始化基准与常驻监听](auto-baseline-design.md) · [变更通知](ux-redesign/03-change-notifications.md) · [接口状态与统计](ux-redesign/04-endpoint-state-and-metrics.md)。
