import type { PositionSelection } from '../domain/component';
import type { FramePreview, UprightFrame } from '../domain/uprightFrame';
import type { DraftEnvelope } from '../app/sharedDraft';
import type { MemberParameterDefinition, Vector3 } from '../domain/component';

export type FramePartOptions = { parameters: MemberParameterDefinition[]; bounds: [Vector3, Vector3]; holes: Array<{ id: string; series: string; center: Vector3; normal: Vector3 }> };
export class FrameError extends Error {
  constructor(message: string, public details: Partial<FramePreview['summary']> & { portId?: string } = {}) { super(message); }
}
async function request<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const result = await response.json();
  if (!response.ok) throw new FrameError(result.error?.message || (result.error?.code === 'REVISION_CONFLICT'
    ? '草稿已更新，请重新读取后再确认。' : result.error?.code) || '柱片请求失败', result.error?.details?.[0]);
  return result;
}
export const framePartOptions = (selection: PositionSelection, signal?: AbortSignal) => request<FramePartOptions>('component-selection/frame-part', selection, signal);
export const frameRequest = <T extends FramePreview | DraftEnvelope>(draftId: string, revision: number, plan: UprightFrame, apply = false, memberId?: string, releasePorts: string[] = []) =>
  request<T>(`component-drafts/${encodeURIComponent(draftId)}/upright-frame/${apply ? 'apply' : 'preview'}`, { expectedRevision: revision, plan, memberId: memberId || null, releasePorts });
