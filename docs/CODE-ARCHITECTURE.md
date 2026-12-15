# 组件模板平台代码架构

## 目录与依赖

```text
src/main.tsx                      应用挂载
src/app/App.tsx                   工作台组合、各阶段数据与回调连接
src/app/WorkspaceLayout.tsx       顶栏、七阶段导航、三列布局、状态栏
src/app/stages.ts                 稳定的阶段标识及中文名称
src/app/useComponentWorkspace.ts  草稿生命周期、阶段、装配事务与导出发布组合
src/app/useModelEditing.ts       模型选择、撤销历史、复制粘贴、分组及位姿编辑
src/app/documentExport.ts        后端完整导出下载与未保存文档的附件嵌入
src/library/draftEvidence.ts     附件上传、读取及内容校验
src/stages/                      七个实际编辑面板
src/domain/component.ts          工程数据模型与新草稿默认值
src/domain/componentReducer.ts   无副作用的编辑操作及关联清理
src/domain/validation.ts         基础检查与待接入检查
src/domain/serialization.ts      导出格式，不依赖页面状态
src/domain/assemblyPlacement.ts  根据实际模型边界计算新成员落地及间距
src/library/memberModels.ts      复用模型缓存计算零件及嵌套组件边界
src/library/                     发布列表、预览请求、STL 校验解析及资源生命周期
src/viewport/ComponentViewport.tsx 真实 STL 展示、相机适配、网格和预览状态
src/styles/workspace.css         工作台样式
backend/app/config.py             后端环境配置，密钥仅留在 Python
backend/app/library.py            发布库响应模型、只读调用和 API 路由
backend/app/published_storage.py  共享 MinIO 发布记录、包校验与上传边界
backend/app/library_cache.py      SQLite 发布包、默认模型和活动/待应用列表快照
backend/app/library_sync.py       后台增量同步、模型准入及缓存列表 API
backend/app/preview.py            包下载校验、安全 ZIP 读取、模型缓存和预览路由
backend/app/main.py               FastAPI 入口、生命周期、健康检查、静态页面
backend/app/components/           共享工程模型、编辑/验证/导出、SQLite 修订事务、REST
backend/app/components/assembly.py  固定发布成员导入、复制、真实 CAD 贴地与连接组对齐
backend/app/components/geometry_sources.py  装配、几何试算和验收共用的固定版本 CAD 输入加载
backend/app/components/geometry_common.py   几何错误、文档哈希和固定版本缓存键
backend/app/components/publication_package.py  发布 ZIP 字节组装，不操作数据库或网络
backend/app/mcp/                  官方 MCP SDK Streamable HTTP 入口及业务工具
src/app/sharedDraft.ts            共享草稿请求、串行保存、乐观显示、轮询和冲突恢复
src/app/AgentChanges.tsx           Agent 来源提示、修订记录、中文字段前后差异
backend/app/components/changes.py  文档差异提取，列表按稳定 ID 对齐
backend/tests/test_api.py         后端接口及配置测试
backend/tests/test_preview.py     发布包及模型预览测试
scripts/start-dev.ps1             一键安装、后台启动及就绪检查
tests/                           Node 原生领域和前端列表测试
```

前端依赖方向：`app → stages / library / viewport / domain`，阶段面板使用领域类型和计算，附件访问委托 `library/draftEvidence`，画布从 `library` 读取发布模型。`domain` 不导入 React、DOM、网络或服务端配置；装配姿态计算可使用 Three.js 的数学对象，渲染和 geometry 生命周期仍由 viewport/library 管理。后端 Python 模块不进入浏览器构建。

运行链路：`浏览器 → Vite :5180 /api 转发 → FastAPI :8020 → SQLite 快照`。缓存已初始化时，打开页面、重启后端及列表轮询仅返回本地目录，不触发 MinIO 扫描或清理；模型引擎变化时只用本地包重验。首次没有缓存、用户刷新或本页发布成功才从共享 MinIO 读取发布记录、按需下载并校验包，准备待应用的新列表。两类发布使用同一个 bucket，以 `templateKind` 区分，旧记录默认是零部件；无需启动零部件平台。`metadata.json` 是发布完成标记，包路径须与记录处于同一发布目录，包大小和 SHA-256 必须一致。读取仅需存储连接与读取目录，组件发布另外要求成员写入目录。

仅在未配置 MinIO 读取连接时，零部件回退到旧 HTTP 发布接口，保留最近 1000 条限制、超时和拒绝重定向行为。MinIO 连接故障不会切换来源，已有缓存保留。业务异常保留安全错误码，不返回 SDK 内部详情或密钥。配置来自根目录 `.env`、`.env.local` 和系统环境变量，系统环境变量优先。

FastAPI 提供 `/api/health`、`/api/published-templates`、兼容 STL 预览接口，以及 `/api/published-templates/{id}/reconstruction` 和 `/api/published-templates/{id}/reconstruction/model` 本地重建接口；健康检查不联系零部件平台。发布包重建先固定发布哈希并验证整包，再将白名单定义交给项目内固定版本 CAD 引擎；建模在受并发限制的子进程中完成，临时输出完成后清理。前端只收到 STL 和用户可调参数。开发与预览由 Vite 转发 `/api`，不开放跨域。构建完成后也可由 FastAPI 直接提供 `dist`，详情见 README 与 `PART-PREVIEW.md`。

## 七阶段

| 标识 | 面板 | 当前职责 |
| --- | --- | --- |
| definition | DefinitionStage | 编辑名称、编码、类型、设计说明 |
| assembly | AssemblyStage | 编辑所选成员位置、旋转及未绑定参数；记录接口连接和继承接口 |
| interfaces | InterfacesStage | 显示对外接口来源和槽位占用 |
| parameters | ParametersStage | 编辑数值，显示范围与绑定数据 |
| rules | RulesStage | 编辑规则说明 |
| validation | ValidationStage | 显示当前草稿修订对应的基础检查及待接入检查 |
| publish | PublishStage | 汇总检查结果、导出草稿并发布组件版本 |

阶段只是编辑视角。切换阶段不修改工程数据，也不表示该阶段已完成。

定义阶段主区域仅显示组件定义表单、组件选择器和新增操作，不挂载发布库、3D 画布或草稿管理侧栏；其他阶段显示原发布库、画布和阶段面板。顶部持续显示当前组件名称和编码。草稿后端自动保存，Agent 通过 MCP 读取和修改同一份后端草稿。编码格式及唯一性由前后端共同校验，新建草稿自动分配 `CMP-NNNN` 编码。阶段切换不清理草稿成员或参数。

## 固定组成与选型

`components/component_recipes.py` 维护立柱、横梁两套目录，`selection_catalog.py` 复用已校验发布包和公开参数提供分类与规格。历史产品分类通过 `part_families.json` 的明确 templateId 映射，不将制造工艺分类或名称猜测当产品分类。`selection.py` 在内存构造所有所选成员，复用 `assembly.build_part_member` 的真实 CAD 定义，再通过仓储现有严格修订事务保存一次；REST 与 MCP 调用同一入口。

`ComponentDocument.assemblyPlan` 是可选字段，缺省旧文档不补入、不改变其哈希。选型位置与既有 `ComponentSlot` 独立；后者继续表达接口替换契约。组成版本、固定发布引用、规格参数和位置成员绑定持久化，确认值只由服务端生成。导入新草稿清除旧确认值。修改选型或成员规格使确认失效，位姿调整和合法参数联动保留位置身份；完整几何验收仍绑定当前修订。

网页新增草稿启用固定模板流程，MCP 可用 `assemblyPlan.recipe.set` 显式启用。`ComponentPartSelection` 展示位置进度、按类候选、真实规格及参数输入；`selectionProgress` 统一控制导航、下一步及 URL 恢复。未选齐不运行 CAD 验收，不允许确认或推进后续阶段。旧草稿不强制迁移。

## 三类状态

1. 工程文档：定义、成员、连接、接口、槽位、参数、绑定、规则。后端 `components` 服务是持久化编辑、验证、导出的权威实现，SQLite 事务检查 `expectedRevision` 并保存。前端 `componentReducer` 仅将待保存动作投影为即时输入显示，服务端结果确认后替换；跨语言测试检查兼容行为。有效编辑增加修订号，新建创建独立草稿。
2. 页面交互：当前阶段、所选成员、预览模板、状态消息在工作台 hook 中；搜索、列表加载和详情展开在 library 中。收起详情不会清除工作台预览选择，新建会清除工作台选择并收起发布详情，保留列表与搜索。
3. 运行时三维资源：预览 hook 管理请求取消、竞态保护和 geometry 释放，viewport 管理材质、相机、网格和轨道控制。切换及新建清理旧资源，自动对焦不改变模型原点和单位。渲染对象和预览结果不进入文档。

## 引用与数据操作

- 发布模板由 `publicationId + templateId + version + sha256` 固定引用。多个成员可引用同一版本，但拥有独立成员标识、位置、姿态和参数覆盖值。
- 连接和接口在内存中使用 `{ memberId, interfaceId }`。标识含点号也不会被错误拆分。
- 删除成员清理关联连接、对外接口和参数绑定；保留槽位定义，将其占用清空。必填空槽位会在验证中失败。
- 位置使用毫米、旋转使用弧度，工程坐标为右手 Z 向上。正式模型加载时，在 viewport 边界明确处理文件单位与坐标，不能修改工程定义来适配显示。
- reducer 支持新增/编辑/删除成员、新增连接和对外接口，以及删除成员时的关联清理。加入零件会依据缓存的真实模型边界自动计算落地与间距；加入、成员列表选择、画布操作轴和阶段面板编辑最终都写入同一份草稿。重复引用固定发布版本会创建独立实例。预览仍是只读选择，不等于加入装配。

## 验证与导出

`validateComponent(document)` 每次对当前文档计算 `pass / fail / pending`。基础数据检查不能证明几何可装配或规则满足；真实 CAD 几何联动应用且 verified 后，几何检查可通过，规则执行仍为 pending。

网页保存完成后的检查与导出使用后端 `validate_component` / `serialize_component`，保存期间使用前端纯函数显示预检查；两者受共享文档兼容测试约束。`sharedDraft` 控制器串行保存，空闲时读取 AI 修改并持续展示前后差异，保存响应中的 Agent 变更同样进入提示。SQLite 在同一事务记录来源和差异；用户旧修订写入只在全部中间修订均来自 Agent 时重放该动作，实现同字段用户优先、其他字段保留。MCP 仍使用精确修订检查；其他用户窗口冲突、历史不全、重置和对象删除不会自动合并。保存失败时保留本地投影，可下载本地副本，显式重新读取才放弃未保存内容。草稿选择保存在 URL `?draft=` 与 localStorage，工程数据保存在后端。

MCP `/mcp` 与 REST 共用 `DraftRepository`、HTTP 客户端和预览缓存，MCP 会话管理器由 FastAPI lifespan 启停。模板读取接收后端 state，几何任务由自身持有的 app 取得服务；REST 与 MCP 直接调用同一业务入口，不构造虚假的 HTTP Request。MCP 工具不会模拟浏览器点击，模型返回固定发布哈希的绝对下载 URL。详见 [MCP 接入](MCP.md)。

MCP 当前提供 70 个工具，按草稿、完整编辑动作、装配、发布库和维护拆分注册。原子批量动作、CAD 自动放置/对齐都复用后端动作验证，并在一次 SQLite 事务中保存一个修订。几何应用/撤销也接收服务入口指定的 actor；MCP 统一记为 agent，REST 记为 user，网页差异和用户优先合并覆盖两类路径。MCP 统一入口为所有草稿编辑结果附加当前修订制作检查，选型工具复用参数重建接口，不依赖旧 STL。清理工具复用 REST 业务处理与原有备份/引用/审计保护，并把 HTTP 失败及部分清理失败映射为结构化 MCP 错误。

发布门槛由当前修订的自动制作验收证据控制；包内 qualification.json 绑定文档及配置哈希。发布回读同时返回 qualification、参考附件和 readiness，区分模板可复用与工程验算完成。参考附件经同一事务校验后打包到可选 evidence.json，旧包缺附件或证据仍可读取但不会宣称交付齐全。完整 MCP 制作、验收、发布和嵌套复用通过真实 CAD 集成测试，见 docs/MCP.md 的 Agent 工作流。

组件包中的接口五金支持 `mode`、`items`、可选 `note` 和 `scenarioId`；五金项包含名称、规格、数量和可选类别。读取和再次保存保留说明、场景及公开接口快照。旧数据未提供的 `items`、类别、说明、场景不自动补空值，避免仅因读取而改变验收文档哈希；未知字段仍按严格模型拒绝。

五金统计使用与预览相同的参数覆盖及阵列展开，组内连接随实例重复，共用连接节点仍只计一套。子组件公开接口上的手动配置可以覆盖对应内部节点，即使这个公开接口尚未在父级连接中使用；不同组件实例的五金和接口数组独立复制。

网页加入组件时通过 `GET /api/published-components/{id}?includeInstance=true` 获取独立的 `instanceDocument`；MCP 加入组件复用同一展开逻辑。旧包只保存子组件引用时，按固定发布 ID、模板 ID、版本及 SHA-256 补读，已有实例修改继续保留，最多支持 16 层并拒绝循环引用。补读优先使用校验过的缓存，再读取共享存储。原始 `document`、验收记录和下载包不随实例展开改变；实例保留内部连接及五金配置，供统计和后续编辑使用。子包仍通过固定引用独立存储，不要求重新发布旧包。

`serializeComponent(document)` 保留 `component-1.0` 的 `name`、`stages.definition`、`stages.assembly`、`stages.ports`、参数值、规则及验证主体结构。增加修订、完整版本引用、结构化引用、参数定义、槽位和绑定。旧连接字符串仍导出，新增读取方应使用 `fromRef/toRef` 以避免含点号标识的歧义。旧接口的 `sourceMemberId/sourceInterfaceId` 字段保留。

序列化入口只接收工程文档，显式生成输出，不导出页面选中状态、预览记录、密钥、相机或模型缓存。pending 检查的旧式 `passed` 字段为 false。导出不创建发布版本，不把草稿标为已发布。

## 下一步扩展位置

发布包完整性与兼容 STL 预览位于 `backend/app/preview.py`，本地重建位于 `backend/app/reconstruction.py`，固定 CAD 引擎快照位于 `backend/engine/`；前端 `library` 管理参数、请求取消和共享模型缓存。零件实例位置按实际包围盒计算，不更改几何本身；画布上的参数失败会保留上一次可用几何。记录连接关系、自动对齐和完整几何联动是独立操作；原始接口契约保留在发布定义中，不能用接口名称推断装配位置。

真实模型已接入 `viewport`。MCP 装配操作使用同一固定 CAD 引擎读取真实边界和明确接口定位，贴地和连接组整体变换以修订检查原子保存；缺少真实接口来源时拒绝猜测。正式发布已通过 ComponentPublications 接入共享存储，与本地 JSON 导出独立；规则执行尚未实现。


## 编辑事务与错误恢复

单动作 REST `POST /api/component-drafts/{id}/actions` 保持兼容，复合编辑通过 `POST /api/component-drafts/{id}/actions/batch` 提交 `expectedRevision` 与 1–100 个 `actions`。两者调用同一个仓储更新事务。批次按顺序验证，失败全部回滚，成功仅增加一个修订；actor、差异记录、用户优先合并规则与单动作一致。

前端 `SharedDraftController.commit(actions, onSaved?)` 为调用方提供本次操作的确认结果，连接与位姿、模板加入与放置作为一组排队并乐观显示。`flush()` 只保证队列已处理，不能替代操作成功确认。业务拒绝移除整个批次；后续操作依赖已被拒绝的对象或模型快照时进入冲突并保留完整本地投影。网络错误、429 和服务器故障保留输入；显式重试仍使用原确认修订，避免响应丢失后重复覆盖。

模型快照记录其创建时的模型基线，按对象字段值比较而不依赖 JSON 键顺序，防止重放快照时带回已被拒绝或被其他来源修改的结构。全量模型恢复只接受精确修订，不跨 Agent 修订自动重放。撤销历史在后端实际确认时更新，断网后的成功重试同样记录；卸载后迟到响应不更新页面。成员加入引起的尺寸和接口类型变化随该操作记录，撤销时保留后续人工参数修改；服务端合并包含并发 Agent 编辑时不生成混合快照的撤销记录，外部模型更新后旧快照失效。

组件整数参数按与 JavaScript Math.round 一致的规则舍入，包括半值向正无穷及浮点边界；共享 `tests/fixtures/component-actions-v1.json` 检查两端每步动作的文档、修订、有效范围和关联清理。

## 附件与导出

附件字节以草稿后端 SQLite 为权威来源。`definition.evidenceFiles` 是文件清单，旧 `evidence` 保留为显示元数据；浏览器不另建 IndexedDB 附件副本。上传、大小限制和读取校验位于 draftEvidence 适配层。上传结果按来源草稿 ID 合并到最新文件清单；草稿已切换等原因导致拒收时，按条件清理尚未引用的上传文件并释放配额。普通编辑仅清理从上一份已保存清单明确移除的文件，避免误删正在上传等待登记的内容。

正常导出等待保存，后端在同一读事务中读取文档与文件并嵌入 dataUrl，浏览器直接下载返回 JSON。恢复副本在点击时捕获草稿 ID 与本地文档，按本地文件清单读取附件并嵌入 `definition.evidenceFiles`，不会先保存或重新读取覆盖本地输入。缺失或已替换的附件明确报出文件名，不生成缺内容的恢复文件。

固定版本来源遍历只保留 geometry_sources 一处实现。装配直接加载，试算和制作验收接入既有任务资源缓存；版本 key 与哈希比较统一使用小写，文档中的原始固定引用不被改写。求解器与撑杆生成共同依赖 geometry_common，消除反向导入。
