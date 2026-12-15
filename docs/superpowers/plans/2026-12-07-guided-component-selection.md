# 固定组件模板与引导式零件选型 Implementation Plan

> **For agentic workers:** Execute inline using executing-plans after the user authorizes implementation. Do not dispatch subagents or commit changes unless separately authorized. Steps use checkbox syntax for tracking.

**Goal:** 新建组件先选立柱或横梁模板，再为固定位置选择真实零件模板及规格，选型确认后继续接口、参数、规则、验证和发布。

**Status:** 已实现。下方保留原实施计划；实际测试组织及验证结果见文末。

**Architecture:** 保留 React + FastAPI + SQLite + CAD 引擎及现有发布包。后端维护两套固定组成目录，前端通过接口读取；选型草稿进入工程文档，确认时复用固定版本来源加载并在一次修订事务中建立真实成员。REST 与 MCP 使用相同业务函数。

**Tech Stack:** React、TypeScript、FastAPI、Pydantic、SQLite、现有 MinIO 访问与 CAD 重建。

**Spec:** 本文“已确认产品范围”和“数据与接口契约”是本计划的设计依据，来自本次对话已确认需求。

## 已确认产品范围

- 立柱组件采用柱片结构：立柱1、立柱2、横撑原型、斜撑原型。横撑、斜撑各选一种模板和规格，重复实例数量由后续高度和内置补齐规则计算。
- 横梁组件：梁体1、柱爪1（左端）、柱爪2（右端）。两端名称确定为柱爪。
- 固定的是位置及允许零件种类，具体模板、规格由用户选择。同一模板允许重复用于不同位置，最终成员 ID 各自独立。
- 种类是一级目录；种类下按零件模板展开真实尺寸规格。发布版本不作为尺寸规格。
- 所有必需位置选完并成功确认后，允许进入下一阶段；允许返回定义、装配阶段修改。
- 选型确认不代表自动装配、几何验收或承载验算完成；继续复用现有 CAD、制作验收和发布门槛。

## Global Constraints

- 不新增 npm 或 Python 依赖，不引入数据库服务或模板管理后台。
- 不将新选型位置复用为已有 ComponentSlot；已有槽位用于接口替换契约，语义保持不变。
- 后端是类型、参数、固定版本与确认状态的权威；前端禁用按钮不能代替服务端校验。
- 发布引用固定 publicationId、templateId、version、sha256；不覆盖原发布包，不静默切换版本。
- 旧草稿、旧发布包不自动添加新字段，不因读取而改变验收哈希或被强制转换成新流程。
- 不按名称、编码包含某个中文词就断定零件种类；不能确定的模板不进入受限位置候选。
- 不凭名称构造接口、镜像零件、安装位置或连接关系。左右件兼容性缺少明确声明时交由后续装配复核。
- 不硬编码未由真实零件定义支持的尺寸范围、规格、孔距或材料。
- 不把清理备份、密钥、缓存、前端选中状态写入组件发布文档。

## 数据与接口契约

### 固定组成目录

`backend/app/components/component_recipes.py` 维护 recipe ID、version 和 position 定义；前端只消费 GET 响应。

```python
RECIPES = {
    "upright-frame": {
        "id": "upright-frame", "version": 1, "label": "立柱组件",
        "positions": [
            {"id": "column-1", "label": "立柱1", "family": "upright", "required": True},
            {"id": "column-2", "label": "立柱2", "family": "upright", "required": True},
            {"id": "horizontal-prototype", "label": "横撑", "family": "horizontal-brace", "required": True},
            {"id": "diagonal-prototype", "label": "斜撑", "family": "diagonal-brace", "required": True},
        ],
    },
    "beam": {
        "id": "beam", "version": 1, "label": "横梁组件",
        "positions": [
            {"id": "beam-1", "label": "梁体1", "family": "beam-body", "required": True},
            {"id": "claw-1", "label": "柱爪1（左端）", "family": "column-claw", "required": True},
            {"id": "claw-2", "label": "柱爪2（右端）", "family": "column-claw", "required": True},
        ],
    },
}
```

`recipe.version` 随组成规则变化升级，已选草稿保持原版本。第一版只提供这两套内置定义。

### 工程文档

`ComponentDocument` 新增可选 `assemblyPlan`，只有启用新流程的草稿才序列化此字段。Pydantic 序列化沿用现有“原来缺省则不补字段”的兼容做法。

```typescript
type AssemblyPlan = {
  recipeId: "upright-frame" | "beam";
  recipeVersion: 1;
  selections: Record<string, {
    template: PartTemplateReference;
    variantId?: string;
    parameterValues: Record<string, ParameterValue>;
  }>;
  positionMemberIds: Record<string, string>;
  confirmedSelectionHash: string | null;
};
```

- 选择时保存 selections，不立即向已确认装配里增删实体，刷新后能继续选。
- positionMemberIds 由服务端确认操作产生，绑定业务位置与实体成员，避免依赖显示名称定位。
- confirmedSelectionHash 由服务端根据 recipe/version、选定发布引用及规格参数计算；不接受调用方自行声明已确认。
- 选型修改使确认失效；确认前保留上次已确认装配，页面明确标记存在未应用选型。
- 常规位姿、连接编辑与合法的组件尺寸联动保留选型身份；零件替换、必需成员删除、固定规格变化使确认失效。后续尺寸联动继续独立触发几何重验。
- 导出、导入、发布、模型撤销、嵌套读取都需透传 assemblyPlan；旧文档缺省保持不变。新版包中的新字段要求读取端升级，不能承诺旧版严格模型读取新版字段。

### 业务入口

以下是新增的拟定接口，不表示当前已经存在：

| 入口 | 输入/输出 |
| --- | --- |
| GET /api/component-recipes | 返回两套组成及其版本、位置和种类 |
| GET /api/component-selection/parts?family=... | 返回活动发布目录中该种类候选，按 templateId 组织 |
| GET /api/component-selection/parts/{id}/options?sha256=... | 返回固定版本的真实 variants、公开参数、范围和可选值 |
| assemblyPlan.recipe.set 动作 | recipeId、recipeVersion；创建或设置尚未选型的新草稿 |
| assemblyPlan.selection.set 动作 | positionId、固定版本引用、variantId、parameterValues；持久化一次选择 |
| POST /api/component-drafts/{id}/selection/confirm | expectedRevision；服务端校验并原子建立成员、位置绑定和确认状态 |

更改已有成员的组件类型时，第一版引导新建对应类型草稿，不静默清空原组件。

## 实施任务

### Task 1：固定组成目录及兼容模型

**Files:** 新建 `backend/app/components/component_recipes.py`；修改 `models.py`、`service.py`、`router.py`、`src/domain/component.ts`、`componentReducer.ts`；新增 `backend/tests/test_component_recipes.py` 和共享动作向量。

**Interfaces:** `RECIPES`；`recipe(recipe_id, version) -> dict`；`AssemblyPlan`；两个 assemblyPlan 动作。REST 目录和前端模型保持相同 position ID。

- [ ] 先新增组成目录测试，明确四个和三个必需位置，横梁端部统一为柱爪。

```python
import unittest
from backend.app.components.component_recipes import recipe

class RecipeTests(unittest.TestCase):
    def test_beam_has_three_required_positions(self):
        item = recipe("beam", 1)
        self.assertEqual([p["id"] for p in item["positions"]], ["beam-1", "claw-1", "claw-2"])
        self.assertTrue(all(p["required"] for p in item["positions"]))
```

- [ ] 运行 `.venv\Scripts\python.exe -m unittest backend.tests.test_component_recipes -v`，确认因为目录不存在而失败。
- [ ] 用上面的 RECIPES 实现查询、未知 recipe/version 拒绝；实现可选字段及两端 reducer 动作。动作引用不存在位置时拒绝，选型动作不能修改端口或装配实体。
- [ ] 增加旧文档序列化不补字段、导入导出保留字段、动作一次修订、错误回滚的测试；复用既有跨语言 fixture 测试框架。
- [ ] 运行新测试、组件动作契约测试和 `npm test`。

### Task 2：零件分类与规格候选

**Files:** 新建 `backend/app/components/selection_catalog.py`、`backend/app/components/part_families.json`；扩展 router；前端新增 `src/library/componentSelection.ts`；测试 `backend/tests/test_selection_catalog.py`。

**Interfaces:** `list_selection_parts(state, family) -> dict`；`selection_options(state, publication_id, sha256) -> dict`；响应含模板引用、family、真实规格及公开参数定义。

- [ ] 写候选筛选测试：横梁不出现立柱/撑杆，柱爪位置只出现柱爪；不同发布版本不伪装成不同尺寸。
- [ ] 写无效 sha256、非法参数、未知规格、未分类模板不可选的失败测试，并先运行观察失败。
- [ ] 核对当前真实发布包已有的产品种类及 variants 字段。制造工艺分类不能直接当产品种类；缺产品分类的历史模板，在 part_families.json 按稳定 templateId 明确映射。不能确认的标为未分类，待补资料，不猜测、不重写原发布包。
- [ ] 规格选项复用 reconstruction 的固定版本校验、公开参数和实际 variants；只展示模板已声明的规格，不生成参数笛卡尔积。连续参数按既有上下限和类型输入。
- [ ] 优先读现有缓存和活动目录；展开单个模板时再读取规格信息，不在每次点击时扫描全部 MinIO 或预建全部规格 CAD。
- [ ] 运行新候选测试及既有模板重建/发布库测试。

### Task 3：保存选型及原子确认

**Files:** 新建 `backend/app/components/selection.py`；局部调整 `assembly.py` 的成员构建复用边界、repository/service/router；测试 `backend/tests/test_component_selection.py`。

**Interfaces:** `confirm_selection(app, draft_id, expected_revision, *, actor) -> dict`；复用来源读取和 CAD 计算，确认操作只在最终一步保存一次。

- [ ] 写缺位置、类型不符、参数非法、来源包失效、修订过期全部不改变装配的测试；同模板两次选中生成独立 member ID。
- [ ] 写确认重复调用不重复加入成员、三个横梁位置确认成功只增加一次修订的测试，先运行确认失败。
- [ ] 从 add_template_member 提取实际成员构建步骤供两条路径复用；不要循环调用会各自保存的 add_template_member。
- [ ] 在内存候选文档构造全部成员，保留实际接口、规格参数及来源版本；构造失败不保存半套实体。
- [ ] repository 在提交事务中严格检查 expectedRevision；此复合操作不能沿用普通用户动作跨 Agent 修订的自动重放规则。
- [ ] 维护 positionMemberIds 和服务端确认哈希；未变化位置保留成员标识，替换位置通过既有关联清理处理。重试相同已确认选型返回现有结果，不重复加入。
- [ ] 更新 validate_component、制作检查及发布门槛：新流程未确认时报告待选型，后台不对不完整选型反复启动 CAD；旧流程行为保持。
- [ ] 确认仅生成真实选型成员和可展示的初始位置，不伪造装配完成。柱爪对齐、撑杆孔位与补齐规则仍由现有实际接口流程处理。
- [ ] 运行组件动作、撤销、附件、确认与制作验收相关测试。

### Task 4：定义和装配界面及阶段限制

**Files:** 修改 `DefinitionStage.tsx`、`AssemblyStage.tsx`、`App.tsx`、`useComponentWorkspace.ts`、`WorkspaceLayout.tsx`；新增 `src/stages/ComponentPartSelection.tsx`、`src/domain/selectionProgress.ts`；扩展现有样式和前端测试。

**Interfaces:** `canEnterStage(document, nextStage, saveState)` 返回可进入标记和中文原因；ComponentPartSelection 以 recipe、selections、候选目录渲染并通过工作区提交选型。

- [ ] 为定义不完整、未确认选型、已确认、选型失效、旧草稿写阶段访问测试并观察失败。
- [ ] 定义页增加两个组件类型选项；名称非空、编码合法且唯一、类型已选择并成功保存后允许装配。负责人、附件等第一版继续沿用现有可选性。
- [ ] 装配页显示位置、规格和已选进度；点击位置过滤种类，展开模板看规格，并能单件预览。提供“柱爪2沿用柱爪1选型”等快捷操作，仍创建独立实例。
- [ ] 确认按钮调用后端确认服务；成功响应后更新草稿，再允许进入后续阶段。保存失败显示可重试状态，不显示已确认。
- [ ] 顶部导航、底部下一步、URL 阶段恢复共用同一访问函数，刷新页面不能绕过。始终允许返回已可访问的前面阶段。
- [ ] 新流程的自由新增/删除入口遵守位置限制；旧草稿保留原入口。更换规格显示需要重新确认，常规位姿和合法尺寸联动不强制重新选型。
- [ ] 人工验证刷新保留选型、两柱爪复用、缺位提示、确认后推进、返回更换、URL 恢复；检查模型预览和草稿切换。
- [ ] 运行 `npm test`、`npm run build` 并记录结果。

### Task 5：MCP 共用入口和文档

**Files:** 修改 `backend/app/mcp/component_tools.py`、`assembly_tools.py`、`authoring.py`、`edit_tools.py`；文档 `docs/MCP.md`、`docs/CODE-ARCHITECTURE.md`、README；测试 `backend/tests/test_mcp_selection.py`。

**Interfaces:** 新工具读取 recipe、读取候选和规格、确认选型；普通选型保存复用两个新的动作。所有工具调用 Task 1–3 的相同业务入口。

- [ ] 写 MCP 与 REST 选型结果一致、actor 分别为 agent/user、缺位置不能确认和直接发动作不能伪造确认的测试并观察失败。
- [ ] 注册组成/候选/规格读取及确认工具，新增工具按读写声明；固定位置的存在性、类型和确认校验不能依赖提示词。
- [ ] 修改制作要求，引导 AI 先选 recipe、按位置选型、确认后再做连接/参数/验收。现有旧草稿工作流继续可用。
- [ ] 文档说明旧草稿兼容、分类映射、规格来源、左右件、选型确认与几何验收边界，以及新接口和 MCP 工具。
- [ ] 运行 `.venv\Scripts\python.exe -m unittest discover -s backend/tests -v`、`npm test`、`npm run build`、`git diff --check`；保存日志，报告实际结果。

## 最终验收场景

1. 新建横梁，定义选择横梁，填完必要信息后看到梁体1、柱爪1、柱爪2。
2. 点击柱爪位置，只出现被明确分类为柱爪的候选；展开规格能看到真实尺寸与固定版本。
3. 同一柱爪模板、同一规格选两次，确认后形成两个独立成员；再次确认不会增加第三个柱爪。
4. 缺任一必需位置、保存失败或版本冲突，确认不成功，后续阶段不可推进。
5. 新建立柱组件，显示两根立柱及两种撑杆原型；后续按真实孔位规则生成重复撑杆，参数调整不重复累积。
6. 刷新、切换草稿、返回定义、导出导入及重新发布，组成类型和位置选型保持。
7. MCP 能完成同一选型流程，不能通过批量动作伪造已确认状态。
8. 旧草稿和旧包读取不增加新字段、不被强制套用模板、不因本次模型升级损坏已有验收哈希。

## 实施范围说明

本计划包含两种固定组件组成、分类规格选择、持久化确认和阶段限制。用户的下一阶段仍使用现有连接、参数、撑杆补齐、CAD 验收和发布能力。若要求选型确认时自动完成整套定位及所有撑杆规则，还需先为真实零件建立可验证的接口角色映射；该能力不由本次选型确认推断。

## 实施结果

- 两套固定组成、明确类型映射、源包真实规格、选型持久化和后端原子确认已接入。
- 网页新建草稿采用引导流程；旧草稿保持原流程。阶段导航、下一步与 URL 恢复共用访问检查。
- 四个新增 MCP 工具复用 REST 业务入口，当前共 70 个工具。新选型动作通过已有批量动作入口保存。
- 成员构建复用 assembly.build_part_member，最终提交复用仓储严格修订事务；未添加依赖。
- 测试集中在 backend/tests/test_component_selection.py 与 tests/component-selection.test.mjs，未按原计划拆分为多个细小测试文件。
- 后端全量回归 313 项通过；收尾的选型/动作/撤销定向测试 16 项通过，最后的排队验收取消回归 1 项通过。后两次针对全量运行后新增或调整的行为，不重复全量 CAD 测试。
- 全部前端测试 164 项通过，TypeScript 与 Vite 生产构建通过。构建仍有现有的大体积 bundle 提示。
- 独立测试服务使用正式缓存零件包的副本和内存对象存储，未操作正式草稿和共享发布库。浏览器验证横梁三成员、立柱四成员、模板复用后的独立实例、规格刷新保留、URL 阶段限制、后续阶段访问和真实模型加载，页面无脚本错误。
- README、架构文档和 MCP 文档已更新。代码与构建产物保留在工作区，不自动提交或推送。
