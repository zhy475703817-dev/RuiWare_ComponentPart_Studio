# MCP 接入与共享草稿

组件平台通过官方 MCP Python SDK 提供 **Streamable HTTP** 服务，与现有 FastAPI 同进程运行。启动方式不变，地址为 `http://127.0.0.1:8020/mcp`（不带结尾斜杠）。MCP 不经过 Vite；连接客户端时使用后端 8020 端口。

首次更新后，安装依赖并重启后端，或重新运行 `start-component.bat`。后端启动时初始化 SQLite 和 MCP 生命周期，不需要另起 MCP 进程。`GET /api/health` 只检查组件后端，不代表上游发布库可用。`GET /mcp` 不是网页或健康检查，应由 MCP 客户端初始化协议后使用。

## 连接

在支持远程 HTTP MCP 的客户端中填写服务器 URL。支持 `mcpServers` JSON 配置的客户端通常可以使用下列配置；具体字段以该客户端为准：

```json
{
  "mcpServers": {
    "ruiware-component": {
      "url": "http://127.0.0.1:8020/mcp"
    }
  }
}
```

未配置访问令牌时，MCP 只接受回环地址连接；同时验证 Host/Origin 防止 DNS 重绑定。设置独立的令牌后，客户端需发送 `Authorization: Bearer <令牌>`。这是预配置的 Bearer 令牌，不是 OAuth 登录服务：

```json
{
  "mcpServers": {
    "ruiware-component": {
      "url": "http://127.0.0.1:8020/mcp",
      "headers": { "Authorization": "Bearer <COMPONENT_MCP_TOKEN 的值>" }
    }
  }
}
```

`RUIWARE_PUBLIC_API_KEY` 是组件后端访问零部件平台的凭据，**不应填入 MCP 客户端**。MCP 访问令牌和上游密钥各自独立。

## 配置

在根目录 `.env.local` 或系统环境变量设置，重启后生效；系统环境变量优先。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `COMPONENT_DRAFT_DB` | `.runtime/components.sqlite3` | SQLite 草稿文件；备份此文件可保存草稿 |
| `COMPONENT_MCP_TOKEN` | 空 | MCP 入站访问令牌；为空时仅接受本机回环连接 |
| `COMPONENT_PUBLIC_BASE_URL` | `http://127.0.0.1:8020` | MCP 返回模型 URL 的服务来源，同时加入 MCP Host/Origin 允许列表；只填写来源，不带路径 |

发布库查询与预览复用组件后端的 `RUIWARE_MINIO_*` 连接，直接读取共享 bucket，无需启动零部件平台。`RUIWARE_TEMPLATE_API_URL`、`RUIWARE_PUBLIC_API_KEY` 仅在未配置 MinIO 读取连接时用于旧 HTTP 兼容模式；这些凭据均不填入 MCP 客户端。

远程部署需要设置实际 HTTPS 来源和 MCP 令牌，并在反向代理对**网页及所有 REST 接口**配置访问控制。MCP 令牌仅保护 `/mcp`，本版没有用户账户或按用户隔离草稿。不要把同一后端的草稿接口当成多租户服务。

## 工具

当前注册 **70 个工具**，提供中文说明和 JSON 输入 schema，返回文本及 `structuredContent`。读取和修改工具有相应的只读/破坏性提示。删除、批量动作和包含自动清理的发布库同步标记为破坏性操作。草稿编辑携带 `expectedRevision`；后台任务、发布库维护等按各自 schema 调用。

| 工具 | 功能 |
| --- | --- |
| `component_get_status` | 查看本服务和未接入能力，不请求上游 |
| `component_get_authoring_requirements` | 读取默认 AI 制作要求：在选型、装配、参数配置时预防接口、联动及尺寸问题 |
| `component_search_templates` | 按名称/编码搜索发布版本；`query`、`limit`、`offset`，`templateKind` 为 `part`（默认）、`component` 或 `all` |
| `component_get_template` | 按 `publicationId` 读取发布元数据，可用 `sha256` 固定版本 |
| `component_get_template_authoring_info` | 用固定 `publicationId + sha256` 读取公开参数、范围、规格、原始契约及当前 `parameters` 下解析后的接口与诊断；不要求包内有 STL，无效参数拒绝使用 |
| `component_get_template_preview` | 必须提供 `publicationId`、`sha256`，校验包和 STL，返回参数、原始接口和绝对模型地址 |
| `component_create_draft` | 新建持久化草稿；未提供组件编码时自动分配唯一 `CMP-NNNN` 编码；可设 `name`（省略或空字符串使用默认/文档名称），也可提供符合工具 schema 的内部 `ComponentDocument` |
| `component_list_drafts` | 列出草稿编号、名称、修订号和更新时间 |
| `component_get_draft` | 读取草稿及基础验证结果 |
| `component_update_definition` | 修改名称、编码、类型、说明、项目编码、负责人、组织、标签、连接形式和设计约束等定义字段，未提供的字段保留 |
| `component_set_parameter` | 修改已有组件参数，`null` 表示未填写；按参数及绑定成员的有效范围约束数值，几何模式部分尺寸必须走联动 |
| `component_update_rule` | 修改已有规则的说明文字，不执行表达式 |
| `component_update_member` | 修改已有成员角色、位置、旋转、平面移动、参数覆盖和接口数据，不触发 CAD 试算 |
| `component_remove_member` | 删除成员，清理连接、继承接口、绑定，并清空槽位占用 |
| `component_add_mate` | 用明确的成员/接口标识记录贴合、同轴或重合关系，不进行求解 |
| `component_set_brace_generation_rule` | 按真实孔列、固定撑杆原型及高度绑定保存可执行柱片补齐规则；区分 `geometry` 定位与 `mates` 正式配合 |
| `component_inherit_interface` | 将已有成员接口继承为组件对外接口 |
| `component_validate_draft` | 返回对应修订号的 `pass / fail / pending` 检查 |
| `component_export_draft` | 返回 `component-1.0` 或几何模式的 `component-1.1` JSON，不代表正式发布 |
| `component_apply_actions` | 按完整动作 schema 原子执行 1～100 个动作；成功只增加一次修订，失败全部回滚 |
| `component_add_member` | 将已有的完整成员数据加入草稿 |
| `component_add_template_member` | 用 `publicationId + sha256` 从发布库创建零部件/子组件成员；读取参数、真实接口和类型目录，省略位置时按实际 CAD 自动放置 |
| `component_copy_member` | 复制为独立实例并沿 X 平移 40 mm，保留原参数，不创建自动绑定或复制外部连接 |
| `component_ground_member` | 按旋转后的真实 CAD 最低点贴地；已有连接组整体平移 |
| `component_connect_interfaces` | 校验配合契约及占用，按真实 CAD 接口中心和法向自动对齐、记录连接；目标连接组整体变换并原子保存 |
| `component_remove_mate` | 删除连接，保留接口和成员位置 |
| `component_add_slot` | 新增空槽位，可指定基准接口 |
| `component_update_slot` | 修改槽位名称、必填性、基准和占用 |
| `component_remove_slot` | 删除槽位，保留装配成员 |
| `component_rename_interface` | 重命名组件对外接口 |
| `component_remove_interface` | 取消对外接口，保留成员原始接口 |
| `component_set_interface_type` | 设置或清空成员接口类型，可同时声明自定义类型和允许连接类型 |
| `component_set_interface_connectable_types` | 设置成员接口允许连接的类型列表 |
| `component_merge_interface_types` | 合并自定义接口类型目录，冲突时拒绝覆盖 |
| `component_add_parameter` | 新增组件参数定义及初始值 |
| `component_remove_parameter` | 删除参数及关联绑定、阵列 |
| `component_set_binding` | 设置成员参数绑定；`null` 移除 |
| `component_add_pattern` | 新增成员阵列，复用数量和间距参数 |
| `component_remove_pattern` | 删除阵列定义，保留原成员 |
| `component_add_rule` | 新增规则说明，不执行表达式 |
| `component_remove_rule` | 删除规则说明 |
| `component_resize_preview` | 启动真实 CAD 试算，返回任务编号，不修改草稿；`inspectOnly: true` 仅测量，默认 false 且省略 `dimensions` 检查原尺寸完整联动 |
| `component_resize_status` | 读取任务状态、候选方案、预览与校验值 |
| `component_resize_cancel` | 取消试算，保留当前草稿 |
| `component_resize_apply` | 明确确认后用修订、任务号及 checksum 原子应用试算 |
| `component_resize_undo` | 恢复上次应用前状态，后来有编辑时拒绝覆盖 |
| `component_get_resize_history` | 读取当前可撤销任务的编号、checksum 和修订，后端重启后仍可用 |
| `component_list_publications` | 列出共享组件发布版本 |
| `component_get_publication` | 读取已发布组件文档、检查、`qualification`、`readiness`、随包 `evidenceFiles` 及绝对下载地址，可校验 sha256 |
| `component_publish_draft` | 当前修订制作验收通过后发布到共享存储，返回独立版本、验收证据、附件和下载地址；未验收时拒绝发布 |
| `component_get_library` | 只读缓存列表、同步进度及错误，不触发同步或清理 |
| `component_sync_library` | 启动与网页相同的后台同步，包含符合条件的旧包自动备份清理 |
| `component_apply_library` | 将后台准备好的待应用列表切换为活动列表 |
| `component_preview_library_cleanup` | 扫描清理候选、占用与引用，保存 24 小时有效的 scanId，不删除包 |
| `component_cleanup_library` | 按 scanId 和已确认 publicationIds 复核、备份并清理，保留全部原有保护 |
| `component_list_backups` | 列出清理备份及到期时间 |
| `component_get_backup` | 校验备份并返回元数据、SHA-256 和绝对下载地址 |
| `component_restore_backup` | 恢复清理备份，拒绝覆盖不同内容 |
| `component_delete_backup` | 删除已到期备份，未到期时拒绝 |
| `component_get_cleanup_audit` | 读取清理、恢复和备份删除的审计记录 |
| `component_get_references` | 读取本机共享引用登记状态 |
| `component_sync_references` | 立即同步草稿与发布快照的共享引用登记 |
| `component_configure_authoring` | 用当前 `expectedRevision` 声明 `config`：`axes`（null 自动，0/1/2 对应 XYZ）、成对的 `minimumDimensions` / `maximumDimensions`、最多 8 组 `targets`，保存后自动重验 |
| `component_finish_authoring` | 用当前 `expectedRevision` 启动/读取自动制作验收；失败后可设 `retry: true` 重试 |
| `component_authoring_status` | 轮询自动验收进度、测试点及失败原因；仅当前修订 `deliveryReady: true` 可称制作完成 |
| `component_cancel_authoring` | 暂停排队或运行中的制作验收并保留草稿；继续时用 `component_finish_authoring(retry=true)` 重试 |

发布库搜索按 `templateKind` 扫描配置的 MinIO 读取目录，`coverage` 返回 `source: "minio"`、实际 `fetched` 和 `completeLibrary: true`，完整范围指当前账号可读的配置目录及发布列表规则。旧 HTTP 模式仅支持零部件，仍覆盖最近最多 **1000** 条，返回 `source: "legacy-http"`、`upstreamLimit: 1000` 和 `completeLibrary: false`；组件和全部搜索需要 MinIO。`count` 是当前来源范围内的匹配数。模型及包地址可供客户端另行下载；工具不会返回大型 STL 文本，也不会直接操控网页相机。

工程文档的内部结构是 `definition / assembly / ports / ...`，导出的兼容格式则是 `name / stages / ...`。两者用途不同；`component_create_draft(document=...)` 接收前者，不能直接传入导出文件。导入只保存已有工程数据；需要从发布库转换成员时，使用 `component_add_template_member`。

`component_add_mate` 只记录关系；`component_connect_interfaces` 才进行真实接口自动对齐。后者要求两端都有明确 CAD 定位来源；缺失、歧义或已在同一个连接组时返回错误，不按接口名称或显示标记猜测几何。几何试算的多解需先选择方案，再以返回的 `jobId + checksum + expectedRevision` 显式应用。试算和装配计算期间有其他编辑时，过期结果不会覆盖草稿。

正式发布与 JSON 导出独立。发布后可用组件发布工具立即读取；网页发布库沿用后台同步和“更新列表”流程。`component_sync_library` 可能自动清理旧包，且相应工具标记为破坏性；仅查询状态请使用 `component_get_library`。清理、恢复、备份过期限制、共享引用复核及审计均复用 REST 原流程；HTTP 错误和部分清理失败会返回 `isError: true` 及结构化错误结果。

发布包在 `qualification.json` 保存当前文档内容、修订、配置和策略绑定的验收证据。发布详情的 `readiness.templateStatus: "qualified"` 表示证据与文档一致且参考附件齐全；`readiness.engineeringStatus` 独立报告工程检查，文字规则未执行时仍为 `incomplete`。不能把模板几何通过解释为承载、焊缝或紧固件强度通过。旧包没有有效证据时仍可读取，标记 `unverified`。

草稿根层的参考附件在发布时从同一数据库事务读取、校验 SHA-256 并写入可选 `evidence.json`；发布详情返回内嵌数据的 `evidenceFiles`，不依赖原草稿数据库。新包附件篡改会校验失败；旧包只有附件元数据时 `attachmentsComplete: false`。嵌套组件保留固定发布引用，它自己的参考附件从对应子组件发布包读取。

接口五金的 `hardware` 支持 `mode`、`items`、可选 `note` 和 `scenarioId`；`component_get_publication` 完整返回这些字段，`component_apply_actions` 的 `interface.hardware.set` 可以保存它们。`component_add_template_member` 会补读固定版本的嵌套组件，在独立的 `instanceDocument` 中保留内部连接和五金，避免只继承公开接口而漏计子组件用量。发布原文及验收哈希保持不变。

## 固定组件模板选型

新增四个工具：

| 工具 | 功能 |
| --- | --- |
| `component_get_recipes` | 读取立柱（两立柱、横撑、斜撑）和横梁（梁体、两柱爪）固定组成及位置 ID |
| `component_get_selection_parts` | 按位置的 family 读取明确分类的候选 |
| `component_get_selection_options` | 用 publicationId + sha256 读取真实规格及公开参数 |
| `component_confirm_selection` | 用 draftId + expectedRevision 校验全套选型并一次建立独立成员 |

新工作流：新建草稿 → `assemblyPlan.recipe.set` → 查询对应种类及规格 → 对每个位置提交 `assemblyPlan.selection.set` → `component_confirm_selection` → 配置连接、接口、参数和撑杆补齐规则 → 几何验收 → 发布。两个新动作通过 `component_apply_actions` 保存，输入形式如下：

```json
{"type":"assemblyPlan.recipe.set","recipeId":"beam","recipeVersion":1}
```

```json
{"type":"assemblyPlan.selection.set","positionId":"claw-1","selection":{"template":{"publicationId":"实际发布编号","templateId":"实际模板编号","version":1,"sha256":"实际64位SHA-256"},"variantId":"源包真实规格ID","parameterValues":{}}}
```

引用及参数必须取自实际返回值；示例中的中文是说明。清空位置时传 `selection: null`。同一模板可用于多个位置，确认时生成独立成员；客户端不能用动作直接设置确认哈希。更换选型、零件引用或成员规格后须重新确认。未确认草稿不启动 CAD 验收；选型确认不表示连接完成。旧草稿可保留原编辑流程。

网页 REST 对应：`GET /api/component-recipes`、`GET /api/component-selection/parts?family=...`、`GET /api/component-selection/parts/{id}/options?sha256=...`、`POST /api/component-drafts/{id}/selection/confirm`（body 为 expectedRevision）。

## 默认 AI 制作要求

平台在每次 MCP 初始化时自动发送制作要求，工具说明同时提示相应步骤；不需要用户每次重新粘贴提示词。已有客户端应重新连接以更新初始化说明和工具描述，也可直接调用 `component_get_authoring_requirements`。规则集中维护在 `backend/app/mcp/authoring.py`。

要求在制作过程中预防问题：选型先读取固定版本的真实接口及参数，装配时同步建立有依据的连接关系，检查子组件内部叶子和端口映射，并确认尺寸范围、整数/离散规格和锁定意图。不得虚构接口、放宽模板限制、随意连接或自动锁定报错零件来绕过检查。

创建、读取、编辑、几何应用/撤销及验证工具返回额外的 `authoring` 字段，包含策略版本、草稿修订、`issues`、`requiredNextStep` 和 `geometryVerified`。未确认关系、未读取子组件来源、缺少接口/参数资料会在制作时返回具体零件路径；超限、非整数、离散规格不符及基础数据失败会返回 `needs_attention`。这些结果不写入工程文档，不自动移动零件，不阻止中间草稿保存。

缺少显式关系只是需要处理的线索：真实 CAD 可能自动识别接触关系，不能仅凭元数据缺失判定结构不可实现。AI 应在装配中尽早调用完整原尺寸试算，然后在合法范围内分别试调用户要求支持方向的增大、缩小以及预期多轴组合；孔列数量变化时须保留连接、对外端口及槽位引用的接口与来源。可确定的问题就地修复并复验，不能唯一判断的设计取舍交由用户确认。`inspectOnly`、文字说明和自行导入的 `verified: true` 不算联动验收。`authoring.geometryVerified` 只认可本服务器实际应用过、修订与校验值一致的结果；继续编辑后需要重新验证。

保存编辑后，平台自动执行原尺寸完整 CAD 检查、增大/缩小/组合试调、部分孔列边界抽查和复验。默认范围为识别方向的 ±10%；应通过 `component_configure_authoring` 设置用户实际要求。明确范围中的变化方向即使未列入 `axes` 也必须测试，额外测试点必须位于明确范围内。每个目标从原尺寸副本独立试算；几何求解失败时尝试一次中间尺寸续算，始终保留锁定、连接和来源限制。所有测试通过后原尺寸结果才以 Agent 修订原子保存，测试尺寸不覆盖交付尺寸。不能确定的关系会返回 `needs_input`，不能实现的目标保留失败，不自动缩小范围。

`authoring` 还包含 `qualification` 和 `deliveryReady`。验收证据绑定文档修订、内容、范围和策略版本；编辑后自动失效重验。发布 API 强制要求有效证据，旧快照和导入标志不能绕过。重启后继续未完成任务。当前机制不调用外部 AI；自动修复限于明确约束内的几何求解，不会自行替换零件或猜测设计意图。有限测试点通过不代表区间内任意尺寸、承载或焊缝等工程要求通过。

每个柱片模板默认必须内置撑杆补齐能力。AI 在制作阶段读取真实孔列和撑杆端口、保存规则并绑定高度，缺规则、遗漏成员或缺少高度绑定时不能通过制作验收与发布。用户使用时只需选择是否自动补齐与目标高度，无需再要求 AI 配置。关闭使用开关不能免除原尺寸、增高与缩短的补齐能力验收。

柱片模板的自然语言需求示例：

```text
制作柱片模板。修改柱片高度时，横撑和斜撑保持原长度、截面和规格，不允许拉伸；高度增加时按新增孔位自动补齐，高度减少时删除不再需要的撑杆；所有撑杆端口必须连接到真实孔位，按指定孔距和余量策略处理。
```

AI 应据此读取真实孔位和撑杆端口，调用 `component_set_brace_generation_rule` 保存规则，并在制作阶段验证增高、缩小和重复试算；用户不需要每次重复粘贴实现细节。仅要求孔位几何定位时明确设置 `connectionMode: "geometry"`，平台校验真实孔心对准及交替斜撑方向；需要正式装配连接时设置 `connectionMode: "mates"` 并检查契约及容量，旧规则默认采用该模式。`component_get_authoring_requirements` 的 `braceConnectionModes` 可重新读取两种用途，缺少契约的正式撑杆连接会在制作检查中提前提示。

多条规则可共用立柱，但横撑、斜撑原型各自只能由一条规则使用。需要同规格原型时新增独立成员并引用同一发布版本，不能复用一个成员或引用规则生成实例。孔列模式须含一个 `{index}` 或 `{index:03d}`，横撑及斜撑孔距均引用正数 mm 参数。写入冲突时 `error.code` 保持稳定，相关错误还返回中文 `message` 和包含规则、成员的 `details`，写入失败不改变草稿。

| 常见失败码 | 制作时处理 |
| --- | --- |
| `BRACE_RULE_PROTOTYPE_CONFLICT` | 为另一条规则添加独立撑杆原型成员，可引用同一发布模板 |
| `BRACE_RULE_MEMBER_ROLE_CONFLICT` | 将立柱和撑杆分成不同成员 |
| `BRACE_RULE_GENERATED_PROTOTYPE` | 用独立原型替换会被重建清理的生成实例 |
| `INVALID_BRACE_RULE_PATTERN` / `BRACE_RULE_PATTERN_INVALID` | 根据真实孔列 ID 填写含单个编号占位符的模式 |
| `INVALID_BRACE_RULE_UNIT` / `BRACE_RULE_UNIT_INVALID` | 高度、余量及横撑、斜撑孔距均使用 mm 参数 |
| `BRACE_RULE_PARAMETER_RANGE` | 调整目标或选型，不覆盖来源模板限制 |
| `BRACE_RULE_NODE_CONFLICT` | 检查是否用相同来源、规格和端口对应关系重复生成同一根撑杆 |

完整分格规则的默认高度试调会选取合法分格尺寸，而非直接使用 ±10% 后的非整格高度；明确填写的范围端点和目标保持原值，不自动改写。

## 使用示例

### Agent 从零制作到交付

1. 调用 `component_get_status` 和 `component_get_authoring_requirements`，确认 `libraryConfigured`（可读来源）和 `publicationStorageConfigured`（发布存储已配置）、理解当前制作要求。组件平台使用已发布零部件；缺少零件来源或真实接口时需先完善来源模板。配置布尔值不代表网络连接已验证。
2. 使用 `component_search_templates` 选型，再用 `component_get_template_authoring_info(publicationId, sha256, parameters?)` 读取真实公开参数、范围与展开接口。旧式 STL 预览仅用于查看模型。
3. `component_create_draft` 后填写定义与设计要求。默认参数为货架示例，须按目标组件及来源参数重新配置，不得盲目沿用或放宽来源限制；可用原子动作移除示例参数并新增实际驱动参数，再用 `component_set_binding` 绑定。附件可经定义补丁提供带校验值的 base64 `evidenceFiles`。
4. 用 `component_add_template_member` 加入零件或已发布子组件，设置位置、角色、参数与连接。正式配合用真实契约，几何保留偏移关系通过 `component_resize_preview.request.design` 明确声明。继承可复用的对外接口；柱片另保存内置撑杆规则及高度绑定。
5. 尽早做原尺寸完整 CAD 试算并处理失败；声明明确的最小/最大尺寸及要求覆盖的测试点，调用 `component_configure_authoring`。禁止为消除失败而锁死报错成员、删约束或缩小用户使用范围。
6. `component_finish_authoring` 后轮询 `component_authoring_status`。状态需达到 `passed` 且当前修订 `deliveryReady: true`。需要中断可用 `component_cancel_authoring`。验收会保存原尺寸并增加修订，写操作前重新取得草稿。
7. `component_validate_draft` 后，按已授权的发布目标调用 `component_publish_draft`。读取 `qualification` 的尺寸测试点与范围、`readiness.templateStatus` 和附件完整性。仅有 JSON 导出不能代替验收发布。
8. 使用 `component_get_publication` 固定 SHA-256 回读并下载校验包；在另一草稿调用 `component_add_template_member(templateKind="component")`，验证可以作为子组件复用。交付时提供发布 ID、版本、哈希、下载地址、测试范围及未完成的工程验算。

本仓库 `backend/tests/test_mcp_authoring_workflow.py` 对上述链路做真实 CAD 集成检查：选型不依赖包内 STL、Agent 制作步骤走 MCP，用户通过 GUI 对应 REST 接受建议、无证据禁止发布、双向尺寸验收、附件校验、发布回读和嵌套复用。只有外部 S3 边界使用内存替身，不替换 CAD 求解器或验收证据。

### 已有草稿编辑

1. 调用 `component_list_drafts`，通过编号找到网页正在编辑的草稿；也可用 `component_create_draft` 新建。
2. 调用 `component_get_draft` 取得 `document.revision`。
3. 调用修改工具并携带当前修订号：

```json
{
  "name": "component_set_parameter",
  "arguments": {
    "draftId": "从草稿列表取得的编号",
    "expectedRevision": 1,
    "parameterId": "componentLength",
    "value": 3200
  }
}
```

4. 修改成功表示建议已保存：响应中的 `document` 和 `checks` 仍对应当前已保存草稿，`proposal` 含 `id`、`baseRevision`、`status: "pending"` 和逐字段 `items`。等待用户在网页接受或拒绝，再用 `component_get_draft` 读取实际修订继续制作。不要把待审建议当成已执行，也不要假定修订已增加。
5. 调用 `component_validate_draft` 检查，按实际需求配置范围；调用 `component_finish_authoring`，轮询 `component_authoring_status` 到终态。只有 `deliveryReady: true` 才标记制作完成；自动保存可能增加修订，下次写入前重新读取草稿。`component_export_draft` 可导出未完成草稿，不等于完成验收。

普通数值参数按当前参数范围及绑定成员的有效范围约束，整数绑定按整数处理。几何模式下受约束的尺寸修改会要求使用几何联动。空草稿缺少成员和对外接口会失败。几何联动检查仅在真实 CAD 试算并应用验证结果后通过，其他情况下为 `pending`；规则执行仍为 `pending`。

## 网页同步

柱片规则受几何锁定约束：`RESIZE_LOCK_CONFLICT` 表示新高度与已锁定的立柱长度或撑杆实例冲突。AI 应说明具体冲突，按用户设计选择修改高度或锁定，不能自行解除锁定。试算结果的 `changes` 记录已有成员调整，`structureChanges.added/removed` 记录新增、移除成员，应用前应核对这两部分。

网页通过 URL `?draft=` 或本机上次选择打开草稿；没有草稿时创建一份。草稿编号保存在 URL 与浏览器本地，内容存于后端 SQLite，定义阶段可选择组件。Agent 通过 MCP 的 `component_list_drafts`、`component_get_draft` 和修改工具定位并编辑草稿，网页自动同步当前草稿。刷新页面和重启后端不会丢失已保存内容。

网页可见时每两秒读取最新状态，窗口重新聚焦时也会读取。编辑期间立即显示本地输入、串行保存；未保存操作不会被轮询覆盖。同步检查成功后显示后端验证结果；保存期间显示的是本地预检查。

MCP 对已有草稿的普通编辑、批量编辑、选型确认、装配操作、几何应用/撤销以及验收范围配置均先保存为待审建议，不改动当前文档或启动该建议的验收。GUI 在定义和其他制作阶段展示前后差异及“接受建议 / 拒绝建议”。接受在事务内按字段合并，并记录 `actor: "agent"`；拒绝不增加文档修订。批量动作作为一个建议、一个修订处理。

`component_get_draft` 的 `proposals` 包含全部待审建议及最近已处理建议，`agentHistory` 提供最近 50 次 Agent 修改及 `canUndo / undoneRevision`。网页的“撤销这次修改”只反向合并对应字段，保留后续无关编辑；同字段修改或新引用依赖会返回 `AGENT_REVIEW_CONFLICT`，整次操作不执行。接受、拒绝、撤销请求支持安全重试；后端重启后建议和撤销数据仍保留。升级前没有保存撤销快照的历史仅可查看。

新建草稿的初始化仍直接创建独立草稿；自动制作验收保留原来的自动修复和保存行为，其产生的 Agent 修订也保存独立撤销快照。发布、发布库维护、任务取消等仍使用各自的已有流程。MCP 没有自我审批工具；GUI 审阅接口只供网页操作。此机制用于工作流分工，REST 接口的访问控制仍由部署环境负责。

网页手动编辑优先。Agent 先保存而网页仍基于旧修订提交时，后端仅在全部中间修订均有完整记录且均来自 Agent 时，将网页提交的动作应用于最新草稿：同一字段以用户值为准，其他字段保留 Agent 修改。用户先保存时，过期的 MCP 写入仍返回 `REVISION_CONFLICT`，`isError` 为 true，`structuredContent.error.current` 携带最新草稿。Agent 不得自动换用最新修订覆盖用户输入；重新读取后应核对并由用户决定。用户优先针对并发旧修订编辑，不会永久锁定用户曾改过的字段。

网页空闲时自动同步建议和修改记录，差异面板展示来源修订、时间、中文字段名以及修改前后的值。最近最多展示 50 次已应用 Agent 修订；待审建议不随“收起记录”消失。其他网页的修改不会标为 Agent。变更记录保存在 SQLite，升级前的历史不能追溯生成。

其他网页用户冲突、历史不完整、过期的重置动作仍返回 `REVISION_CONFLICT`。Agent 删除了用户正在编辑的对象或其引用时返回 `EDIT_TARGET_REMOVED`；其他结构冲突返回 `EDIT_STRUCTURE_CONFLICT`。这些情况不会假装保存成功，网页保留本页输入，暂停保存，提供“下载本地未保存副本”和“放弃未保存内容并重新读取”。本地副本是完整 `ComponentDocument`，可通过创建草稿工具的 `document` 参数恢复；导出工作流不将未保存副本当成共享草稿。网络失败可重试，但仍携带原修订号，防止响应丢失后重复覆盖。导出等待待保存队列完成；保存失败不会导出旧版本。关闭页面前若仍有未保存内容，浏览器会提示。

## REST 与检查

同一业务服务也提供：

```text
GET/POST /api/component-drafts
GET      /api/component-drafts/{draftId}
POST     /api/component-drafts/{draftId}/actions
POST     /api/component-drafts/{draftId}/proposals/{proposalId}/accept
POST     /api/component-drafts/{draftId}/proposals/{proposalId}/reject
POST     /api/component-drafts/{draftId}/agent-changes/{revision}/undo
GET      /api/component-drafts/{draftId}/validation
GET      /api/component-drafts/{draftId}/export
GET/POST/DELETE /api/component-drafts/{draftId}/qualification
PUT      /api/component-drafts/{draftId}/qualification/config
```

编辑请求为 `{ "expectedRevision": 1, "action": { "type": "definition.patch", "patch": { "name": "新名称" } } }`。完整模型和动作 schema 见 `/docs`。

接受、拒绝和独立撤销的 body 为 `{ "expectedRevision": 当前草稿修订号 }`。同字段修改、引用依赖或不合法的组合返回 HTTP 409 `AGENT_REVIEW_CONFLICT` 及字段详情；过期修订返回 `REVISION_CONFLICT`。制作示例每次草稿写入后都应等待 GUI 审阅，再继续依赖该结果的步骤。

`GET /api/component-drafts/{id}?afterRevision=5` 返回当前文档及 R5 之后最近最多 50 条 `changes`，`changesTruncated` 表示较早的变更被省略。每条记录包含 `actor`（`user`/`agent`）、`fromRevision`、`revision`、`createdAt` 和 `items`（`path`、`label`、`kind`、`before`、`after`）。来源由 REST/MCP 服务入口决定，不接受请求自行声明。保存响应额外提供 `reconciled`，表示应用过用户优先规则。全部检查和记录在同一 SQLite 事务中执行。

运行 `npm test`、`npm run build` 和 `.venv\Scripts\python.exe -m unittest discover -s backend/tests -v`。测试覆盖真实 SQLite 并发、后端重建后的持久化、前后端兼容、网页保存竞态、MCP 初始化/发现/调用、令牌和上游错误，以及官方 SDK 客户端连接临时真实 HTTP 服务的双向共享草稿链路。所有写入测试使用临时数据库。
