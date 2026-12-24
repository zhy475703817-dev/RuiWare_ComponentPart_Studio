import { useEffect, useRef, useState } from 'react';
import type { ComponentDocument, PositionSelection } from '../domain/component';
import { createFrame, resolveFrameEdit, type FrameEdit, type FrameHole, type FramePart, type FramePreview, type FrameSummary, type UprightFrame } from '../domain/uprightFrame';
import { fetchSelectionOptions, fetchSelectionParts, type SelectionOptions } from '../library/componentSelection';
import { FrameError, framePartOptions, frameRequest, type FramePartOptions } from '../library/uprightFrame';
import type { PublishedTemplate } from '../library/publishedLibrary';
import './upright-frame.css';

function PartPicker({ family, value, onChange, column = false, onOptions }: {
  family: string; value?: FramePart | null; column?: boolean; onChange: (part: FramePart, options: FramePartOptions) => void;
  onOptions?: (options: FramePartOptions) => void;
}) {
  const [parts, setParts] = useState<PublishedTemplate[]>([]);
  const [selection, setSelection] = useState<PositionSelection | null>(value?.selection ?? null);
  const [options, setOptions] = useState<SelectionOptions | null>(null);
  const [geometry, setGeometry] = useState<FramePartOptions | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [drive, setDrive] = useState(value?.lengthParameterId ?? '');
  const [rise, setRise] = useState(value?.riseParameterId ?? '');
  const [ends, setEnds] = useState([value?.startInterfaceId ?? '', value?.endInterfaceId ?? '']);
  useEffect(() => {
    const abort = new AbortController();
    void fetchSelectionParts(family, abort.signal).then(r => setParts(r.items)).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [family]);
  useEffect(() => {
    if (!selection) return;
    const abort = new AbortController(); setLoading(true); setError('');
    void Promise.all([fetchSelectionOptions(selection.template, abort.signal), framePartOptions(selection, abort.signal)]).then(([o, g]) => {
      if (abort.signal.aborted) return;
      setOptions(o); setGeometry(g); onOptions?.(g);
      const numeric = g.parameters.filter(p => p.valueType === 'number' && !p.allowedValues?.length);
      const defaultDrive = numeric.find(p => p.id === 'length')?.id ?? numeric[0]?.id ?? '';
      setDrive(current => numeric.some(p => p.id === current) ? current : defaultDrive);
      setEnds(current => current.every(id => g.holes.some(h => h.id === id)) ? current : [g.holes[0]?.id ?? '', g.holes.at(-1)?.id ?? '']);
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [selection]);
  const numeric = geometry?.parameters.filter(p => p.valueType === 'number' && !p.allowedValues?.length) ?? [];
  return <div className="frame-part">
    <label>零件模板<select aria-label={`${family}模板`} value={selection?.template.publicationId ?? ''} onChange={e => {
      const part = parts.find(p => p.publicationId === e.target.value); if (!part) return;
      const { publicationId, templateId, version, sha256 } = part;
      setSelection({ template: { publicationId, templateId, version, sha256 }, parameterValues: {} }); setGeometry(null);
    }}><option value="">选择已分类的零件</option>{parts.map(p => <option key={p.publicationId} value={p.publicationId}>{p.name} · V{p.version}</option>)}</select></label>
    {loading && <p role="status">读取真实孔位和参数…</p>}{error && <p role="alert">{error}</p>}
    {selection && options && <>
      <label>模板规格<select value={selection.variantId ?? ''} onChange={e => setSelection({ ...selection, variantId: e.target.value || null,
        parameterValues: { ...Object.fromEntries(options.parameters.map(p => [p.id, p.default])), ...(options.variants.find(v => v.id === e.target.value)?.overrides ?? {}) } })}>
        <option value="">默认 / 自定参数</option>{options.variants.filter(v => v.selectable).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
      </select></label>
      <details><summary>型号参数</summary>{options.parameters.map(p => <label key={p.id}>{p.label} {p.unit}
        {p.valueType === 'number' || p.valueType === 'integer' ? <input type="number" step={p.valueType === 'integer' ? 1 : 'any'} min={p.minimum ?? undefined} max={p.maximum ?? undefined}
          defaultValue={String(selection.parameterValues[p.id] ?? p.default)} key={`${selection.variantId}:${p.id}`} onBlur={e => { if (e.target.validity.valid && Number.isFinite(e.target.valueAsNumber)) setSelection({ ...selection, parameterValues: { ...selection.parameterValues, [p.id]: e.target.valueAsNumber } }); }}/>
          : <span>{String(selection.parameterValues[p.id] ?? p.default)}</span>}</label>)}</details>
    </>}
    {geometry && <>
      <label>{column ? '立柱高度驱动参数' : '撑杆长度 / 跨度驱动参数'}<select value={drive} onChange={e => setDrive(e.target.value)}>{numeric.map(p => <option key={p.id} value={p.id}>{p.label} ({p.id})</option>)}</select></label>
      {!column && <>
        <label>高差驱动参数（仅跨度/高差联合驱动时选）<select value={rise} onChange={e => setRise(e.target.value)}><option value="">不使用</option>{numeric.filter(p => p.id !== drive).map(p => <option key={p.id} value={p.id}>{p.label} ({p.id})</option>)}</select></label>
        {['起点孔', '终点孔'].map((label, i) => <label key={label}>{label}<select value={ends[i]} onChange={e => setEnds(current => current.map((id, j) => j === i ? e.target.value : id))}>
          {geometry.holes.map(h => <option key={h.id} value={h.id}>{h.id}</option>)}</select></label>)}
      </>}
      <button type="button" className="ghost" disabled={!selection || !drive || loading || !column && (!ends[0] || !ends[1] || ends[0] === ends[1])}
        onClick={() => onChange({ selection: selection!, lengthParameterId: drive, riseParameterId: rise || null, startInterfaceId: ends[0], endInterfaceId: ends[1] }, geometry)}>{value ? '确认更换型号与参数' : '使用此型号'}</button>
    </>}
  </div>;
}

const STEPS = ['columns', 'bottom', 'regular', 'top', 'ports', 'complete'] as const;
const LABELS = ['两根立柱与尺寸', '底部预留段', '常规段', '顶部预留段', '对外孔位', '完成'];
type Props = { draftId: string | null; document: ComponentDocument; disabled: boolean; onPreview: (preview: FramePreview | null) => void;
  onSaved: () => void; selectedHole: FrameHole | null; instanceId?: string; onNext?: () => void };

export function UprightFrameWizard({ draftId, document, disabled, onPreview, onSaved, selectedHole, instanceId, onNext }: Props) {
  const source = instanceId ? document.assembly.members.find(m => m.id === instanceId)?.instanceDocument : document;
  const savedPlan = source?.uprightFrame ?? null;
  const [edit, setEdit] = useState<FrameEdit | null>(null);
  const { plan, conflict } = resolveFrameEdit(savedPlan, edit);
  const setPlan = (next: UprightFrame | null) => setEdit(previous => ({ base: previous ? previous.base : savedPlan, plan: next }));
  const applied = useRef<{ revision: number; summary: FrameSummary } | null>(null);
  const [columnOptions, setColumnOptions] = useState<FramePartOptions | null>(null);
  const [summary, setSummary] = useState<FrameSummary | null>(null);
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [release, setRelease] = useState<string[]>([]); const [removed, setRemoved] = useState<string | null>(null);
  const [picked, setPicked] = useState({ left: 0, right: 0 });
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; onPreview(null); }; }, []);
  useEffect(() => {
    if (!draftId || !source?.uprightFrame || disabled || edit || (applied.current && document.revision < applied.current.revision)) return;
    if (applied.current?.revision === document.revision) {
      setSummary(applied.current.summary); onPreview({ document, summary: applied.current.summary }); return;
    }
    let active = true;
    void frameRequest<FramePreview>(draftId, document.revision, source.uprightFrame, false, instanceId).then(result => {
      if (active) { setSummary(result.summary); onPreview(result); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [draftId, document.revision, instanceId, disabled, Boolean(edit)]);
  useEffect(() => {
    if (!selectedHole || !plan || !summary) return;
    const { side, index } = selectedHole;
    if (plan.step === 'ports' || plan.step === 'complete') {
      const existing = plan.ports.find(p => p.side === side && (p.anchor === 'bottom' ? p.index : summary.holes.length - 1 - p.index) === index);
      const anchor = index >= summary.holes.length - plan.topHoles ? 'top' : 'bottom';
      const item = { side, anchor, index: anchor === 'top' ? summary.holes.length - 1 - index : index } as const;
      setPlan({ ...plan, ports: existing ? plan.ports.filter(p => p !== existing) : [...plan.ports, item] });
    } else if (plan.step === 'regular') {
      const pair = { ...picked, [side]: index }; setPicked(pair);
      if (pair.left >= plan.bottomHoles && pair.right >= plan.bottomHoles && pair.left !== pair.right)
        setPlan({ ...plan, span: Math.abs(pair.left - pair.right), firstOffset: Math.min(pair.left, pair.right) - plan.bottomHoles,
          firstSide: pair.left < pair.right ? 'left' : 'right' });
    } else setPicked(current => ({ ...current, [side]: plan.step === 'top' ? summary.holes.length - 1 - index : index }));
  }, [selectedHole]);

  async function run(apply: boolean, next?: UprightFrame) {
    const current = next ?? plan;
    if (!draftId || !current || busy || disabled || conflict) return;
    setBusy(true); setError(''); setRemoved(null);
    try {
      const result = await frameRequest<FramePreview>(draftId, document.revision, current, apply, instanceId, release);
      if (!mounted.current) return;
      setSummary(result.summary); onPreview(result);
      if (apply) {
        applied.current = { revision: result.document.revision, summary: result.summary };
        setEdit(null); setRelease([]); onSaved();
      }
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : '柱片生成失败');
      if (e instanceof FrameError) {
        if (e.details.heights) setSummary(previous => ({ ...previous, ...e.details }) as FrameSummary);
        if (e.details.portId) setRemoved(e.details.portId);
      }
    } finally { if (mounted.current) setBusy(false); }
  }
  const step = plan?.step ?? 'columns'; const stepIndex = STEPS.indexOf(step);
  const change = (patch: Partial<UprightFrame>) => { if (plan) setPlan({ ...plan, ...patch }); };
  function selectPart(section: 'bottom' | 'regular' | 'top', kind: 'horizontal' | 'diagonal', part: FramePart) {
    if (!plan) return;
    const patch: Partial<UprightFrame> = { [section]: { ...plan[section], [kind]: part } };
    if (section === 'regular') for (const key of ['bottom', 'top'] as const) if (!plan[key][kind]) patch[key] = { ...plan[key], [kind]: part };
    change(patch);
  }
  const section: 'bottom' | 'regular' | 'top' = step === 'bottom' || step === 'top' ? step : 'regular';
  function addBrace(kind: 'horizontal' | 'diagonal') {
    if (!plan) return;
    change({ [section]: { ...plan[section], braces: [...plan[section].braces, { kind, ...picked }] } });
  }
  const field = (label: string, key: 'width' | 'widthMin' | 'widthMax' | 'height' | 'heightMin' | 'heightMax' | 'bottomHoles' | 'topHoles' | 'span' | 'firstOffset', integer = false) =>
    <label>{label}<input aria-label={label} type="number" step={integer ? 1 : 'any'} min={integer ? 0 : .001} value={plan?.[key] ?? ''}
      onChange={e => { if (Number.isFinite(e.target.valueAsNumber)) change({ [key]: e.target.valueAsNumber }); }}
      onBlur={() => { if ((key === 'width' || key === 'height') && source?.uprightFrame?.step === 'complete') void run(true); }}/></label>;
  return <section className="upright-frame" aria-label="柱片标准拼装">
    <h3>{instanceId ? '柱片实例尺寸' : '柱片标准拼装'}</h3>
    {!instanceId && <nav aria-label="柱片步骤">{LABELS.map((label, i) => <button type="button" key={label} className={stepIndex === i ? 'active' : ''} disabled={!plan || busy || disabled} onClick={() => change({ step: STEPS[i] })}>{i + 1}. {label}</button>)}</nav>}
    {conflict && <div role="alert">其他编辑已更改柱片方案。本页输入已保留，应用前请选择：
      <button type="button" onClick={() => { setEdit(null); setRelease([]); setRemoved(null); onPreview(null); }}>使用最新方案</button>
      <button type="button" onClick={() => { setEdit({ base: savedPlan, plan }); setRelease([]); setRemoved(null); }}>保留本页方案待确认</button>
    </div>}
    <fieldset disabled={disabled || busy || conflict}>
      {!instanceId && step === 'columns' && <>
        <p>立柱型号选择一次，自动生成两根。安装面相向，选定孔列作为撑杆连接位置。</p>
        <PartPicker family="upright" column value={plan?.column} onOptions={setColumnOptions} onChange={(part, options) => {
          const size = options.bounds[1].map((v, i) => v - options.bounds[0][i]);
          const series = options.holes[0]?.series ?? '';
          setPlan(plan ? { ...plan, column: part, holeSeries: series } : createFrame(part, Math.max(...size), series)); setColumnOptions(options);
        }}/>
        {plan && <><label>安装孔列<select value={plan.holeSeries} onChange={e => change({ holeSeries: e.target.value })}>
          {!columnOptions && <option>{plan.holeSeries}</option>}{[...new Set(columnOptions?.holes.map(h => h.series) ?? [])].map(s => <option key={s}>{s}</option>)}</select></label>
          <label>立柱相向面（零件局部方向）<select value={plan.facingAxis} onChange={e => change({ facingAxis: e.target.value as UprightFrame['facingAxis'] })}>{['x', '-x', 'y', '-y'].map(a => <option key={a}>{a}</option>)}</select></label></>}
      </>}
      {plan && <>
        <>
          {!instanceId && (step === 'columns' || step === 'complete') && <label>宽度测量基准<select value={plan.widthBasis} onChange={e => change({ widthBasis: e.target.value as UprightFrame['widthBasis'] })}><option value="outer">外侧总宽</option><option value="inner">内侧净距</option><option value="center">两柱中心距</option></select><small>切换后保留数字，确认应用后按新基准移动。</small></label>}
          {field('当前宽度（mm）', 'width')}{field('当前高度（mm）', 'height')}
          {!instanceId && <details open={step === 'columns'}><summary>允许尺寸范围</summary>{field('宽度下限（mm）', 'widthMin')}{field('宽度上限（mm）', 'widthMax')}{field('高度下限（mm）', 'heightMin')}{field('高度上限（mm）', 'heightMax')}</details>}
        </>
        {!instanceId && ['bottom', 'regular', 'top'].includes(step) && <>
          {step === 'bottom' && field('底部预留孔数', 'bottomHoles', true)}{step === 'top' && field('顶部预留孔数', 'topHoles', true)}
          <details><summary>{LABELS[stepIndex]} · 横撑型号</summary><PartPicker family="horizontal-brace" value={plan[section].horizontal} onChange={p => selectPart(section, 'horizontal', p)}/></details>
          <details><summary>{LABELS[stepIndex]} · 斜撑型号</summary><PartPicker family="diagonal-brace" value={plan[section].diagonal} onChange={p => selectPart(section, 'diagonal', p)}/></details>
          {step === 'regular' ? <>
            <label>斜撑方向<select value={plan.direction} onChange={e => change({ direction: e.target.value as UprightFrame['direction'] })}><option value="alternate">左右交替</option><option value="same">同方向连续</option></select></label>
            <label>横撑间隔<select value={plan.horizontalEvery} onChange={e => change({ horizontalEvery: Number(e.target.value) as 0 | 1 | 2 })}><option value={1}>每格一道</option><option value={2}>每两格一道</option><option value={0}>仅两端布置</option></select></label>
            {field('第一根起点距常规段底部的孔距数', 'firstOffset', true)}
            <label>第一根斜撑较低端<select value={plan.firstSide ?? 'left'} onChange={e => change({ firstSide: e.target.value as 'left' | 'right' })}><option value="left">左柱</option><option value="right">右柱</option></select></label>
            {field('第一根斜撑跨越孔距数', 'span', true)}<p>可分别点击左右柱的两个孔调整首根斜撑，后续按相同跨度生成。奇数格允许收尾。</p>
            {summary?.suggestedSpan && <p>按斜撑默认长度推荐：跨越 {summary.suggestedSpan} 个孔距。<button className="ghost" type="button" onClick={() => change({ span: summary.suggestedSpan! })}>采用推荐孔位</button></p>}
          </> : <>
            <p>{step === 'top' ? '孔号从柱顶向下计数，顶部排布随柱顶移动。' : '孔号从柱底向上计数。'}不添加撑杆即留空。</p>
            <label>推荐排法<select value="custom" onChange={e => {
              const length = step === 'top' ? plan.topHoles : plan.bottomHoles;
              const layout = e.target.value;
              change({ [section]: { ...plan[section], braces: layout === 'empty' ? [] : layout === 'horizontal'
                ? [{ kind: 'horizontal', left: 0, right: 0 }]
                : [{ kind: 'diagonal', left: 0, right: Math.max(1, length - 1) }] } });
            }}><option value="custom">自选孔位</option><option value="empty">留空</option><option value="horizontal">靠端部一道横撑</option><option value="diagonal">预留段两端一道斜撑</option></select></label>
            {(['left', 'right'] as const).map((side, i) => <label key={side}>{i === 0 ? '左' : '右'}端孔号<input type="number" min={1} step={1} value={picked[side] + 1} onChange={e => setPicked({ ...picked, [side]: Math.max(0, e.target.valueAsNumber - 1) })}/></label>)}
            <div className="action-row"><button type="button" className="ghost" disabled={!plan[section].horizontal} onClick={() => addBrace('horizontal')}>添加横撑</button><button type="button" className="ghost" disabled={!plan[section].diagonal} onClick={() => addBrace('diagonal')}>添加斜撑</button></div>
            {plan[section].braces.map((b, i) => <p key={i}>{b.kind === 'horizontal' ? '横撑' : '斜撑'} · 左孔{b.left + 1} → 右孔{b.right + 1} <button type="button" className="ghost" onClick={() => change({ [section]: { ...plan[section], braces: plan[section].braces.filter((_, j) => i !== j) } })}>移除</button></p>)}
          </>}
        </>}
        {!instanceId && (step === 'ports' || step === 'complete') && <><p>先预览完整柱片，再逐个点击 3D 中的孔开放接口；每个孔独立选择。已选 {plan.ports.length} 个。</p>
          {plan.ports.map((p, i) => <p key={i}>{p.side === 'left' ? '左柱' : '右柱'} · 从{p.anchor === 'top' ? '顶' : '底'}第{p.index + 1}孔 <button className="ghost" type="button" onClick={() => change({ ports: plan.ports.filter((_, j) => i !== j) })}>移除</button></p>)}</>}
      </>}
      {summary && <div role="status"><p>有效宽度：{summary.widthMinimum?.toFixed(2)} ～ {summary.widthMaximum?.toFixed(2)} mm</p><p>当前模型高度：{source?.uprightFrame?.height ?? plan?.height} mm；允许范围：{summary.heightMinimum} ～ {summary.heightMaximum} mm</p>
        {!!summary.heights?.length && <label>选择可用高度<select value="" onChange={e => { if (e.target.value && plan) { const next = { ...plan, height: Number(e.target.value) }; setPlan(next); void run(true, next); } }}><option value="">选择后应用</option>{summary.heights.map(h => <option key={h} value={h}>{h} mm</option>)}</select></label>}</div>}
      {error && <p role="alert">{error}</p>}{removed && <label><input type="checkbox" checked={release.includes(removed)} onChange={e => setRelease(e.target.checked ? [...release, removed] : release.filter(id => id !== removed))}/>允许移除接口 {removed} 后重新应用</label>}
      <div className="action-row"><button className="ghost" type="button" disabled={!plan} onClick={() => void run(false)}>预览当前设置</button><button className="primary" type="button" disabled={!plan} onClick={() => void run(true)}>确认应用</button>
        <button className="ghost" type="button" onClick={() => { setEdit(null); setRelease([]); setRemoved(null); setError(''); onPreview(null); }}>取消修改</button></div>
      {!instanceId && plan && stepIndex < 5 && <button className="primary" type="button" onClick={() => { const next = { ...plan, step: STEPS[stepIndex + 1] }; setPlan(next); void run(true, next); }}>{step === 'ports' ? '确认接口并完成' : '保存并进入' + LABELS[stepIndex + 1]}</button>}
      {!instanceId && source?.uprightFrame?.step === 'complete' && <button className="ghost" type="button" onClick={onNext}>继续设置与验收</button>}
      {busy && <p role="status">正在重建柱片，请稍候…</p>}
    </fieldset>
  </section>;
}
