# Apifox 文档 · DeepSeek Harness

简体中文 · [English](README.en.md)

**保存 PHP 文件，查看接口字段变化，确认后同步到 [Apifox](https://apifox.com)。**

`dsh-apifox-docs` 支持 ThinkPHP、Laravel 和 webman。插件直接读取源码，无需启动服务或安装 PHP、Composer。扫描、比对和 OpenAPI 预览都能离线完成。

[![npm](https://img.shields.io/npm/v/dsh-apifox-docs?color=cb3837)](https://www.npmjs.com/package/dsh-apifox-docs) [![DSH](https://img.shields.io/badge/DSH-0.3.x-416ae6)](https://github.com/deepseek-ai/deepseek-harness) ![OpenAPI 3.0.3](https://img.shields.io/badge/OpenAPI-3.0.3-14804a) [![MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[快速开始](#quick-start) · [日常同步](#daily-changes) · [同步历史](#sync-history) · [工具速查](#tool-reference) · [离线演示](docs/demo.html)

![变更工作台中，左侧选中了创建订单接口，右侧显示商品数量从 string 改为 integer，底部显示跨页已选 4 项](docs/images/workbench-zh.png)

图中的订单接口把 `items[].quantity` 从 `string` 改成了 `integer`。在右侧可以核对字段、查看源码位置，再决定这次发哪些接口。全文截图使用新版插件组件和虚构商城数据。

<a name="quick-start"></a>

## 快速开始

### 1. 安装并连接账号

需要 DeepSeek Harness（DSH）`^0.3.0-rc.2`。在终端执行以下命令，将 `web` 换成你使用的 DSH 配置名。

```bash
dsh plugin --profile web add dsh-apifox-docs
```

在 Apifox **账号设置 → API 访问令牌** 创建系统级令牌。打开 DSH **设置 → Apifox 文档**，将令牌填入 **API Key**，点击 **连接并获取项目**。如果宿主已设置 `APIFOX_ACCESS_TOKEN`，插件优先使用该值。

![Apifox 文档设置页，包含 API Key 输入框、连接并获取项目按钮、变更提醒和高级选项](docs/images/settings-zh.png)

### 2. 给本地目录绑定项目

打开主会话的 **会话面板 → Apifox 文档**。工作区内有多个 PHP 项目时，先选本地目录。点击 **选择 Apifox 项目**，按项目名、团队或 ID 搜索。核对目标后点 **确认绑定目录**。

![将 store-api 目录绑定到研发中心的商城开放平台项目，项目编号 12790](docs/images/binding-zh.png)

以后在 `store-api` 打开的主会话会沿用这次选择。不同目录、克隆和 worktree 分别绑定。临时测试可选 **仅本次会话切换项目**，其他会话的目标保持不变。

### 3. 预览首次上传

绑定后插件自动扫描并建立本地基线。**如果 Apifox 已有文档，先点「立即检查」**，核对远端已有的路径。随后点 **预览首次上传**。若主按钮显示「查看并处理」，从 **更多操作** 打开首次上传。

![首次上传预览显示目标商城项目、本地目录、Git 分支、合并策略和四条路径的请求方法](docs/images/publish-zh.png)

- **核对目标。** 检查项目 ID、Git 分支和写入方式，展开「分支、模块与目录 ID」核对 Apifox 目标。默认自动合并，保留已有接口的目录。
- **每条路径选一个方法。** 例如 `/api/v2/orders/create` 同时支持 GET 和 POST，默认选 POST。可用方法按 POST、GET、其余方法字母顺序排列优先级。改选后重新预览。
- **确认上传。** 计划有效期为 5 分钟。过期、切换项目或内容变化后要重新预览。未发布的原有接口仍留在首次清单，待确认项需单独处理。

<a name="daily-changes"></a>

## 日常同步

保存源码后，插件会检查路径、参数、校验规则、响应结构和文档注释。仅调整日志或格式通常不会产生变更。保存、打开通知和预览都不会上传。

1. 从会话面板点 **查看并处理**，或点击会话标题栏的 Apifox 角标，打开变更工作台。
2. 点开接口，在 **概览与变化** 核对字段，再查看请求、响应和源码。通过 **勾选方法** 指定要同步的方法。
3. 例如只想发布上图的创建订单接口，先点 **清空选择**，再勾选这一条。确认底部显示 **跨页已选 1**。
4. 点击 **预览同步**，核对目标项目、目录、数量和明细，最后点 **确认同步**。

> **筛选和翻页会保留其他页的勾选。** 可安全同步的新增、修改项默认跨页选中。接口版本变化后需要重新勾选。

| 工作台状态 | 处理方式 |
| --- | --- |
| 待首次发布 | 从会话面板预览首次上传。首次成功发布后，新发现的接口进入日常变更。 |
| 新增、修改 | 对照字段变化后同步。暂时不发可以忽略，接口定义再次变化时会重新提示。 |
| 待确认 | 静态扫描可能漏掉动态参数或响应。在筛选器中选择「待确认」，核对后手动勾选。重复路由、处理器无法定位、扫描不完整或远端身份冲突需先处理。 |
| 本地已移除 | 核实是否下线。远端删除需单独预览、核对唯一 ID 并确认，操作无法撤销。忽略仅影响本地。 |
| 操作失败 | 查看同步历史。结果不明时先核实 Apifox 中的实际内容。 |

### 同一路径已有文档，或者远端删过接口怎么办？

点击工作台 **重新扫描** 或会话面板 **立即检查**。插件读取绑定项目当前分支和模块的 [OpenAPI 导出](https://apifox-openapi.apifox.cn/api-173411997)。后台保存检查只读本地源码。

- **远端已有任一方法**，该路径就算已同步。其他方法无需补发，已同步方法的字段变化仍会提示。
- **远端最后一个方法已删除**，本地还在的路径会回到「新增」或「待确认」，需要手动勾选。读取失败时保留上次核对结果。
- **新接口的目录** 优先参考已记录的原目录、同路径、同控制器或相似路径。例如预览可能推荐 `商城/订单/售后`。空分组无法从导出推断，指定的目标目录 ID 优先。推荐变化后须重新预览。[Apifox 多级目录说明](https://docs.apifox.com/x-apifox-folder)

<a name="sync-history"></a>

## 同步历史

从工作台顶部或会话面板的 **更多操作 → 同步历史** 打开。可按操作、结果和时间筛选，展开记录查看每个接口的结果。

![深色主题的同步历史，展示按日期分组的操作、结果统计和筛选条件](docs/images/history-zh.png)

**历史记录显示操作当时的结果。** 遇到「待核实」时，**刷新状态** 只检查本地记录，不会重发请求。若仍无法判断，请到 Apifox 核实后再逐项重试。明确失败的上传可从 **更多操作 → 预览上传重试** 继续。

<a name="tool-reference"></a>

## 工具速查

只想离线检查时，可以直接在 DSH 对话里说「扫描当前 PHP 项目，导出创建订单接口的 OpenAPI 文件，不要上传」。无需配置令牌。

| DSH 工具 | 常用操作 |
| --- | --- |
| `apifox_docs_status` | 查看配置、框架和当前绑定。 |
| `apifox_docs_scan` | 查找接口 ID。`full: true` 导出完整扫描报告。 |
| `apifox_docs_preview` | 传 `endpointIds` 预览 OpenAPI 3.0.3。`output: "file"` 导出可[手动导入 Apifox](https://docs.apifox.com/import-openapi-swagger) 的 JSON。 |
| `apifox_docs_diff` | 查看日常变更。`includeUncertain: true` 包含待确认项。 |
| `apifox_docs_baseline` | `show` 查看统计，`ignore` 或 `unignore` 管理忽略项，`reset` 只清除观测，下次完整扫描时重建。 |
| `apifox_docs_watch` | `status` 查看进度，`check` 请求检查，`stop` 暂停当前会话。 |
| `apifox_docs_sync` | 每条路径传一个方法的 ID。先用 `dryRun: true` 离线校验。 |

下面是 `apifox_docs_sync` 的离线校验示例。请把 ID 替换成扫描结果中的实际值。

```json
{"endpointIds":["POST /api/v2/orders/create"],"confirm":true,"dryRun":true}
```

**去掉 `dryRun` 会实际上传。** 正式上传需要 `confirm: true`。若指定了工作区子目录 `root`，扫描、预览和同步请用同一目录。显式 `root` 使用该目录的绑定，不会改变当前会话的选择。

## 高级设置与常见问题

<details>
<summary>请求体、合并策略与上传中断</summary>

PHP 扫描推断出的请求体统一使用 `multipart/form-data`，文件字段保留 `binary` 格式。查询参数、路径参数和响应格式保持原样。已同步的 JSON 请求体会在重扫后提示格式变更，确认同步后才更新 Apifox 文档。

上传前会重新扫描。所选 ID 未全部命中时，整次上传停止。每批 50 个接口依次上传，部分失败时 `ok` 为 `false`，详情见 `errors`。已完成的批次不会回滚。

默认使用 `AUTO_MERGE` 合并策略，不删除 Apifox 中的其他接口，也不改动已有目录归属。`overwriteBehavior` 还可选 `OVERWRITE_EXISTING`、`KEEP_EXISTING` 或 `CREATE_NEW`。`folderId`、`schemaFolderId`、`branchId`、`moduleId` 可用于为本次同步指定项目内目标。

关闭面板不影响任务，取消只停止后续批次。宿主重启后不会自动续传。超过 4 KiB 的工具输出会提供摘要和完整报告路径 `~/.dsh/apifox-docs/sync/`。

</details>

<details>
<summary>会话角标、桌面提醒与统计口径</summary>

会话角标按路径统计待首次发布和日常变更之和。工作台的日常待处理包括新增、修改、本地移除和操作失败。失败只计一次。已同步、已忽略和待确认只计入总数。读取失败时星号表示数字可能已过期。

在 **设置 → Apifox 文档 → 变更提醒** 勾选 **有新变化时提醒我**，按系统提示授权。新配置默认关闭桌面提醒。授权被拒或系统通知不可用时，支持会话标题栏的客户端仍会显示 Apifox 角标。

未读点和桌面提醒只针对新的日常变更。相同目录和目标的会话共用提醒，默认 45 秒内最多弹一次。通知仅显示项目编号和分类数量。

桌面提醒依赖保持连接的客户端及已挂载的会话标题栏。空白会话可能没有标题栏入口。关闭客户端后，后台检测仍可运行，系统弹窗无法保证送达。`apifox_docs_watch` 的 `status` 结果中可查看 `capability`、`lastDeliveryResult` 和 `lastFailureCode`。`desktop` 表示客户端已受理，实际展示还受系统设置影响。

</details>

<details>
<summary>监听、缓存与排查扫描速度</summary>

基线就绪后默认开始监听。关闭面板后，只要主会话仍在宿主中活动，就会持续检测。宿主释放会话时会结束该会话的监听，其他会话仍可继续使用共享扫描。默认最多同时观察 8 个目录、并行解析 2 个目录，超额排队。

- 保存 PHP 源码后，默认等待 400 毫秒合并连续保存。持续编辑时最多合并 5 秒，同一目录的自动扫描启动时间至少相隔 2 秒。扫描中继续保存会合并为一次续扫。
- 点击「暂停监听」只暂停当前绑定会话。工具 `stop` 同样保存暂停意愿。重载或换绑后仍保持暂停，仅会话面板「继续监听」可恢复。暂停不会取消已确认的上传。

同一目录的会话共享解析结果。检查失败时保留上次结果。打开 **更多操作 → 详细统计与诊断** 查看耗时、文件数和缓存命中。

在 **设置 → Apifox 文档 → 高级选项 → 增量扫描** 选择模式。自动模式在候选文件达到 100 个时启用解析缓存。小项目默认全量解析。也可强制开启、关闭，或选择「对照全量结果」排查差异，后者始终采用全量结果。

删除 `~/.dsh/apifox-docs/cache/` 下对应目录的扫描缓存会触发重新解析，保留基线、确认和忽略项。

</details>

<details>
<summary>项目推荐、换绑与旧版升级</summary>

首次绑定或主动更换目录项目时，插件用本地 Git 仓库名、Composer 元数据、目录名和上次选择，在当前账号已加载的项目中推荐候选。核对团队和项目 ID 后点击绑定。多个候选相近时需要手动选择。临时切换项目不会改写目录偏好。

**仅本次会话切换项目** 只影响当前会话。点击 **恢复使用目录默认绑定**、宿主释放会话或重载插件后，临时选择会失效。收起面板或切换标签页会保留当前选择。

**更换此目录的项目** 或 **解除目录绑定** 会影响所有正在使用该默认值的会话。已有临时选择继续生效。受影响的旧发布计划失效，未完成的上传会停止，已发出的请求仍可能生效，请核对远端结果。换绑不会删除远端接口。

目录绑定保存在 `~/.dsh/apifox-docs/project-bindings/`，不含 API Key。已有目录绑定继续有效。仅用过旧版全局项目设置或旧会话绑定的用户需要重新绑定。

基线保存在用户目录 `~/.dsh/apifox-docs/baselines/`。有 Git 时按仓库、项目子目录和当前分支隔离，无 Git 时按项目实际目录隔离。基线同时区分绑定的 Apifox 项目与目标分支。动态路由、源码读取错误或扫描范围变更都会使本次比较跳过删除判断。差异和基线工具可以离线使用，也无需 Apifox 令牌。

开发版 v1 基线不迁移、不备份。重建后旧确认和忽略信息不会沿用，请在首次上传前检查远端。

项目推荐和同步历史不调用语言模型。推荐偏好和同步历史保存在本机 `~/.dsh/apifox-docs/` 下。历史按作用域最多保留 90 天、1000 条或 10 MiB，全局上限 100 MiB，先达到的限制生效。确认清除后只移除当前会话和作用域的历史，保留远端文档、本地确认和扫描缓存。

</details>

## 开发

在仓库根目录运行以下命令。升级 DSH 后请重启宿主，确保前端与后台使用相同协议。

```bash
npm ci
npm test
dsh plugin --profile web add .
```

[开发文档](DEVELOPMENT.md) · [自动初始化](docs/auto-baseline-design.md) · [体验设计](docs/ux-redesign/README.md) · [状态与统计](docs/ux-redesign/04-endpoint-state-and-metrics.md) · [MIT 许可证](LICENSE)

下载 [HTML 演示](docs/demo.html) 后可在浏览器中离线播放。演示使用模拟界面，实际按钮以本文截图为准。
