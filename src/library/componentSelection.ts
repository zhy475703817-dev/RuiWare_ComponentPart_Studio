import type { MemberParameterDefinition, PositionSelection } from "../domain/component";
import type { PublishedTemplate } from "./publishedLibrary";
import type { DraftEnvelope } from "../app/sharedDraft";

export type ComponentRecipe = {
  id: "upright-frame" | "beam"; version: 1; label: string;
  positions: Array<{ id: string; label: string; family: string; required: boolean }>;
};
export type SelectionOptions = {
  publication: PublishedTemplate; family: string; parameters: MemberParameterDefinition[];
  variants: Array<{ id: string; name: string; purpose?: string; overrides: PositionSelection["parameterValues"]; selectable: boolean; reason: string }>;
};

export async function selectionRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/${path}`, init);
  const body = await response.json();
  if (!response.ok) {
    const messages: Record<string, string> = {
      SELECTION_INCOMPLETE: "请为所有必需位置选择零件。", SELECTION_FAMILY_MISMATCH: "所选零件类型与位置不符。",
      REVISION_CONFLICT: "草稿已更新，请重新读取后确认。", PARAMETER_INVALID: "规格参数不符合模板要求。",
      PARAMETER_UNKNOWN: "所选规格包含不可编辑的参数。", SELECTION_VARIANT_INVALID: "该规格不存在或不支持选用。",
      ASSEMBLY_GEOMETRY_UNAVAILABLE: "所选参数无法生成真实模型，请检查规格。",
    };
    throw new Error(body.error?.message || messages[body.error?.code] || "选型请求失败，请检查连接后重试。");
  }
  return body as T;
}

export const fetchRecipes = (signal?: AbortSignal) => selectionRequest<{ items: ComponentRecipe[] }>("component-recipes", { signal });
export const fetchSelectionParts = (family: string, signal: AbortSignal) => selectionRequest<{ items: PublishedTemplate[]; unclassifiedCount: number }>(`component-selection/parts?family=${encodeURIComponent(family)}`, { signal });
export const fetchSelectionOptions = (template: Pick<PublishedTemplate, "publicationId" | "sha256">, signal: AbortSignal) => selectionRequest<SelectionOptions>(`component-selection/parts/${encodeURIComponent(template.publicationId)}/options?sha256=${template.sha256}`, { signal });
export const confirmSelection = (draftId: string, expectedRevision: number) => selectionRequest<DraftEnvelope>(`component-drafts/${encodeURIComponent(draftId)}/selection/confirm`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedRevision }),
});
