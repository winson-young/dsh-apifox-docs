# 阶段 E：产品体验重构开发文档索引
> E1–E11 已在插件源码中实现，E12 暂缓。各文档顶部说明当前实现和验证范围，下文保留设计与验收标准。
> E5–E8 中的旧入口与筛选文案仅供追溯。现行四入口、首次发布和通知落点以 [E3](./03-change-notifications.md) 与 [E4](./04-endpoint-state-and-metrics.md) 为准。
本目录把体验诊断里的每一步拆成可独立实现、独立验收的开发事项。每份文档都写明当前问题、目标行为、数据模型、接口、实现步骤与测试要求。开发时不要只实现界面而跳过其中的一致性和权限约束。
## 文档总览
| 优先级 | 编号 | 主题 | 文档 | 主要依赖 |
|---|---|---|---|---|
| P0 | E1 | 项目目录永久绑定 | [01-project-directory-binding.md](./01-project-directory-binding.md) | 无 |
| P0 | E2 | 监听响应与主动刷新 | [02-watch-responsiveness.md](./02-watch-responsiveness.md) | E1、E4 |
| P0 | E3 | 真正的变更提醒 | [03-change-notifications.md](./03-change-notifications.md) | E1、E2、E4 |
| P0 | E4 | 统一接口状态和统计 | [04-endpoint-state-and-metrics.md](./04-endpoint-state-and-metrics.md) | 无 |
| P0 | E5 | 精简会话面板 | [05-session-panel-simplification.md](./05-session-panel-simplification.md) | E1、E4 |
| P1 | E6 | 独立变更工作台 | [06-standalone-workbench.md](./06-standalone-workbench.md) | E4、E5 |
| P1 | E7 | 快捷同步 | [07-quick-sync.md](./07-quick-sync.md) | E4、E6 |
| P1 | E8 | 全部接口浏览 | [08-endpoint-browser.md](./08-endpoint-browser.md) | E4、E6 |
| P1 | E9 | 增量扫描 | [09-incremental-scan.md](./09-incremental-scan.md) | E2 |
| P2 | E10 | 项目自动匹配推荐 | [10-project-auto-matching.md](./10-project-auto-matching.md) | E1 |
| P2 | E11 | 同步历史 | [11-sync-history.md](./11-sync-history.md) | E7 |
| P2 | E12 | AI 接口内容增强 | [12-ai-content-enhancement.md](./12-ai-content-enhancement.md) | E6、E7、E8 |
## 统一设计约束
- 单一事实来源：接口状态从观测、上传确认、忽略、失败尝试和当前扫描推导，面板和工具不得各自维护一份计数。
- 后台与模型隔离：监听、扫描、差异、通知、同步都不调用语言模型；AI 仅在 E12 中由用户主动触发。
- 写操作仍需用户确认：不自动上传、覆盖、删除；确认必须绑定当前作用域、接口版本和远端目标。
- 本地优先：项目目录绑定、监听和差异不要求打开面板或对话；浏览器关闭后仍可运行，DSH 宿主关闭后不承诺后台常驻。
- 破坏式开发：当前是开发期，不要求旧版基准或体验数据迁移；但文件格式版本、损坏保护和原子写入必须保留。
- 权限：RPC 只接受当前用户的主会话；子代理、side 会话和仅凭猜出的接口 ID 不能操作其他作用域。
- 可观察性：耗时超过正常反馈窗口时必须显示正在检测、排队或等待原因，不能无反馈转圈。
## 推荐实施顺序
### Sprint 1：先消除每天都会遇到的阻塞（P0）
1. E4 统一状态模型，先写服务层和测试，因为所有界面都依赖它。
2. E1 目录绑定，替换按会话绑定，并接入自动初始化。
3. E2 缩短监听延迟，补主动刷新、事件合并和速度指标。
4. E3 通知适配器和角标，不能使用会把消息交给模型的 inbox 通道。
5. E5 根据新状态模型精简面板并接入 E1 的无配置打开流程。
### Sprint 2：把高频操作做顺手（P1）
1. E6 独立宽屏工作台。
2. E7 快捷同步和确认对话框。
3. E8 全部接口浏览。
4. E11 可视历史记录（虽为 P2，但依赖 E7，可在本阶段后半段交付）。
5. E9 增量扫描，必须在全量结果语义不变的前提下上线。
### Sprint 3：智能与首配体验（P2）
1. E10 项目自动匹配推荐。
2. E12 可选 AI 内容增强，默认关闭。
## 总体验收门槛
- 新会话打开同一本地项目时，0 次项目配置即可看到已绑定项目和监听状态。
- 普通项目保存后约 3 秒内看到变化；无法在窗口内完成时最迟 0.5 秒内显示正在检测原因。
- 面板、工作台、工具返回的状态和统计完全一致；计数没有重复或漏掉已删除接口。
- 同步所有日常变更最少需要一次进入工作台和一次确认，不需要阅读技术状态或调用 AI。
- 所有 P0/P1/P2 文档中的自动化测试通过，真实 DSH 桌面完成对应手工验收。
- 全量测试基线以当前仓库 node --test 的结果为起点；每项功能增加自己的专项测试，不能只断言快照或静态 CSS。
## 当前实现参考
现有插件入口与注册见 [lib/index.js](../../lib/index.js)，本地观测和确认账本见 [lib/ledger.js](../../lib/ledger.js)，发布与变更工作台见 [lib/publish/](../../lib/publish/) 和 [lib/changes/](../../lib/changes/)，原自动初始化设计见 [auto-baseline-design.md](../auto-baseline-design.md)。本目录的 E 系列文档描述的是这些代码未来的重构目标，不把目标行为写成已实现。
