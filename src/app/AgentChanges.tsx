import type { DraftChange, SharedDraftState } from "./sharedDraft";

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "无";
  if (value === "") return "（空）";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function Diff({ items }: { items: DraftChange['items'] }) {
  return <>{items.map((item, index) => <div className="agent-change-item" key={index}>
    <b>{item.label}</b><small>{item.kind === "added" ? "新增" : item.kind === "removed" ? "删除" : "修改"}</small>
    <div className="agent-change-values"><div><span>修改前</span><pre>{formatValue(item.before)}</pre></div>
      <div><span>修改后</span><pre>{formatValue(item.after)}</pre></div></div>
  </div>)}</>;
}

export function AgentChanges({ shared, onDismiss, onReview, onUndo }: {
  shared: SharedDraftState; onDismiss: () => void;
  onReview: (id: string, decision: "accept" | "reject") => void; onUndo: (revision: number) => void;
}) {
  const proposals = shared.proposals || [];
  if (!shared.agentChanges.length && !proposals.length && !shared.reviewError) return null;
  const disabled = shared.reviewBusy || shared.dirty || shared.status !== 'ready';
  return <section className="agent-changes" aria-label="Agent 修改差异">
    <div className="agent-change-heading"><strong role="status">Agent 建议与修改记录</strong>
      {!!shared.agentChanges.length && <button type="button" className="ghost" onClick={onDismiss} aria-label="收起已应用的 Agent 修改记录">收起记录</button>}</div>
    <p>待审建议在你接受后保存。可单独撤销已应用的修改；字段或引用发生冲突时会保留当前内容。</p>
    {shared.dirty && <p>正在保存本页输入，保存完成后可以审阅。</p>}
    {shared.reviewBusy && <p role="status">正在处理，请稍候…</p>}
    {shared.reviewError && <p role="alert">{shared.reviewError}</p>}
    <div className="agent-change-list">{proposals.map(proposal => <details key={proposal.id} open={proposal.status === 'pending'}>
      <summary>{proposal.kind === 'config' ? '验收范围建议' : '草稿修改建议'} · 基于 R{proposal.baseRevision} · {proposal.status === 'pending' ? '待审阅' : proposal.status === 'accepted' ? `已接受 R${proposal.resolvedRevision}` : '已拒绝'}</summary>
      <Diff items={proposal.items}/>
      {proposal.status === 'pending' && <div className="agent-review-actions">
        <button type="button" className="primary" disabled={disabled} onClick={() => onReview(proposal.id, 'accept')}>接受建议</button>
        <button type="button" className="ghost" disabled={disabled} onClick={() => onReview(proposal.id, 'reject')}>拒绝建议</button>
      </div>}
    </details>)}</div>
    {shared.changesTruncated && <p>仅展示最近的修改记录，更早的差异未在此展开。</p>}
    <div className="agent-change-list">{shared.agentChanges.map(change => <details key={change.revision} open>
      <summary>Agent · R{change.fromRevision} → R{change.revision}<time dateTime={change.createdAt}>{new Date(change.createdAt).toLocaleTimeString("zh-CN")}</time></summary>
      <Diff items={change.items}/>
      {change.undoneRevision ? <p>已在 R{change.undoneRevision} 撤销</p>
        : change.canUndo ? <button type="button" className="ghost" disabled={disabled} onClick={() => onUndo(change.revision)}>撤销这次修改</button>
        : <p>此记录未保存独立撤销快照。</p>}
    </details>)}</div>
  </section>;
}
