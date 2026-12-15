"""Guided component selection, shared with the web workbench."""
from typing import Annotated, Literal
from pydantic import Field
from mcp.types import CallToolResult, ToolAnnotations

from ..components.component_recipes import RECIPES
from ..components.selection import confirm_selection
from ..components.selection_catalog import list_selection_parts, selection_options


def register(mcp, app, invoke):
    readonly = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
    write = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)

    @mcp.tool(annotations=readonly, structured_output=False)
    async def component_get_recipes() -> CallToolResult:
        """读取立柱、横梁两套固定组件模板及必需选型位置。"""
        return await invoke(lambda: {'items': list(RECIPES.values()), 'count': len(RECIPES)})

    @mcp.tool(annotations=readonly, structured_output=False)
    async def component_get_selection_parts(family: Literal['upright', 'horizontal-brace', 'diagonal-brace', 'beam-body', 'column-claw']) -> CallToolResult:
        """按预设位置的零件种类读取候选；同一模板可用于多个位置。"""
        return await invoke(list_selection_parts, app.state, family)

    @mcp.tool(annotations=readonly, structured_output=False)
    async def component_get_selection_options(publicationId: str, sha256: Annotated[str, Field(pattern=r'^[a-fA-F0-9]{64}$')]) -> CallToolResult:
        """读取固定版本真实规格、公开参数与范围。发布版本不是尺寸规格。"""
        return await invoke(selection_options, app.state, publicationId, sha256)

    @mcp.tool(annotations=write, structured_output=False)
    async def component_confirm_selection(draftId: str, expectedRevision: Annotated[int, Field(strict=True, ge=1)]) -> CallToolResult:
        """校验所有位置的类型、固定版本和规格，原子建立独立成员；重复确认不重复加入。选型确认不代表几何装配完成。"""
        return await invoke(confirm_selection, app, draftId, expectedRevision, actor='agent')
