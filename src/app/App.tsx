import { Copy, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PublishedTemplateLibrary } from "../library/PublishedTemplateLibrary";
import type { PublishedTemplate } from "../library/publishedLibrary";
import type { InterfaceSelection, ResolvedPartInterface } from "../domain/component";
import { ComponentViewport } from "../viewport/ComponentViewport";
import { DefinitionStage } from "../stages/DefinitionStage";
import { AssemblyStage } from "../stages/AssemblyStage";
import { ComponentPartSelection } from "../stages/ComponentPartSelection";
import { UprightFrameWizard } from "../stages/UprightFrameWizard";
import { FrameOverlay } from "../viewport/FrameOverlay";
import type { FrameHole, FramePreview, FrameSummary } from "../domain/uprightFrame";
import { InterfacesStage } from "../stages/InterfacesStage";
import { ParametersStage } from "../stages/ParametersStage";
import { HardwareSummary } from "../stages/HardwareSummary";
import { RulesStage } from "../stages/RulesStage";
import { ValidationStage } from "../stages/ValidationStage";
import { PublishStage } from "../stages/PublishStage";
import { WorkspaceLayout } from "./WorkspaceLayout";
import { useComponentWorkspace } from "./useComponentWorkspace";
import { useGeometryResize } from "./useGeometryResize";
import { useQualification } from "./useQualification";
import { QualificationPanel } from "../stages/QualificationPanel";
import { GeometryResizePanel } from "../stages/GeometryResizePanel";
import "../styles/geometry-resize.css";
import { AgentChanges } from "./AgentChanges";
import { DeleteDraftButton } from "./DeleteDraftButton";
import { STAGES } from "./stages";
import { compatibleMemberIds } from "../domain/interfaceCompatibility";
import { hasInterfaceSelection, sameInterfaceSelection, supportsInterfacePreview } from "../domain/interfaceGeometry";
import { loadReconstructionInfo } from "../library/templatePreview";
import "../styles/workspace.css";
import "../styles/definition-stage.css";
import "../styles/pattern-stage.css";

export function App() {
  const [dragTemplate, setDragTemplate] = useState<PublishedTemplate | null>(null);
  const [hoveredMemberId, setHoveredMemberId] = useState<string | null>(null);
  const [panelSelectionToken, setPanelSelectionToken] = useState(0);
  const [selectedInterface, setSelectedInterface] = useState<InterfaceSelection | null>(null);
  const [interfacePreview, setInterfacePreview] = useState<{ selection: InterfaceSelection; status: "loading" | "ready" | "error"; resolvedInterfaces?: ResolvedPartInterface[] } | undefined>();
  const interfacePreviewAbort = useRef<AbortController | null>(null);
  const workspace = useComponentWorkspace();
  const [framePreview, setFramePreview] = useState<FramePreview | null>(null);
  const [frameSummary, setFrameSummary] = useState<FrameSummary | null>(null);
  const [frameHole, setFrameHole] = useState<FrameHole | null>(null);
  const showFramePreview = useCallback((value: FramePreview | null) => {
    setFramePreview(value); if (value) setFrameSummary(value.summary);
  }, []);
  const { document, dispatch, stage, checks } = workspace;
  const { members, mates } = document.assembly;
  const recipe = workspace.recipes.find(item => item.id === document.assemblyPlan?.recipeId);
  const resize = useGeometryResize(workspace.shared.draftId, document, workspace.editable && !workspace.shared.dirty, workspace.reloadDraft);
  const qualification = useQualification(workspace.shared.draftId, document.revision, workspace.editable && !workspace.shared.dirty && members.length > 0, workspace.reloadDraft);
  const visibleDocument = framePreview?.document ?? (stage === "parameters" && resize.preview ? resize.preview : document);
  const frameInstance = members.find(m => m.id === workspace.selectedMemberId && m.instanceDocument?.uprightFrame);
  const frameWizard = <UprightFrameWizard key={`${workspace.shared.draftId}:${document.uprightFrame ? 'root' : frameInstance?.id ?? 'root'}`} draftId={workspace.shared.draftId} document={document}
    disabled={!workspace.editable || workspace.shared.dirty} onPreview={showFramePreview} onSaved={workspace.reloadDraft}
    selectedHole={frameHole} instanceId={document.uprightFrame ? undefined : frameInstance?.id} onNext={() => workspace.setStage('interfaces')}/>;
  const geometryPreview = stage === "parameters" && Boolean(resize.preview);
  const resizeBusy = geometryPreview || resize.applying;
  const changedMemberIds = new Set([
    ...resize.job?.result?.changes?.map(change => change.path[0]) || [],
    ...resize.job?.result?.structureChanges?.added.map(change => change.path[0]) || [],
  ]);
  const compatibleIds = compatibleMemberIds(members, workspace.selectedMemberId);
  const componentCodeUnique = !workspace.shared.items.some(item => item.draftId !== workspace.shared.draftId
    && item.code?.toUpperCase() === document.definition.code.toUpperCase());
  const draftRecovery = workspace.shared.error && <section className="inspector-section draft-sync-error" aria-label="草稿保存恢复" role="alert"><p>{workspace.shared.error}</p>
    {workspace.shared.status !== "conflict" && <button className="ghost" onClick={workspace.retrySave}>重试</button>}
    {workspace.shared.dirty && <button className="ghost" onClick={workspace.downloadLocalDraft}>下载本地未保存副本</button>}
    {workspace.draftBackupMessage && <p role="status">{workspace.draftBackupMessage}</p>}
    {workspace.shared.draftId && <button className="ghost" onClick={workspace.reloadDraft}>{workspace.shared.dirty ? "放弃未保存内容并重新读取" : "重新读取"}</button>}
  </section>;
  const clearInterfacePreview = () => { interfacePreviewAbort.current?.abort(); interfacePreviewAbort.current = null; setSelectedInterface(null); setInterfacePreview(undefined); };
  const selectPanelMember = (id: string, mode: "replace" | "add" | "remove" = "replace") => { workspace.setSelectedMemberId(id, mode); clearInterfacePreview(); setPanelSelectionToken(token => token + 1); };
  const selectInterface = (selection: InterfaceSelection) => {
    interfacePreviewAbort.current?.abort();
    interfacePreviewAbort.current = null;
    setSelectedInterface(selection);
    workspace.selectMembers([selection.memberId]);
    setPanelSelectionToken(token => token + 1);
    const member = members.find(item => item.id === selection.memberId);
    const item = member?.interfaces.find(interfaceItem => interfaceItem.id === selection.interfaceId);
    if (!member || !item) { setInterfacePreview(undefined); return; }
    if (supportsInterfacePreview(item, member.resolvedInterfaces)) {
      setInterfacePreview({ selection, status: "ready", resolvedInterfaces: member.resolvedInterfaces });
      return;
    }
    if (member.template.templateKind === "component") {
      setInterfacePreview({ selection, status: "error" });
      return;
    }

    const controller = new AbortController();
    interfacePreviewAbort.current = controller;
    setInterfacePreview({ selection, status: "loading" });
    const template: PublishedTemplate = {
      templateKind: "part", publicationId: member.template.publicationId, templateId: member.template.templateId,
      version: member.template.version, sha256: member.template.sha256, code: member.code, name: member.name,
      createdAt: new Date(0).toISOString(), size: 0, downloadUrl: "",
    };
    void loadReconstructionInfo(template, controller.signal, member.parameterValues).then(info => {
      if (controller.signal.aborted) return;
      setInterfacePreview(current => sameInterfaceSelection(current?.selection || null, selection)
        ? { selection, status: "ready", resolvedInterfaces: info.resolvedInterfaces }
        : current);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setInterfacePreview(current => sameInterfaceSelection(current?.selection || null, selection)
        ? { selection, status: "error" }
        : current);
    });
  };
  const selectViewportMember = (id: string | null) => { workspace.setSelectedMemberId(id); clearInterfacePreview(); setPanelSelectionToken(token => token + 1); };
  const selectViewportMembers = (ids: string[], mode: "replace" | "add" | "remove") => { workspace.selectMembers(ids, mode); clearInterfacePreview(); setPanelSelectionToken(token => token + 1); };

  useEffect(() => {
    if (selectedInterface && !hasInterfaceSelection(members, selectedInterface)) clearInterfacePreview();
  }, [members, selectedInterface]);

  useEffect(() => { clearInterfacePreview(); }, [workspace.shared.draftId]);
  useEffect(() => () => interfacePreviewAbort.current?.abort(), []);

  function renderStage() {
    switch (stage) {
      case "definition": return <DefinitionStage onEvidenceUploaded={workspace.onEvidenceUploaded} definition={document.definition} codeUnique={componentCodeUnique} draftId={workspace.shared.draftId} onChange={patch => dispatch({ type: "definition.patch", patch })}/>;
      case "assembly": if (recipe?.id === "upright-frame" || document.uprightFrame || frameInstance) return frameWizard;
        return <>{document.assemblyPlan && recipe && <ComponentPartSelection key={`${workspace.shared.draftId}:${recipe.id}`} recipe={recipe} plan={document.assemblyPlan}
        disabled={!workspace.editable || resizeBusy} dirty={workspace.shared.dirty} confirming={workspace.adding}
        onSelect={(positionId, selection) => dispatch({ type: "assemblyPlan.selection.set", positionId, selection })}
        onConfirm={() => { void workspace.confirmPartSelection(); }} onNext={() => workspace.setStage("interfaces")} onPreview={workspace.setPreviewTemplate}/>}
        {document.assemblyPlan && !recipe && <p role="status">{workspace.recipeError || "正在读取组件模板…"}<button className="ghost" onClick={workspace.retryRecipes}>重试</button></p>}
        {(!document.assemblyPlan || document.assemblyPlan.confirmedSelectionHash) && <AssemblyStage members={members} mates={mates} onAddMate={workspace.addMate}
        selectedMember={members.find(member => member.id === workspace.selectedMemberId)} bindings={document.bindings}
        onMemberChange={patch => {
          const member = members.find(item => item.id === workspace.selectedMemberId);
          if (!member) return;
          if (patch.position || patch.rotation) workspace.transformMember(member.id, patch.position || member.position, patch.rotation || member.rotation);
          else dispatch({ type: "member.patch", id: member.id, patch });
        }}/>}</>;
      case "interfaces": if (document.uprightFrame) return frameWizard;
        return <InterfacesStage document={document} members={members} ports={document.ports} slots={document.slots} mates={mates} interfaceTypes={document.interfaceTypes ?? []} selectedInterface={selectedInterface} interfacePreview={interfacePreview} editable={workspace.editable} onSelectInterface={selectInterface} onConnect={workspace.connectInterfaces} onRemoveConnection={workspace.removeConnection} onSetInterfaceExposure={workspace.setInterfaceExposure} onSetInterfaceType={workspace.setInterfaceType} onSetInterfaceConnectableTypes={workspace.setInterfaceConnectableTypes} onSetInterfaceHardware={(memberId, interfaceId, hardware) => dispatch({ type: "interface.hardware.set", memberId, interfaceId, hardware })} onRenamePort={workspace.renamePort} onAddSlot={workspace.addSlot} onPatchSlot={workspace.patchSlot} onRemoveSlot={workspace.removeSlot}/>;
      case "parameters": if (document.uprightFrame || frameInstance) return frameWizard;
        return <ParametersStage hardwarePanel={<HardwareSummary inline document={document}/>} geometryReadOnly={Boolean(document.geometryDesign) || resizeBusy} geometryPanel={<GeometryResizePanel resize={resize} document={document} draftId={workspace.shared.draftId}/>} parameters={document.parameters} bindings={document.bindings} patterns={document.patterns} rules={document.rules} members={members} definitionName={document.definition.name} definitionCode={document.definition.code} onChange={(id, value) => dispatch({ type: "parameter.value", id, value })} onBindingChange={(id, binding) => dispatch({ type: "binding.set", id, binding })} onAddParameter={parameter => dispatch({ type: "parameter.add", parameter })} onRemoveParameter={id => dispatch({ type: "parameter.remove", id })} onAddPattern={pattern => dispatch({ type: "pattern.add", pattern })} onRemovePattern={id => dispatch({ type: "pattern.remove", id })} onAddRule={rule => dispatch({ type: "rule.add", rule })} onRemoveRule={id => dispatch({ type: "rule.remove", id })}/>;
      case "rules": return <RulesStage rules={document.rules} onChange={(id, expression) => dispatch({ type: "rule.expression", id, expression })}/>;
      case "validation": return <ValidationStage checks={checks} revision={document.revision} onValidate={() => workspace.setMessage(checks.some(check => check.status === "fail") ? "基础数据检查未通过，请处理失败项" : "基础数据检查通过；尺寸联动结果见自动制作验收，工程规则执行仍待接入")}/>;
      case "publish": return <PublishStage checks={checks} revision={document.revision} onExport={workspace.exportDraft} onPublish={workspace.publishDraft} publishing={workspace.publishing} deliveryReady={qualification.deliveryReady}/>;
    }
  }

  const empty = workspace.shared.status === "empty";
  const draftActionsDisabled = (!workspace.editable && !empty) || resize.applying;
  const draftPlaceholder = workspace.shared.status === "loading" ? "正在读取组件…"
    : workspace.shared.items.length ? "请选择组件" : empty ? "暂无组件草稿" : "组件读取失败";
  return <WorkspaceLayout stage={stage} onStageChange={workspace.setStage} stageAccess={workspace.stageAccess} onNew={workspace.newDraft} onExport={workspace.exportDraft} componentName={document.definition.name} componentCode={document.definition.code} message={workspace.message} revision={workspace.shared.draftId ? document.revision : null}
    definitionContent={<>
      <header className="definition-heading"><h1>组件定义</h1><p>完善组件基本信息、设计说明与初步要求。</p></header>
      <div className="definition-toolbar">
        <label>选择组件<select value={workspace.shared.draftId || ""} disabled={draftActionsDisabled || !workspace.shared.items.length} onChange={event => { void workspace.selectDraft(event.target.value); }}>
          {!workspace.shared.draftId && <option value="" disabled>{draftPlaceholder}</option>}
          {workspace.shared.draftId && !workspace.shared.items.some(item => item.draftId === workspace.shared.draftId) && <option value={workspace.shared.draftId}>{document.definition.name || "未命名组件"} · {document.definition.code || "未编码"}</option>}
          {workspace.shared.items.map(item => <option key={item.draftId} value={item.draftId}>{item.name || "未命名组件"} · {item.code || "未编码"}</option>)}
        </select></label>
        <button type="button" className="ghost" disabled={draftActionsDisabled} onClick={() => { void workspace.newDraft(); }}><Plus size={15}/>新增组件</button>
        <DeleteDraftButton shared={workspace.shared} disabled={draftActionsDisabled} onConfirm={workspace.deleteDraft}/>
      </div>
      {draftRecovery}
      <AgentChanges shared={workspace.shared} onDismiss={workspace.dismissAgentChanges} onReview={workspace.reviewAgentProposal} onUndo={workspace.undoAgentChange}/>
      {workspace.shared.draftId && <section className="inspector-section" aria-label="组件定义信息">
        <div className="recipe-picker"><label htmlFor="component-recipe">组件模板{document.assemblyPlan ? "（必选）" : ""}</label>
          <select id="component-recipe" value={document.assemblyPlan?.recipeId ?? ""} disabled={!workspace.editable || members.length > 0 || !workspace.recipes.length} onChange={event => {
            const recipeId = event.target.value as "beam" | "upright-frame";
            if (recipeId) dispatch({ type: "assemblyPlan.recipe.set", recipeId, recipeVersion: 1 });
          }}><option value="" disabled>{document.assemblyPlan ? "请选择组件模板" : "原有组件流程"}</option>{workspace.recipes.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
          {recipe && <small className="hint">组成：{recipe.positions.map(p => p.label).join("、")}。{recipe.id === "upright-frame" && "横撑、斜撑选择原型，实际数量由后续高度和补齐规则决定。"}</small>}
          {workspace.recipeError && <div role="alert">{workspace.recipeError}<button className="ghost" onClick={workspace.retryRecipes}>重试</button></div>}
        </div>
        <fieldset className="stage-fields" disabled={!workspace.editable || resize.applying}>{renderStage()}</fieldset>
        <div className="definition-next"><span>{workspace.stageAccess("assembly").reason || "填写内容自动保存，可随时返回完善。"}</span><button type="button" className="primary" disabled={!workspace.editable || resize.applying || !workspace.stageAccess("assembly").allowed} onClick={() => workspace.setStage("assembly")}>进入装配阶段</button></div>
      </section>}
    </>}
    library={<>
      {document.assemblyPlan && recipe && stage === "assembly" ? <section className="inspector-section"><h3>{recipe.label}</h3><p>请在右侧按预设位置选择零件，展开模板可查看尺寸规格。</p><p className="hint">{workspace.adding ? "正在校验并建立装配成员…" : "点击零件模板可在中间预览模型。"}</p></section> : <PublishedTemplateLibrary onPreview={workspace.setPreviewTemplate} onAdd={workspace.addPublishedTemplate} onDragTemplate={setDragTemplate} memberPublicationIds={members.map(member => member.template.publicationId)} selectionResetToken={workspace.selectionResetToken} refreshToken={workspace.libraryRefreshToken} addDisabled={!workspace.editable || resizeBusy || Boolean(document.assemblyPlan)}/>}
      <div className="panel-title member-title"><span>组件成员</span><small>{members.length}</small></div>
      {members.length === 0 && <p className="hint">{document.assemblyPlan ? "选齐所有位置并确认后，显示独立装配成员。" : "暂无成员，点击发布库模板旁的加号或从发布详情加入组件。"}</p>}
      {members.map(member => <div className={`member-row ${workspace.selectedMemberIds.includes(member.id) ? "selected" : ""} ${hoveredMemberId === member.id ? "hovered" : ""} ${compatibleIds.has(member.id) ? "compatible-candidate" : ""}`} key={member.id} onMouseEnter={() => setHoveredMemberId(member.id)} onMouseLeave={() => setHoveredMemberId(null)} title={member.name}>
        <button className="member-select" onClick={event => selectPanelMember(member.id, event.ctrlKey || event.metaKey ? "remove" : event.shiftKey ? "add" : "replace")}><span>{member.role}<small>{member.code} · V{member.template.version}</small></span></button>
        {!document.assemblyPlan && <><button className="member-remove" disabled={resizeBusy || !workspace.editable} onClick={() => workspace.copyMember(member.id)} aria-label={`复制成员 ${member.role}`} title="复制成员"><Copy size={14}/></button>
        <button className="member-remove" disabled={resizeBusy || !workspace.editable} onClick={() => workspace.removeMember(member.id)} aria-label={`删除成员 ${member.role}`}><Trash2 size={14}/></button></>}
      </div>)}
    </>}
    viewport={<ComponentViewport readOnly={resizeBusy || Boolean(document.uprightFrame) || Boolean(framePreview)}
      overlay={frameSummary && visibleDocument.uprightFrame ? <FrameOverlay summary={frameSummary} plan={visibleDocument.uprightFrame} onPick={setFrameHole}/> : undefined}
      members={visibleDocument.assembly.members}
      groups={visibleDocument.assembly.groups ?? []}
       parameters={visibleDocument.parameters}
       bindings={visibleDocument.geometryDesign ? [] : visibleDocument.bindings}
       patterns={visibleDocument.geometryDesign ? [] : visibleDocument.patterns}
      mateCount={mates.length}
      undoCount={workspace.undoCount}
      onUndoModel={workspace.undoModel}
      undoDisabled={!workspace.editable || workspace.undoing}
      previewTemplate={geometryPreview ? null : workspace.previewTemplate}
      onShowAssembly={() => workspace.setPreviewTemplate(null)}
      selectedMemberId={workspace.selectedMemberId}
      selectedMemberIds={workspace.selectedMemberIds}
      onSelectMembers={selectViewportMembers}
      onToggleGroup={workspace.toggleGroup}
      onEnterComponent={workspace.enterComponent}
      onCopySelection={workspace.copySelection}
      onStartPaste={workspace.startPaste}
      onCancelPaste={workspace.cancelPaste}
      pasteMembers={workspace.pasteMembers}
      pasteAnchor={workspace.pasteAnchor}
      onPasteAt={workspace.pasteAt}
      onRemoveSelection={workspace.removeSelection}
      onTransformMembers={workspace.transformMembers}
      onDuplicateMembers={workspace.duplicateMembers}
      selectedInterface={selectedInterface}
      selectedInterfaceResolved={sameInterfaceSelection(interfacePreview?.selection || null, selectedInterface) && interfacePreview?.status === "ready" ? interfacePreview.resolvedInterfaces : undefined}
      panelSelectionToken={panelSelectionToken}
      onSelectMember={selectViewportMember}
      onHoverMember={setHoveredMemberId}
      compatibleMemberIds={geometryPreview ? changedMemberIds : compatibleIds}
      onTransformMember={resize.preview && stage === "parameters" ? () => {} : workspace.transformMember}
      onSetPlanarMovement={workspace.setPlanarMovement}
      onGroundMember={workspace.groundMember}
      onCopyMember={workspace.copyMember}
      onRemoveMember={workspace.removeMember}
      onDropTemplate={() => {
        if (!resizeBusy && dragTemplate) void workspace.addPublishedTemplate(dragTemplate);
        setDragTemplate(null);
      }}
    />}
    actionsDisabled={!workspace.editable || resizeBusy}
    inspector={<>
      {stage !== "definition" && draftRecovery}
      {stage === "definition" ? null : <>
        <AgentChanges shared={workspace.shared} onDismiss={workspace.dismissAgentChanges} onReview={workspace.reviewAgentProposal} onUndo={workspace.undoAgentChange}/>
        <section className="inspector-section" aria-label="当前阶段面板"><h3>当前阶段 · {STAGES.find(item => item.id === stage)?.label}</h3><fieldset className="stage-fields" disabled={!workspace.editable || resize.applying}>{renderStage()}{["parameters", "validation", "publish"].includes(stage) && <QualificationPanel qualification={qualification} frameControlled={Boolean(document.uprightFrame)}/>}</fieldset>{stage !== "validation" && stage !== "publish" && <div className="next-hint" role="status">{workspace.message}</div>}</section>
        <section className="inspector-section"><h3>数据摘要</h3><div className="stats"><div><b>{members.length}</b><span>成员</span></div><div><b>{mates.length}</b><span>内部连接</span></div><div><b>{document.ports.length}</b><span>组件接口</span></div></div></section>
      </>}
    </>}
  />;
}
