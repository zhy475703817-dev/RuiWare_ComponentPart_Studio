import { useEffect, useState } from "react";
import type { AssemblyPlan, ParameterValue, PositionSelection } from "../domain/component";
import type { PublishedTemplate } from "../library/publishedLibrary";
import { fetchSelectionOptions, fetchSelectionParts, type ComponentRecipe, type SelectionOptions } from "../library/componentSelection";
import "../styles/component-selection.css";

type Props = {
  recipe: ComponentRecipe; plan: AssemblyPlan; disabled: boolean; dirty: boolean; confirming: boolean;
  onSelect: (positionId: string, selection: PositionSelection | null) => void;
  onConfirm: () => void; onNext: () => void;
  onPreview: (template: PublishedTemplate | null) => void;
};

function SelectionSummary({ selection }: { selection: PositionSelection }) {
  const [info, setInfo] = useState<SelectionOptions | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    setInfo(null); setFailed(false);
    const template = selection.template;
    void fetchSelectionOptions(template, abort.signal).then(setInfo).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [selection.template.publicationId, selection.template.sha256]);
  const fields = (info?.parameters ?? []).filter(p => selection.parameterValues[p.id] !== undefined);
  const text = fields.map(p => `${p.label} ${selection.parameterValues[p.id]}${p.unit || ""}`);
  return <><small>{info?.publication.name ?? "已选择零件"} · {info ? info.variants.find(v => v.id === selection.variantId)?.name || "自选参数" : failed ? "详情暂不可用，请点位置重新读取" : "正在读取已保存规格…"}</small>
    <small title={text.join(" · ")}>{text.slice(0, 3).join(" · ")}{text.length > 3 && ` · 共${text.length}项参数`}</small></>;
}

export function ComponentPartSelection({ recipe, plan, disabled, dirty, confirming, onSelect, onConfirm, onNext, onPreview }: Props) {
  const [activeId, setActiveId] = useState(recipe.positions[0].id);
  const [parts, setParts] = useState<PublishedTemplate[]>([]);
  const [expanded, setExpanded] = useState<PublishedTemplate | null>(null);
  const [options, setOptions] = useState<SelectionOptions | null>(null);
  const [variantId, setVariantId] = useState("");
  const [values, setValues] = useState<Record<string, ParameterValue>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [unclassified, setUnclassified] = useState(0);
  const active = recipe.positions.find(p => p.id === activeId) ?? recipe.positions[0];
  const selectedCount = recipe.positions.filter(p => plan.selections[p.id]).length;
  const allSelected = selectedCount === recipe.positions.length;
  const confirmed = Boolean(plan.confirmedSelectionHash);

  useEffect(() => {
    const abort = new AbortController();
    setParts([]); setExpanded(null); setOptions(null); setError(""); setLoading(true);
    void fetchSelectionParts(active.family, abort.signal).then(result => {
      setParts(result.items); setUnclassified(result.unclassifiedCount);
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [active.family, reload]);

  useEffect(() => {
    if (!expanded) return;
    const abort = new AbortController();
    setOptions(null); setError(""); setLoading(true);
    void fetchSelectionOptions(expanded, abort.signal).then(result => {
      setOptions(result);
      const saved = plan.selections[active.id];
      const same = saved?.template.publicationId === expanded.publicationId && saved.template.sha256 === expanded.sha256;
      setVariantId(same ? saved.variantId ?? "" : "");
      setValues({ ...Object.fromEntries(result.parameters.map(p => [p.id, p.default])), ...(same ? saved.parameterValues : {}) });
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [expanded, active.id, reload]);

  const chooseVariant = (id: string) => {
    setVariantId(id);
    setValues({ ...Object.fromEntries((options?.parameters ?? []).map(p => [p.id, p.default])),
      ...(options?.variants.find(v => v.id === id)?.overrides ?? {}) });
  };

  return <section className="component-selection" aria-label="组件零件选型">
    <div className="selection-heading"><h3>{recipe.label} · 零件选型</h3><span>已选择 {selectedCount} / {recipe.positions.length}</span></div>
    <div className="selection-positions">{recipe.positions.map(position => {
      const selected = plan.selections[position.id];
      return <button type="button" key={position.id} disabled={disabled} className={`selection-position${active.id === position.id ? " active" : ""}`} onClick={() => { setActiveId(position.id); setExpanded(null); setOptions(null); onPreview(null); }}>
        <strong>{position.label}</strong>{selected ? <SelectionSummary selection={selected}/> : <small>待选择</small>}
      </button>;
    })}</div>
    <div className="selection-shortcuts">
      {recipe.positions.filter(p => p.family === active.family && p.id !== active.id && plan.selections[p.id]).map(p => <button key={p.id} type="button" className="ghost" disabled={disabled} onClick={() => onSelect(active.id, structuredClone(plan.selections[p.id]))}>沿用{p.label}的选型</button>)}
      {plan.selections[active.id] && <button type="button" className="ghost" disabled={disabled} onClick={() => onSelect(active.id, null)}>清除当前选型</button>}
    </div>
    <h4>为{active.label}选择零件</h4>
    {loading && <p role="status">正在读取零件及规格…</p>}
    {error && <div role="alert"><p>{error}</p><button type="button" className="ghost" onClick={() => setReload(value => value + 1)}>重试</button></div>}
    {!loading && !error && !parts.length && <p className="hint">当前种类暂无可选零件。请先检查发布库及零件分类。{unclassified > 0 && `库中有 ${unclassified} 个模板尚未分类。`}</p>}
    {parts.map(part => <div className="selection-template" key={part.publicationId}>
      <button type="button" className="selection-template-title" disabled={disabled} aria-expanded={expanded?.publicationId === part.publicationId} onClick={() => { setExpanded(part); onPreview(part); }}><strong>{part.name}</strong><small>{part.code} · V{part.version} · 展开规格</small></button>
      {expanded?.publicationId === part.publicationId && options && <form onSubmit={event => {
        event.preventDefault();
        const { publicationId, templateId, version, sha256 } = part;
        onSelect(active.id, { template: { publicationId, templateId, version, sha256 }, ...(variantId ? { variantId } : {}), parameterValues: values });
      }}>
        <label>尺寸规格<select value={variantId} disabled={disabled} onChange={event => chooseVariant(event.target.value)}><option value="">按公开参数选择</option>{options.variants.map(v => <option key={v.id} value={v.id} disabled={!v.selectable}>{v.name}{!v.selectable ? `（${v.reason}）` : ""}</option>)}</select></label>
        {options.parameters.map(p => <label key={p.id}>{p.label}{p.unit && `（${p.unit}）`}
          {p.valueType === "boolean" ? <input type="checkbox" disabled={disabled} checked={Boolean(values[p.id])} onChange={e => setValues(current => ({ ...current, [p.id]: e.target.checked }))}/>
            : p.allowedValues?.length ? <select disabled={disabled} value={String(values[p.id])} onChange={e => setValues(current => ({ ...current, [p.id]: p.allowedValues!.find(v => String(v) === e.target.value)! }))}>{p.allowedValues.map(v => <option key={String(v)} value={String(v)}>{String(v)}</option>)}</select>
            : <input disabled={disabled} required type={["number", "integer"].includes(p.valueType) ? "number" : "text"} min={p.minimum ?? undefined} max={p.maximum ?? undefined} step={p.valueType === "integer" ? 1 : "any"} value={String(values[p.id] ?? "")} onChange={e => { const value = ["number", "integer"].includes(p.valueType) ? e.target.valueAsNumber : e.target.value; if (typeof value !== "number" || Number.isFinite(value)) setValues(current => ({ ...current, [p.id]: value })); }}/>}</label>)}
        <button className="primary" type="submit" disabled={disabled}>用于{active.label}</button>
      </form>}
    </div>)}
    <div className="selection-confirm"><p className="hint">{confirmed ? "选型已确认。可继续配置接口和参数。" : "选型会自动保存。全部位置选齐后，确认建立独立装配成员。"}</p>
      <button className="primary" type="button" disabled={disabled || dirty || !allSelected || confirmed} onClick={onConfirm}>{confirming ? "正在确认…" : "确认选型"}</button>
      <button className="ghost" type="button" disabled={disabled || dirty || !confirmed} onClick={onNext}>进入接口与槽位</button>
    </div>
  </section>;
}
