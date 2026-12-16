import type { ReactNode } from "react";
import { Download } from "lucide-react";
import { STAGES } from "./stages";
import type { StageId } from "./stages";

type Props = {
  stage: StageId;
  onStageChange: (stage: StageId) => void;
  onNew: () => void;
  onExport: () => void;
  library: ReactNode;
  viewport: ReactNode;
  definitionContent: ReactNode;
  inspector: ReactNode;
  componentName: string;
  componentCode: string;
  message: string;
  revision: number | null;
  actionsDisabled?: boolean;
  stageAccess?: (stage: StageId) => { allowed: boolean; reason: string };
};

export function WorkspaceLayout({ stage, onStageChange, onNew, onExport, library, viewport, definitionContent, inspector, componentName, componentCode, message, revision, actionsDisabled, stageAccess }: Props) {
  return <div className="app">
    <header className="topbar"><div className="brand"><div className="brand-mark">R</div><div><b>组件模板生成器</b><span>Component Template Studio · 第一版</span></div></div>{revision !== null && <div className="active-component"><small>当前编辑组件</small><strong>{componentName || "未命名组件"}</strong>{componentCode && <span>{componentCode}</span>}</div>}<div className="top-actions">{stage !== "definition" && <button className="ghost" disabled={actionsDisabled} onClick={onNew}>新建</button>}<button className="primary" disabled={actionsDisabled} onClick={onExport}><Download size={16}/>导出模板</button></div></header>
    <nav className="stagebar" aria-label="组件模板七阶段">{STAGES.map((item, index) => <button key={item.id} className={item.id === stage ? "active" : ""} aria-current={item.id === stage ? "step" : undefined} disabled={Boolean(stageAccess && !stageAccess(item.id).allowed)} title={stageAccess?.(item.id).reason} onClick={() => onStageChange(item.id)}><span>{index + 1}</span>{item.label}</button>)}</nav>
    <main className={`layout${stage === "definition" ? " layout-definition" : ""}`}>
      {stage === "definition" ? <section className="definition-workspace" aria-label="组件定义">{definitionContent}</section>
        : <><aside className="sidebar library">{library}</aside>{viewport}</>}
      {stage !== "definition" && <aside className="sidebar inspector">{inspector}</aside>}
    </main>
    <footer className="statusbar"><span><i className="status-dot"/>{message}</span>{revision !== null && <span>当前编辑：组件模板草稿 R{revision}</span>}</footer>
  </div>;
}
