import type { ComponentDocument } from "./component.ts";
import { isValidComponentCode } from "./componentCode.ts";

export function selectionConfirmed(document: ComponentDocument): boolean {
  if (document.uprightFrame) return document.uprightFrame.step === 'complete'
    && ['frame-column-left', 'frame-column-right'].every(id => document.assembly.members.some(m => m.id === id));
  const plan = document.assemblyPlan;
  if (!plan) return true;
  const ids = Object.values(plan.positionMemberIds);
  return Boolean(plan.recipeId && plan.confirmedSelectionHash && ids.length
    && new Set(ids).size === ids.length && Object.keys(plan.selections).length === ids.length
    && Object.entries(plan.positionMemberIds).every(([positionId, id]) => {
      const actual = document.assembly.members.find(m => m.id === id)?.template;
      const expected = plan.selections[positionId]?.template;
      return actual && expected && actual.publicationId === expected.publicationId && actual.templateId === expected.templateId
        && actual.version === expected.version && actual.sha256.toLowerCase() === expected.sha256.toLowerCase();
    }) && document.assembly.members.every(member => ids.includes(member.id) || member.generatedBy));
}

export function canEnterStage(document: ComponentDocument, next: string, saveState?: { dirty?: boolean; status?: string; codeUnique?: boolean }) {
  const fail = (reason: string) => ({ allowed: false, reason });
  if (next === "definition" || !document.assemblyPlan) return { allowed: true, reason: "" };
  if (!document.assemblyPlan.recipeId) return fail("请先选择立柱或横梁组件模板。");
  if (!document.definition.name.trim() || !isValidComponentCode(document.definition.code) || saveState?.codeUnique === false) {
    return fail("请填写组件名称和有效且唯一的编码。");
  }
  if (saveState?.dirty || saveState?.status && saveState.status !== "ready") return fail("请等待当前修改保存成功。");
  if (next !== "assembly" && !selectionConfirmed(document)) return fail("请先为全部预设位置选择零件，并确认选型。");
  return { allowed: true, reason: "" };
}
