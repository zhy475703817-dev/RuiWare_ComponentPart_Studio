import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Box3, Vector3 } from 'three';
import { createComponentDocument } from '../src/domain/component.ts';
import { placeNextMember } from '../src/domain/assemblyPlacement.ts';
import { componentReducer } from '../src/domain/componentReducer.ts';
import { validateComponent } from '../src/domain/validation.ts';
import { serializeComponent } from '../src/domain/serialization.ts';
import { deriveComponentMetrics, effectiveParameterBounds, inferEnvelopeDimensions } from '../src/domain/parameterMetrics.ts';
import { resolveComponentComposition } from '../src/domain/composition.ts';
import { interfacesCompatible } from '../src/domain/interfaceCompatibility.ts';
import { groupHardwareUsage, summarizeHardwareUsage } from '../src/domain/hardware.ts';

const template = { publicationId: 'version.1', templateId: 'part.1', version: 3, sha256: 'a'.repeat(64) };
const member = id => ({
  id, name: '横梁', code: 'BEAM', role: id, template: { ...template },
  position: [0, 0, 0], rotation: [0, 0, 0], parameterValues: { length: 2400 },
  interfaces: [{ id: 'face.left', name: '左端面', type: 'plane', tags: ['end-face'], referenceFrame: { axis: 'z' }, mating: {
    version: 1, family: 'plane-contact', role: 'contact-face', dimensions: {}, allowedRelations: ['贴合', '重合'], capacity: 1,
  } }],
});
const source = memberId => ({ memberId, interfaceId: 'face.left' });

test('组件动作按共享契约舍入、约束并清理引用', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/component-actions-v1.json', import.meta.url), 'utf-8'));
  let { document } = fixture;
  for (const step of fixture.steps) {
    const revision = document.revision + (step.revisionDelta ?? 1);
    document = componentReducer(document, step.action);
    const values = Object.fromEntries(document.assembly.members.map(member => [member.id, member.parameterValues]));
    // JSON treats negative zero and zero as the same numeric value.
    assert.deepEqual(JSON.parse(JSON.stringify(values)), step.values, JSON.stringify(step.action));
    assert.equal(document.revision, revision);
    if (step.bounds) {
      const parameter = document.parameters.find(item => item.id === 'componentLength');
      const { min, max } = effectiveParameterBounds(parameter, document.bindings, document.assembly.members);
      assert.deepEqual([min, max], step.bounds);
    }
    if (step.inferredLength !== undefined) {
      assert.equal(inferEnvelopeDimensions(document.parameters, document.assembly.members, document.patterns).length, step.inferredLength);
    }
    if (step.removedReferences) {
      assert.deepEqual(document.ports, []);
      assert.deepEqual(document.patterns, []);
      assert.deepEqual(document.bindings.map(binding => binding.id), ['offset.binding', 'travel.binding']);
    }
  }
});

test('撑杆规则允许共用立柱，制作预检查拒绝重复原型、错误孔位格式及斜撑孔距单位', () => {
  const draft = createComponentDocument();
  draft.parameters = [['height', 400], ['pitch', 100], ['bottom', 0], ['top', 0]]
    .map(([id, value]) => ({ id, label: id, value, unit: 'mm', min: 0, max: 1000 }));
  draft.parameters.push({ id: 'badPitch', label: '错误孔距', value: 10, unit: 'cm', min: 0, max: 20 });
  draft.assembly.members = ['left', 'right', 'h1', 'd1', 'h2', 'd2'].map(id => {
    const item = member(id);
    item.interfaces.push({ ...structuredClone(item.interfaces[0]), id: 'face.right' });
    return item;
  });
  const base = { id: 'odd', label: '奇数孔列', heightParameterId: 'height', pitchParameterId: 'pitch', bottomOffsetParameterId: 'bottom', topClearanceParameterId: 'top',
    leftColumnMemberId: 'left', rightColumnMemberId: 'right', horizontalMemberId: 'h1', diagonalMemberId: 'd1',
    horizontalLeftInterfaceId: 'face.left', horizontalRightInterfaceId: 'face.right', diagonalLeftInterfaceId: 'face.left', diagonalRightInterfaceId: 'face.right',
    columnInterfaceIndexStart: 1, columnInterfaceIndexStep: 2, diagonalColumnInterfaceIndexStep: 2, connectionMode: 'geometry' };
  draft.braceGenerationRules = [base, { ...base, id: 'even', label: '偶数孔列', horizontalMemberId: 'h2', diagonalMemberId: 'd2', columnInterfaceIndexStart: 2 }];
  const checked = value => validateComponent(value).find(c => c.id === 'brace.rules');
  assert.equal(checked(draft).status, 'pass');
  for (const patch of [
    { horizontalMemberId: 'h1' }, { leftColumnMemberId: 'h1' },
    { diagonalPitchParameterId: 'badPitch' }, { diagonalPitchParameterId: 'top' },
    { leftColumnInterfacePattern: 'hole.001' }, { rightColumnInterfacePattern: 'hole.{index:999999d}' },
    { diagonalRightColumnInterfacePattern: 'hole.{index}.{unknown}' }, { diagonalRightInterfaceId: 'face.left' },
  ]) {
    const invalid = structuredClone(draft);
    Object.assign(invalid.braceGenerationRules[1], patch);
    const before = structuredClone(invalid);
    assert.equal(checked(invalid).status, 'fail', JSON.stringify(patch));
    assert.deepEqual(invalid, before);
  }
  const generated = structuredClone(draft);
  generated.assembly.members.find(m => m.id === 'h1').generatedBy = 'odd';
  assert.equal(checked(generated).status, 'fail');
});

test('平面移动按成员保存，旧成员和关闭选项的导出保持兼容', () => {
  let draft = componentReducer(createComponentDocument(), { type: 'member.add', member: member('part') });
  draft = componentReducer(draft, { type: 'member.add', member: { ...member('nested'), template: { ...template, templateKind: 'component' } } });
  const exportedMembers = document => JSON.parse(serializeComponent(document)).stages.assembly.members;
  assert.equal(exportedMembers(draft).some(item => 'planarMovement' in item), false);
  const original = draft;
  draft = componentReducer(draft, { type: 'member.patch', id: 'nested', patch: { planarMovement: true } });
  assert.equal(original.assembly.members[1].planarMovement, undefined);
  assert.equal(draft.assembly.members[1].planarMovement, true);
  assert.equal(exportedMembers(draft)[1].planarMovement, true);
  assert.equal('planarMovement' in exportedMembers(draft)[0], false);
  draft = componentReducer(draft, { type: 'member.patch', id: 'nested', patch: { planarMovement: false } });
  assert.equal(draft.assembly.members[1].planarMovement, false);
  assert.equal('planarMovement' in exportedMembers(draft)[1], false);
});

test('新加入的成员按包络尺寸沿画布地面错开放置', () => {
  const bounds = new Box3(new Vector3(-150, -30, -20), new Vector3(150, 30, 80));
  assert.deepEqual(placeNextMember(bounds, []), [0, 0, 20]);
  const occupied = [bounds.clone().translate(new Vector3(0, 0, 20))];
  const secondPosition = placeNextMember(bounds, occupied);
  assert.deepEqual(secondPosition, [330, 0, 20]);
  assert.equal(occupied[0].intersectsBox(bounds.clone().translate(new Vector3(...secondPosition))), false);
  assert.deepEqual(bounds.min.toArray(), [-150, -30, -20]);
});

test('模型原点偏移时保持工程几何，仅通过成员位置落地并避开已移动成员', () => {
  const bounds = new Box3(new Vector3(1000, 100, 50), new Vector3(1100, 140, 70));
  assert.deepEqual(placeNextMember(bounds, []), [-1050, -120, -50]);
  const occupied = [new Box3(new Vector3(2000, -200, 0), new Vector3(2400, 200, 100))];
  assert.deepEqual(placeNextMember(bounds, occupied), [1420, -120, -50]);
});

test('定义、参数及规则编辑共用一份不可变草稿并增加修订', () => {
  const original = createComponentDocument();
  let draft = componentReducer(original, { type: 'definition.patch', patch: { name: '连接组件', category: '连接组件', description: '说明' } });
  draft = componentReducer(draft, { type: 'parameter.value', id: 'componentLength', value: 3200 });
  draft = componentReducer(draft, { type: 'rule.expression', id: 'rule-1', expression: '长度限制' });
  assert.equal(original.definition.name, '横梁组件');
  assert.equal(original.parameters[0].value, 2400);
  assert.equal(draft.definition.description, '说明');
  assert.equal(draft.parameters[0].value, 3200);
  assert.equal(draft.rules[0].expression, '长度限制');
  assert.equal(draft.revision, original.revision + 3);
  assert.equal(componentReducer(draft, { type: 'parameter.value', id: 'missing', value: 10 }), draft);
  assert.deepEqual(componentReducer(draft, { type: 'reset' }), createComponentDocument());
});

test('组件间构成规则默认为空，并与其他限制条件独立保存和删除', () => {
  let draft = createComponentDocument();
  assert.equal(draft.rules.some(rule => rule.kind === 'composition'), false);
  draft = componentReducer(draft, { type: 'rule.add', rule: { id: 'clearance', kind: 'constraint', label: '安装间隙', expression: '间隙 >= 20 mm' } });
  draft = componentReducer(draft, { type: 'rule.add', rule: { id: 'width-spacing', kind: 'composition', label: '宽度变化时保持间距', expression: '组件总宽变化时，组件间距保持 20 mm' } });
  const exported = JSON.parse(serializeComponent(draft));
  assert.equal(exported.stages.rules.find(rule => rule.id === 'width-spacing').kind, 'composition');
  assert.equal(exported.stages.rules.find(rule => rule.id === 'clearance').kind, 'constraint');
  draft = componentReducer(draft, { type: 'rule.remove', id: 'clearance' });
  assert.equal(draft.rules.some(rule => rule.id === 'clearance'), false);
  assert.equal(draft.rules.some(rule => rule.id === 'width-spacing'), true);
});

test('接口可分类为预置或自定义类型，开放接口快照同步且分类不参与连接判定', () => {
  let draft = createComponentDocument();
  draft = componentReducer(draft, { type: 'member.add', member: member('a') });
  draft = componentReducer(draft, { type: 'member.add', member: member('b') });
  draft = componentReducer(draft, { type: 'port.add', port: { id: 'port-a', name: 'A接口', source: source('a'), tags: [] } });
  draft = componentReducer(draft, { type: 'interface.type.set', memberId: 'a', interfaceId: 'face.left', connectionTypeId: 'bolt.male.v1' });
  assert.equal(draft.assembly.members[0].interfaces[0].connectionTypeId, 'bolt.male.v1');
  assert.deepEqual(draft.assembly.members[0].interfaces[0].connectableTypeIds, ['bolt.female.v1']);
  assert.equal(draft.ports[0].interface.connectionTypeId, 'bolt.male.v1');
  assert.deepEqual(draft.ports[0].interface.connectableTypeIds, ['bolt.female.v1']);
  draft = componentReducer(draft, { type: 'interface.connectable.set', memberId: 'a', interfaceId: 'face.left', connectableTypeIds: ['bolt.female.v1', 'pin.v1'] });
  assert.deepEqual(draft.assembly.members[0].interfaces[0].connectableTypeIds, ['bolt.female.v1', 'pin.v1']);
  assert.deepEqual(draft.ports[0].interface.connectableTypeIds, ['bolt.female.v1', 'pin.v1']);
  assert.equal(interfacesCompatible(draft.assembly.members[0].interfaces[0], draft.assembly.members[1].interfaces[0]).status, 'compatible');
  draft = componentReducer(draft, { type: 'interface.type.set', memberId: 'a', interfaceId: 'face.left', connectionTypeId: 'custom:专用支架接口', customTypeLabel: '专用支架接口' });
  draft = componentReducer(draft, { type: 'interface.type.set', memberId: 'b', interfaceId: 'face.left', connectionTypeId: 'bolt.female.v1' });
  assert.equal(draft.interfaceTypes[0].label, '专用支架接口');
  assert.notEqual(draft.assembly.members[1].interfaces[0].connectionTypeId, draft.assembly.members[0].interfaces[0].connectionTypeId);
  assert.equal(draft.assembly.members[1].interfaces[0].mating.family, draft.assembly.members[0].interfaces[0].mating.family);
  assert.equal(draft.assembly.members[1].interfaces[0].mating.role, draft.assembly.members[0].interfaces[0].mating.role);
  assert.equal(interfacesCompatible(draft.assembly.members[0].interfaces[0], draft.assembly.members[1].interfaces[0]).status, 'compatible');
  assert.equal(draft.ports[0].interface.connectionTypeId, 'custom:专用支架接口');
  const slot = { id: 'slot-a', name: '替换槽', required: false, baseInterface: null, memberId: null, interfaceId: null };
  draft = componentReducer(draft, { type: 'slot.add', slot });
  draft = componentReducer(draft, { type: 'slot.patch', id: 'slot-a', patch: { baseInterface: source('a'), memberId: 'b', interfaceId: 'face.left' } });
  assert.equal(draft.slots[0].memberId, 'b');
  const cleared = componentReducer(draft, { type: 'interface.type.set', memberId: 'a', interfaceId: 'face.left', connectionTypeId: null });
  assert.equal(cleared.assembly.members[0].interfaces[0].connectionTypeId, null);
  assert.equal(cleared.interfaceTypes.length, 1);
  assert.equal(cleared.ports[0].interface.connectionTypeId, null);
  assert.deepEqual(cleared.assembly.members[0].interfaces[0].connectableTypeIds, []);
  assert.equal(componentReducer(cleared, { type: 'interface.type.set', memberId: 'missing', interfaceId: 'face.left', connectionTypeId: 'bolt.male.v1' }), cleared);
  assert.equal(componentReducer(cleared, { type: 'interface.type.set', memberId: 'a', interfaceId: 'face.left', connectionTypeId: 'custom:未知' }), cleared);
});

test('接口五金配置随草稿保存，并按已连接接口汇总去重用量', () => {
  let draft = createComponentDocument();
  const male = { ...member('a'), interfaces: [{ ...member('a').interfaces[0], connectionTypeId: 'bolt.male.v1', interfaceSize: { diameter: 8 } }] };
  const female = { ...member('b'), interfaces: [{ ...member('b').interfaces[0], connectionTypeId: 'bolt.female.v1', interfaceSize: { diameter: 8 } }] };
  draft = componentReducer(draft, { type: 'member.add', member: male });
  draft = componentReducer(draft, { type: 'member.add', member: female });
  draft = componentReducer(draft, { type: 'mate.add', mate: { id: 'mate-a', from: source('a'), to: source('b'), relation: '贴合', offset: 0 } });
  const usage = summarizeHardwareUsage(draft.assembly.members, draft.assembly.mates);
  assert.deepEqual(usage, [
    { category: '垫圈', name: '平垫圈', specification: 'M8', quantity: 2 },
    { category: '螺母', name: '六角螺母', specification: 'M8', quantity: 1 },
    { category: '螺栓', name: '六角螺栓', specification: 'M8 × 长度待定', quantity: 1 },
  ]);
  assert.deepEqual(groupHardwareUsage(usage).map(({ category, varieties, quantity }) => ({ category, varieties, quantity })), [
    { category: '垫圈', varieties: 1, quantity: 2 },
    { category: '螺母', varieties: 1, quantity: 1 },
    { category: '螺栓', varieties: 1, quantity: 1 },
  ]);
  const mixed = groupHardwareUsage([...usage, { category: '螺栓', name: '六角螺栓', specification: 'M10×40', quantity: 6 }]);
  assert.equal(mixed.length, 3);
  assert.equal(mixed.find(item => item.category === '螺栓').varieties, 2);
  assert.equal(mixed.find(item => item.category === '螺栓').quantity, 7);
  assert.equal(mixed.reduce((sum, item) => sum + item.quantity, 0), 10);
  draft = componentReducer(draft, { type: 'interface.hardware.set', memberId: 'a', interfaceId: 'face.left', hardware: { mode: 'manual', items: [{ name: '螺栓套件', specification: 'M8×30', quantity: 2 }] } });
  assert.equal(draft.assembly.members[0].interfaces[0].hardware.items[0].quantity, 2);
  assert.deepEqual(componentReducer(draft, { type: 'interface.hardware.set', memberId: 'a', interfaceId: 'face.left', hardware: { mode: 'manual', items: [] } }), draft);
});

const hardwareMember = (id, hardware) => ({ ...member(id), interfaces: [{ ...member(id).interfaces[0], connectionTypeId: 'bolt.female.v1', hardware }] });
test('编辑五金保留场景和说明，并同步到公开接口', () => {
  const document = createComponentDocument();
  document.assembly.members = [member('a')];
  document.ports = [{ id: 'public', name: '安装面', tags: [], source: source('a') }];
  const hardware = { mode: 'manual', items: [{ name: '螺栓', specification: 'M8', quantity: 2 }], note: '用户确认的默认套件', scenarioId: 'bolt-through' };
  const updated = componentReducer(document, { type: 'interface.hardware.set', memberId: 'a', interfaceId: 'face.left', hardware });
  assert.deepEqual(updated.assembly.members[0].interfaces[0].hardware, hardware);
  assert.deepEqual(updated.ports[0].interface.hardware, hardware);
  assert.equal(JSON.parse(serializeComponent(updated)).stages.assembly.members[0].interfaces[0].hardware.note, hardware.note);
});
const hardwareKit = quantity => ({ mode: 'manual', items: [
  { category: '螺栓', name: '六角螺栓', specification: '已配置螺栓', quantity },
  { category: '螺母', name: '六角螺母', specification: '配套', quantity: 1 },
  { category: '垫圈', name: '平垫圈', specification: '配套', quantity: 2 },
] });
const geometryConnection = (a, b, id = `${a}-${b}`) => ({ id, a: { path: [a], interfaceId: 'face.left' }, b: { path: [b], interfaceId: 'face.left' }, mode: 'preserve-offset', origin: 'inferred', offset: [0, 13, 0] });
const hardwareGeometry = relations => ({ version: 1, axes: 'xyz', anchor: 'bottom-center', locks: [], relations, dimensions: [1, 1, 1], solverVersion: 'test', inputHash: 'test', verified: true });

test('几何装配无需另建普通连接，多零件共用节点只统计一套且手动配置优先', () => {
  const parts = [hardwareMember('a'), hardwareMember('b', hardwareKit(1)), hardwareMember('c', hardwareKit(1)), hardwareMember('unused', hardwareKit(99))];
  const geometry = hardwareGeometry([geometryConnection('a', 'b'), geometryConnection('b', 'c'), geometryConnection('a', 'c')]);
  const usage = summarizeHardwareUsage(parts, [], geometry);
  assert.equal(usage.length, 3);
  assert.equal(usage.reduce((sum, item) => sum + item.quantity, 0), 4);
  assert.equal(usage.find(item => item.category === '螺栓').specification, '已配置螺栓');
  const mate = { id: 'same-node', from: source('a'), to: source('b'), relation: '同轴', offset: 0 };
  assert.deepEqual(summarizeHardwareUsage(parts, [mate], geometry), usage);
  assert.deepEqual(summarizeHardwareUsage(parts, [], hardwareGeometry([])), []);
});

test('独立节点累加，规格按种分组，修改配置立即重算', () => {
  const parts = ['a', 'b', 'c', 'd'].map(id => hardwareMember(id, hardwareKit(1)));
  const geometry = hardwareGeometry([geometryConnection('a', 'b'), geometryConnection('c', 'd')]);
  const initial = summarizeHardwareUsage(parts, [], geometry);
  assert.equal(initial.reduce((sum, item) => sum + item.quantity, 0), 8);
  parts[0].interfaces[0].hardware.items[0].quantity = 3;
  let usage = summarizeHardwareUsage(parts, [], geometry);
  assert.equal(usage.find(item => item.category === '螺栓').quantity, 4);
  parts[0].interfaces[0].hardware.items[0].specification = '另一规格';
  usage = summarizeHardwareUsage(parts, [], geometry);
  assert.equal(groupHardwareUsage(usage).find(item => item.category === '螺栓').varieties, 2);
  assert.equal(initial.find(item => item.category === '螺栓').quantity, 2);
});

test('同一节点的自动推荐选择完整且尺寸明确的一套，不叠加通用孔侧推荐', () => {
  const parts = [hardwareMember('a'), hardwareMember('b'), hardwareMember('c')];
  parts[1].interfaces[0].interfaceSize = { diameter: 8 };
  parts[2].interfaces[0].connectionTypeId = 'hole.v1';
  const geometry = hardwareGeometry([geometryConnection('a', 'b'), geometryConnection('b', 'c')]);
  const usage = summarizeHardwareUsage(parts, [], geometry);
  assert.equal(usage.length, 3);
  assert.equal(usage.reduce((sum, item) => sum + item.quantity, 0), 4);
  assert.ok(usage.every(item => item.specification.startsWith('M8')));
  assert.deepEqual(summarizeHardwareUsage([...parts].reverse(), [], geometry), usage);
});

test('支承面及失效几何关系不生成五金，不使用五金可覆盖自动推荐', () => {
  const parts = [hardwareMember('a', { mode: 'none' }), hardwareMember('b')];
  const support = geometryConnection('a', 'b'); support.a.interfaceId = '@support:side';
  assert.deepEqual(summarizeHardwareUsage(parts, [], hardwareGeometry([support, geometryConnection('a', 'missing')])), []);
  assert.deepEqual(summarizeHardwareUsage(parts, [], hardwareGeometry([geometryConnection('a', 'b')])), []);
  parts[0].interfaces[0].hardware = { mode: 'auto' };
  assert.equal(summarizeHardwareUsage(parts, [], hardwareGeometry([geometryConnection('a', 'b')])).reduce((sum, item) => sum + item.quantity, 0), 4);
});

test('子组件实例分别累加，父级深层连接及导出接口与内部共用节点去重', () => {
  const nested = createComponentDocument();
  nested.assembly = { members: [hardwareMember('a', hardwareKit(1)), hardwareMember('b', hardwareKit(1))], mates: [] };
  nested.geometryDesign = hardwareGeometry([geometryConnection('a', 'b')]);
  nested.ports = [{ id: 'port', name: '导出接口', source: source('a'), tags: [] }];
  const instance = id => ({ ...member(id), interfaces: [{ ...nested.assembly.members[0].interfaces[0], id: 'port' }], instanceDocument: structuredClone(nested) });
  const parts = [instance('one'), instance('two'), hardwareMember('c', hardwareKit(1))];
  const relation = geometryConnection('one', 'c'); relation.a.interfaceId = 'port';
  const deep = geometryConnection('one', 'c'); deep.a.path = ['one', 'b'];
  const usage = summarizeHardwareUsage(parts, [], hardwareGeometry([relation, deep]));
  assert.equal(usage.reduce((sum, item) => sum + item.quantity, 0), 8);
  assert.equal(usage.find(item => item.category === '螺栓').quantity, 2);
});

test('子组件五金统计应用阵列和实例数量覆盖，内部共用节点按实例计数', () => {
  const nested = createComponentDocument();
  nested.parameters = [{ id: 'count', label: '数量', value: 2, unit: '个', min: 1, max: 10 }, { id: 'spacing', label: '间距', value: 100, unit: 'mm', min: 1, max: 1000 }];
  nested.assembly.members = [hardwareMember('a', hardwareKit(1)), hardwareMember('b', hardwareKit(1))];
  nested.assembly.mates = [{ id: 'pair', from: source('a'), to: source('b'), relation: '贴合', offset: 0 }];
  nested.patterns = [{ id: 'pairs', label: '连接组', memberIds: ['a', 'b'], countParameterId: 'count', spacingParameterId: 'spacing', axis: 'x' }];
  const instance = { ...member('nested'), template: { ...template, templateKind: 'component' }, parameterValues: { count: 3 }, instanceDocument: nested };
  assert.equal(summarizeHardwareUsage([instance], []).find(item => item.category === '螺栓').quantity, 3);
  assert.equal(nested.parameters[0].value, 2);
  assert.equal(summarizeHardwareUsage(nested.assembly.members, nested.assembly.mates, null, nested).find(item => item.category === '螺栓').quantity, 2);
});

test('子组件公开接口的五金修改应用到内部连接，无需额外外部连接', () => {
  const nested = createComponentDocument();
  nested.assembly.members = [hardwareMember('a', hardwareKit(1)), hardwareMember('b', hardwareKit(1))];
  nested.assembly.mates = [{ id: 'pair', from: source('a'), to: source('b'), relation: '贴合', offset: 0 }];
  nested.ports = [{ id: 'mount', name: '安装面', tags: [], source: source('a') }];
  const instance = { ...member('nested'), interfaces: [{ ...member('a').interfaces[0], id: 'mount', hardware: hardwareKit(5) }], instanceDocument: nested };
  assert.equal(summarizeHardwareUsage([instance], []).find(item => item.category === '螺栓').quantity, 5);
  assert.equal(nested.assembly.members[0].interfaces[0].hardware.items[0].quantity, 1);
});

test('嵌套组件的自定义接口类型目录可合并且名称冲突会拒绝', () => {
  let draft = createComponentDocument();
  draft = componentReducer(draft, { type: 'interface.types.merge', types: [{ id: 'custom:支架  端口', label: '支架  端口' }] });
  assert.deepEqual(draft.interfaceTypes, [{ id: 'custom:支架 端口', label: '支架 端口' }]);
  const same = componentReducer(draft, { type: 'interface.types.merge', types: [{ id: 'custom:支架 端口', label: '支架 端口' }] });
  assert.equal(same, draft);
  assert.equal(componentReducer(draft, { type: 'interface.types.merge', types: [{ id: 'custom:支架 端口', label: '另一名称' }] }), draft);
});

test('组件导出包含接口类型目录', () => {
  let draft = createComponentDocument();
  draft = componentReducer(draft, { type: 'interface.types.merge', types: [{ id: 'custom:设备安装面', label: '设备安装面' }] });
  const exported = JSON.parse(serializeComponent(draft));
  assert.deepEqual(exported.stages.interfaceTypes, [{ id: 'custom:设备安装面', label: '设备安装面' }]);
});

test('新增成员时按长宽高名称默认绑定，并允许移除尺寸来源', () => {
  const boundMember = { ...member('sized'), parameterDefinitions: [
    { id: 'length', label: '零件长度', unit: 'mm', valueType: 'number', minimum: 1000, maximum: 6000, default: 2400 },
    { id: 'width', label: '零件宽度', unit: 'mm', valueType: 'number', minimum: 100, maximum: 3000, default: 600 },
    { id: 'height', label: '零件高度', unit: 'mm', valueType: 'number', minimum: 300, maximum: 8000, default: 1800 },
  ] };
  let draft = componentReducer(createComponentDocument(), { type: 'member.add', member: boundMember });
  assert.deepEqual(draft.bindings.map(binding => binding.parameterId), ['componentLength', 'componentWidth', 'componentHeight']);
  assert.deepEqual(draft.assembly.members[0].parameterValues, { length: 2400, width: 600, height: 1800 });
  const lengthBinding = draft.bindings.find(binding => binding.parameterId === 'componentLength');
  draft = componentReducer(draft, { type: 'binding.set', id: lengthBinding.id, binding: null });
  assert.equal(draft.bindings.some(binding => binding.parameterId === 'componentLength'), false);
});

test('高度指标保留组件参数值，不从其他参数推算几何高度', () => {
  const metrics = deriveComponentMetrics([
    { id: 'componentHeight', label: '组件总高', value: 1800, unit: 'mm', min: 500, max: 6000 },
  ]);
  assert.equal(metrics.height.value, '1,800 mm');
  assert.match(metrics.height.note, /组件参数范围/);
});

test('体积由长宽高计算，重量只在存在材料信息时计算', () => {
  const missing = deriveComponentMetrics([]);
  assert.equal(missing.volume.value, '未配置');
  assert.match(missing.volume.note, /已放置成员/);
  assert.equal(missing.weight.value, '未配置');
  assert.match(missing.weight.note, /材料密度/);

  const dimensions = [
    { id: 'componentLength', label: '组件总长', value: 100, unit: 'mm', min: 10, max: 500 },
    { id: 'componentWidth', label: '组件总宽', value: 50, unit: 'mm', min: 10, max: 200 },
    { id: 'componentHeight', label: '组件总高', value: 20, unit: 'mm', min: 10, max: 200 },
  ];
  const withoutMaterial = deriveComponentMetrics(dimensions, [], [member('a')]);
  assert.equal(withoutMaterial.volume.label, '包络体积');
  assert.equal(withoutMaterial.volume.value, '0.000 m³');
  assert.match(withoutMaterial.volume.note, /不代表材料实体体积/);
  assert.equal(withoutMaterial.weight.value, '未配置');

  const withDensity = deriveComponentMetrics([...dimensions, { id: 'materialDensity', label: '材料密度', value: 7850, unit: 'kg/m3', min: 7000, max: 9000 }], [], [member('a')]);
  assert.equal(withDensity.weight.value, '未配置');
  assert.match(withDensity.weight.note, /包络体积不用于估算重量/);

  const solidPart = { ...member('solid'), parameterValues: { solidVolume: 100000, density: 7850 }, parameterDefinitions: [
    { id: 'solidVolume', label: '零件实体体积', unit: 'mm3', valueType: 'number', minimum: 0, maximum: 500000, default: 100000 },
    { id: 'density', label: '材料密度', unit: 'kg/m3', valueType: 'number', minimum: 7000, maximum: 9000, default: 7850 },
  ] };
  const withSolidProperties = deriveComponentMetrics(dimensions, [], [solidPart]);
  assert.equal(withSolidProperties.weight.value, '0.785 kg');

  const weighedMember = { ...member('b'), parameterValues: { mass: 500 }, parameterDefinitions: [{ id: 'mass', label: '质量', unit: 'g', valueType: 'number', minimum: 0, maximum: 1000, default: 500 }] };
  const withMass = deriveComponentMetrics(dimensions, [], [weighedMember]);
  assert.equal(withMass.weight.value, '0.500 kg');
});

test('组件参数绑定会继承成员范围并把值同步到成员参数', () => {
  const base = createComponentDocument();
  const boundMember = { ...member('a'), parameterDefinitions: [{ id: 'length', label: '零件长度', unit: 'mm', valueType: 'number', minimum: 1800, maximum: 4200, default: 2400 }] };
  let draft = componentReducer(base, { type: 'member.add', member: boundMember });
  const binding = { id: 'b1', parameterId: 'componentLength', memberId: 'a', memberParameterId: 'length' };
  draft = componentReducer(draft, { type: 'binding.set', id: binding.id, binding });
  const bounds = effectiveParameterBounds(draft.parameters[0], draft.bindings, draft.assembly.members);
  assert.equal(bounds.min, 1800);
  assert.equal(bounds.max, 4200);
  draft = componentReducer(draft, { type: 'parameter.value', id: 'componentLength', value: 5000 });
  assert.equal(draft.parameters[0].value, 4200);
  assert.equal(draft.assembly.members[0].parameterValues.length, 4200);
  assert.equal(JSON.parse(serializeComponent(draft)).stages.bindings[0].memberParameterId, 'length');
});

test('清空组件参数时移除绑定覆盖并让零部件回到发布默认值', () => {
  const boundMember = { ...member('a'), parameterDefinitions: [{ id: 'length', label: '零件长度', unit: 'mm', valueType: 'number', minimum: 1800, maximum: 4200, default: 2400 }] };
  let draft = componentReducer(createComponentDocument(), { type: 'member.add', member: boundMember });
  draft = componentReducer(draft, { type: 'binding.set', id: 'b1', binding: { id: 'b1', parameterId: 'componentLength', memberId: 'a', memberParameterId: 'length' } });
  draft = componentReducer(draft, { type: 'parameter.value', id: 'componentLength', value: 3600 });
  assert.equal(draft.assembly.members[0].parameterValues.length, 3600);
  draft = componentReducer(draft, { type: 'parameter.value', id: 'componentLength', value: null });
  assert.equal(draft.parameters[0].value, null);
  assert.equal(Object.hasOwn(draft.assembly.members[0].parameterValues, 'length'), false);
  assert.equal(validateComponent(draft).find(check => check.id === 'parameters').status, 'fail');
});

test('整数型成员绑定会把有效范围收敛到整数并同步整数值', () => {
  const boundMember = { ...member('integer-member'), parameterDefinitions: [{ id: 'count', label: '数量', unit: '件', valueType: 'integer', minimum: 2.2, maximum: 8.7, default: 4 }] };
  let draft = componentReducer(createComponentDocument(), { type: 'parameter.add', parameter: { id: 'componentCount', label: '组件数量', value: 4, unit: '件', min: 1, max: 20 } });
  draft = componentReducer(draft, { type: 'member.add', member: boundMember });
  draft = componentReducer(draft, { type: 'binding.set', id: 'count-binding', binding: { id: 'count-binding', parameterId: 'componentCount', memberId: 'integer-member', memberParameterId: 'count' } });
  assert.equal(draft.parameters.at(-1).value, 4);
  draft = componentReducer(draft, { type: 'parameter.value', id: 'componentCount', value: 9.4 });
  assert.equal(draft.parameters.at(-1).value, 8);
  assert.equal(draft.assembly.members[0].parameterValues.count, 8);
  assert.equal(effectiveParameterBounds(draft.parameters.at(-1), draft.bindings, draft.assembly.members).min, 3);
});

test('组件参数可以新增和删除，并清理关联绑定', () => {
  const parameter = { id: 'componentWidth', label: '组件宽度', value: 800, unit: 'mm', min: 100, max: 2000 };
  let draft = componentReducer(createComponentDocument(), { type: 'parameter.add', parameter });
  const boundMember = { ...member('a'), parameterValues: { width: 900 }, parameterDefinitions: [{ id: 'width', label: '宽度', unit: 'mm', valueType: 'number', minimum: 200, maximum: 1500, default: 900 }] };
  draft = componentReducer(draft, { type: 'member.add', member: boundMember });
  assert.equal(draft.parameters.some(item => item.id === 'componentWidth'), true);
  draft = componentReducer(draft, { type: 'binding.set', id: 'b-width', binding: { id: 'b-width', parameterId: 'componentWidth', memberId: 'a', memberParameterId: 'width' } });
  assert.equal(draft.bindings.filter(item => item.parameterId === 'componentWidth').length, 1);
  draft = componentReducer(draft, { type: 'parameter.remove', id: 'componentWidth' });
  assert.equal(draft.parameters.some(item => item.id === 'componentWidth'), false);
  assert.equal(draft.bindings.some(item => item.parameterId === 'componentWidth'), false);
});

test('通用构成规则按数量、间距和轴保存，并在删除来源时清理成员', () => {
  let draft = createComponentDocument();
  draft = componentReducer(draft, { type: 'parameter.add', parameter: { id: 'supportCount', label: '支撑数量', value: 3, unit: '个', min: 1, max: 8 } });
  draft = componentReducer(draft, { type: 'parameter.add', parameter: { id: 'supportPitch', label: '支撑间距', value: 450, unit: 'mm', min: 0, max: 1200 } });
  draft = componentReducer(draft, { type: 'member.add', member: member('support') });
  draft = componentReducer(draft, { type: 'member.add', member: member('brace') });
  const pattern = { id: 'support-array', label: '支撑阵列', memberIds: ['support', 'brace'], countParameterId: 'supportCount', spacingParameterId: 'supportPitch', axis: 'z' };
  draft = componentReducer(draft, { type: 'pattern.add', pattern });
  assert.deepEqual(draft.patterns, [pattern]);
  const result = JSON.parse(serializeComponent(draft));
  assert.equal(result.stages.patterns[0].countParameterId, 'supportCount');
  assert.equal(validateComponent(draft).find(check => check.id === 'patterns').status, 'pass');
  draft = componentReducer(draft, { type: 'member.remove', id: 'support' });
  assert.deepEqual(draft.patterns[0].memberIds, ['brace']);
  draft = componentReducer(draft, { type: 'parameter.remove', id: 'supportCount' });
  assert.equal(draft.patterns.length, 0);
});

test('组件构成按参数绑定驱动零部件并重复完整成员组', () => {
  let draft = createComponentDocument();
  draft = componentReducer(draft, { type: 'parameter.add', parameter: { id: 'supportCount', label: '支撑数量', value: 3, unit: '个', min: 1, max: 8 } });
  draft = componentReducer(draft, { type: 'parameter.add', parameter: { id: 'supportPitch', label: '支撑间距', value: 450, unit: 'mm', min: 0, max: 1200 } });
  draft = componentReducer(draft, { type: 'parameter.add', parameter: { id: 'beamWidth', label: '梁宽', value: 600, unit: 'mm', min: 200, max: 1000 } });
  const beam = { ...member('beam'), parameterDefinitions: [{ id: 'width', label: '零件宽度', unit: 'mm', valueType: 'number', minimum: 250, maximum: 900, default: 500 }] };
  const brace = member('brace');
  brace.position = [25, 0, 0];
  draft = componentReducer(draft, { type: 'member.add', member: beam });
  draft = componentReducer(draft, { type: 'member.add', member: brace });
  draft = componentReducer(draft, { type: 'binding.set', id: 'width-binding', binding: { id: 'width-binding', parameterId: 'beamWidth', memberId: 'beam', memberParameterId: 'width' } });
  draft = componentReducer(draft, { type: 'pattern.add', pattern: { id: 'support-group', label: '支撑组', memberIds: ['beam', 'brace'], countParameterId: 'supportCount', spacingParameterId: 'supportPitch', axis: 'z' } });

  const instances = resolveComponentComposition(draft, { supportCount: 4.4, supportPitch: 300, beamWidth: 1200 });
  assert.equal(instances.length, 8);
  assert.deepEqual(instances.slice(0, 4).map(item => item.position[2]), [0, 300, 600, 900]);
  assert.deepEqual(instances.slice(4).map(item => item.position), [[25, 0, 0], [25, 0, 300], [25, 0, 600], [25, 0, 900]]);
  assert.ok(instances.slice(0, 4).every(item => item.parameterValues.width === 900));
  assert.equal(instances[1].sourceMemberId, 'beam');
  assert.equal(instances[1].patternInstance, true);
});

test('嵌套组件保留其内部绑定和构成规则', () => {
  let nested = createComponentDocument();
  nested.parameters = [
    { id: 'memberCount', label: '成员数量', value: 2, unit: '个', min: 1, max: 6 },
    { id: 'memberPitch', label: '成员间距', value: 200, unit: 'mm', min: 50, max: 1000 },
    { id: 'railLength', label: '梁长', value: 1000, unit: 'mm', min: 500, max: 2500 },
  ];
  const rail = { ...member('rail'), parameterDefinitions: [{ id: 'length', label: '零件长度', unit: 'mm', valueType: 'number', minimum: 500, maximum: 2000, default: 1000 }] };
  nested.assembly.members = [rail];
  nested.bindings = [{ id: 'rail-length-binding', parameterId: 'railLength', memberId: 'rail', memberParameterId: 'length' }];
  nested.patterns = [{ id: 'rail-array', label: '梁组', memberIds: ['rail'], countParameterId: 'memberCount', spacingParameterId: 'memberPitch', axis: 'x' }];

  const wrapper = createComponentDocument();
  wrapper.parameters = [
    { id: 'outerCount', label: '外层数量', value: 3, unit: '个', min: 1, max: 8 },
    { id: 'outerPitch', label: '外层间距', value: 300, unit: 'mm', min: 0, max: 1200 },
    { id: 'outerRailLength', label: '外层梁长', value: 1400, unit: 'mm', min: 500, max: 2000 },
  ];
  const nestedMember = {
    ...member('nested-component'),
    template: { ...template, templateKind: 'component' },
    parameterValues: { memberCount: 2, memberPitch: 200, railLength: 1000 },
    parameterDefinitions: nested.parameters.map(parameter => ({ id: parameter.id, label: parameter.label, unit: parameter.unit, valueType: ['个'].includes(parameter.unit) ? 'integer' : 'number', minimum: parameter.min, maximum: parameter.max, default: parameter.value })),
  };
  wrapper.assembly.members = [nestedMember];
  wrapper.bindings = [
    { id: 'count-binding', parameterId: 'outerCount', memberId: 'nested-component', memberParameterId: 'memberCount' },
    { id: 'pitch-binding', parameterId: 'outerPitch', memberId: 'nested-component', memberParameterId: 'memberPitch' },
    { id: 'length-binding', parameterId: 'outerRailLength', memberId: 'nested-component', memberParameterId: 'railLength' },
  ];

  const wrapperMembers = resolveComponentComposition(wrapper);
  const nestedMembers = resolveComponentComposition(nested, wrapperMembers[0].parameterValues);
  assert.equal(nestedMembers.length, 3);
  assert.deepEqual(nestedMembers.map(item => item.position[0]), [0, 300, 600]);
  assert.ok(nestedMembers.every(item => item.parameterValues.length === 1400));
});

test('同一发布版本可以添加多个成员，成员值不修改模板和原始输入', () => {
  const input = member('a');
  let draft = componentReducer(createComponentDocument(), { type: 'member.add', member: input });
  draft = componentReducer(draft, { type: 'member.add', member: member('b') });
  input.template.version = 99;
  draft = componentReducer(draft, { type: 'member.patch', id: 'a', patch: { position: [100, 0, 0], parameterValues: { length: 3000 } } });
  assert.equal(draft.assembly.members.length, 2);
  assert.deepEqual(draft.assembly.members[0].template, template);
  assert.equal(draft.assembly.members[1].parameterValues.length, 2400);
  assert.deepEqual(draft.assembly.members[0].position, [100, 0, 0]);
  assert.equal(componentReducer(draft, { type: 'member.add', member: member('a') }), draft);
});

test('删除成员清理连接、继承接口和绑定，保留其他成员的数据与槽位定义', () => {
  let draft = createComponentDocument();
  draft = { ...draft, assembly: { members: [member('a'), member('b'), member('c')], mates: [
    { id: 'ab', from: source('a'), to: source('b'), relation: '贴合', offset: 0 },
    { id: 'bc', from: source('b'), to: source('c'), relation: '贴合', offset: 0 },
  ] }, ports: [
    { id: 'pa', name: '接口 A', source: source('a'), tags: [] },
    { id: 'pb', name: '接口 B', source: source('b'), tags: [] },
  ], bindings: [
    { id: 'ba', parameterId: 'componentLength', memberId: 'a', memberParameterId: 'length' },
    { id: 'bb', parameterId: 'componentLength', memberId: 'b', memberParameterId: 'length' },
  ], slots: [{ id: 'slot', name: '横梁槽位', memberId: 'a', required: true }] };
  const result = componentReducer(draft, { type: 'member.remove', id: 'a' });
  assert.deepEqual(result.assembly.members.map(m => m.id), ['b', 'c']);
  assert.deepEqual(result.assembly.mates.map(m => m.id), ['bc']);
  assert.deepEqual(result.ports.map(p => p.id), ['pb']);
  assert.deepEqual(result.bindings.map(b => b.id), ['bb']);
  assert.equal(result.slots[0].memberId, null);
  assert.equal(draft.slots[0].memberId, 'a');
  assert.equal(result.revision, draft.revision + 1);
});

test('添加连接及继承接口使用结构化引用并拒绝不存在的来源', () => {
  let draft = createComponentDocument();
  draft.assembly.members = [member('member.a'), member('member.b')];
  const sourceInterface = {
    ...draft.assembly.members[0].interfaces[0], declarationMode: 'featureDerived', interfaceType: 'adjustable',
    geometryRefs: ['slotFace'], parameterRefs: ['slotWidth'], region: { mode: 'rectangle', uSpanExpression: 'slotWidth', vSpan: 12, countExpression: 'slotCount' },
  };
  draft.assembly.members[0].interfaces[0] = sourceInterface;
  const mate = { id: 'mate', from: source('member.a'), to: source('member.b'), relation: '贴合', offset: 0 };
  draft = componentReducer(draft, { type: 'mate.add', mate });
  assert.equal(draft.assembly.mates[0].from.interfaceId, 'face.left');
  assert.equal(componentReducer(draft, { type: 'mate.add', mate: { ...mate, id: 'duplicate-endpoint', from: source('member.b'), to: source('member.a') } }), draft);
  assert.equal(componentReducer(draft, { type: 'mate.add', mate: { ...mate, id: 'invalid', to: source('missing') } }), draft);
  const port = { id: 'port', name: '外部接口', source: source('member.a'), tags: [] };
  draft = componentReducer(draft, { type: 'port.add', port });
  assert.equal(draft.ports.length, 1);
  assert.deepEqual(draft.ports[0].interface, sourceInterface);
  assert.equal(JSON.parse(serializeComponent(draft)).stages.ports[0].interface.region.countExpression, 'slotCount');
  assert.equal(componentReducer(draft, { type: 'port.add', port: { id: 'stale', name: '过期接口', source: source('member.b'), tags: [], interface: { ...sourceInterface, name: 'stale' } } }), draft);
  const staleSnapshot = { ...draft, ports: [{ ...draft.ports[0], interface: { ...sourceInterface, name: '旧名称' } }] };
  assert.equal(validateComponent(staleSnapshot).find(check => check.id === 'ports').status, 'fail');
  assert.equal(componentReducer(draft, { type: 'port.add', port: { ...port, id: 'again' } }), draft);
  const disconnected = componentReducer(draft, { type: 'mate.remove', id: mate.id });
  assert.equal(disconnected.assembly.mates.length, 0);
  assert.equal(disconnected.assembly.members[0].interfaces[0].id, sourceInterface.id);
  assert.equal(disconnected.ports.length, 1);
});

test('对外接口可按成员逐项开放、取消和改名', () => {
  let draft = createComponentDocument();
  const first = member('member.a');
  const second = member('member.b');
  first.name = '横梁';
  second.name = '立柱';
  draft.assembly.members = [first, second];
  const firstPort = { id: 'port.a', name: '横梁-左端面', source: source('member.a'), tags: ['end-face'] };
  const secondPort = { id: 'port.b', name: '立柱-左端面', source: source('member.b'), tags: ['end-face'] };

  draft = componentReducer(draft, { type: 'port.add', port: firstPort });
  draft = componentReducer(draft, { type: 'port.add', port: secondPort });
  assert.deepEqual(draft.ports.map(port => port.source.memberId), ['member.a', 'member.b']);
  assert.equal(componentReducer(draft, { type: 'port.add', port: { ...secondPort, id: 'port.duplicate' } }), draft);

  const renamed = componentReducer(draft, { type: 'port.rename', id: 'port.b', name: '  安装接口  ' });
  assert.equal(renamed.ports[1].name, '安装接口');
  assert.equal(componentReducer(renamed, { type: 'port.rename', id: 'port.b', name: '   ' }), renamed);
  assert.equal(JSON.parse(serializeComponent(renamed)).stages.ports[1].name, '安装接口');

  const removed = componentReducer(renamed, { type: 'port.remove', id: 'port.a' });
  assert.deepEqual(removed.ports.map(port => port.id), ['port.b']);
  assert.equal(componentReducer(removed, { type: 'port.remove', id: 'missing' }), removed);
});

test('槽位支持基准接口、兼容占用、重复防护和成员清理', () => {
  const first = { ...member('base'), interfaces: [{ ...member('base').interfaces[0], connectionGender: 'male', interfaceSize: { diameter: 10 }, connectionMethod: '插接' }] };
  const second = { ...member('candidate'), interfaces: [{ ...member('candidate').interfaces[0], connectionGender: 'female', interfaceSize: { diameter: 10 }, connectionMethod: '插接' }] };
  const incompatible = { ...member('bad'), interfaces: [{ ...member('bad').interfaces[0], mating: {
    version: 1, family: 'pin-hole', role: 'hole', dimensions: {}, allowedRelations: ['同轴'], capacity: 1,
  } }] };
  let draft = { ...createComponentDocument(), assembly: { members: [first, second, incompatible], mates: [] } };
  draft = componentReducer(draft, { type: 'slot.add', slot: { id: 'slot-a', name: '  安装位  ', required: true, baseInterface: null, memberId: null, interfaceId: null } });
  assert.equal(draft.slots[0].name, '安装位');
  draft = componentReducer(draft, { type: 'slot.patch', id: 'slot-a', patch: { required: false } });
  assert.equal(draft.slots[0].required, false);
  draft = componentReducer(draft, { type: 'slot.patch', id: 'slot-a', patch: { required: true } });
  draft = componentReducer(draft, { type: 'slot.patch', id: 'slot-a', patch: { baseInterface: source('base') } });
  draft = componentReducer(draft, { type: 'slot.patch', id: 'slot-a', patch: { memberId: 'candidate', interfaceId: 'face.left' } });
  assert.equal(draft.slots[0].memberId, 'candidate');
  assert.equal(validateComponent(draft).find(check => check.id === 'slots').status, 'pass');
  assert.equal(componentReducer(draft, { type: 'slot.patch', id: 'slot-a', patch: { memberId: 'bad', interfaceId: 'face.left' } }), draft);
  const duplicate = componentReducer(draft, { type: 'slot.add', slot: { id: 'slot-b', name: '第二槽位', required: false, baseInterface: source('base'), memberId: null, interfaceId: null } });
  assert.notEqual(duplicate, draft);
  assert.equal(componentReducer(duplicate, { type: 'slot.patch', id: 'slot-b', patch: { memberId: 'candidate', interfaceId: 'face.left' } }), duplicate);
  const removed = componentReducer(draft, { type: 'member.remove', id: 'base' });
  assert.equal(removed.slots[0].baseInterface, null);
  assert.equal(removed.slots[0].memberId, 'candidate');
  assert.equal(validateComponent({ ...removed, slots: [{ id: 'legacy', name: '旧槽位', required: false, memberId: null }] }).find(check => check.id === 'slots').status, 'fail');
});

test('基础验证检查固定版本、来源、绑定和数值，未执行能力不会显示通过', () => {
  let draft = createComponentDocument();
  draft.assembly.members = [member('a')];
  draft.ports = [{ id: 'p', name: '接口', source: source('a'), tags: [] }];
  let checks = validateComponent(draft);
  assert.equal(checks.find(c => c.id === 'references').status, 'pass');
  assert.equal(checks.find(c => c.id === 'rules.execution').status, 'pending');
  draft.parameters[0].value = null;
  draft.assembly.members[0].template.sha256 = 'bad';
  draft.ports[0].source.memberId = 'missing';
  draft.bindings = [{ id: 'b', parameterId: 'unknown', memberId: 'a', memberParameterId: 'length' }];
  checks = validateComponent(draft);
  for (const id of ['parameters', 'references', 'ports', 'bindings']) assert.equal(checks.find(c => c.id === id).status, 'fail');
});

test('导出保留原主体结构和完整版本引用，不包含页面或渲染状态', () => {
  const draft = createComponentDocument();
  draft.assembly.members = [member('a')];
  draft.definition.description = '导出说明';
  const result = JSON.parse(serializeComponent({ ...draft, selectedId: 'ui-only', previewTemplate: { secret: 'runtime-only' } }));
  assert.equal(result.schemaVersion, 'component-1.0');
  assert.equal(result.name, '横梁组件');
  assert.equal(result.stages.definition.description, '导出说明');
  assert.equal(result.stages.parameters.componentLength, 2400);
  assert.equal(result.stages.assembly.members[0].memberId, 'a');
  assert.equal(result.stages.assembly.members[0].partTemplateVersion, 'version.1');
  assert.deepEqual(result.stages.assembly.members[0].partTemplateRef, template);
  assert.equal('selectedId' in result, false);
  assert.equal(JSON.stringify(result).includes('runtime-only'), false);
  assert.ok(result.stages.validation.some(check => check.status === 'pending' && check.passed === false));
});

test('项目定义扩展字段可通过补丁更新并完整导出', () => {
  let draft = createComponentDocument();
  const patch = {
    projectCode: 'RACK-2026-01', owner: '张工', organization: '研发部', searchTags: ['横梁', '可调'],
    connectionForms: {
      internal: { mode: 'preset', value: '螺栓连接', details: 'M8 紧固' },
      interComponent: { mode: 'custom', value: '挂钩插接', details: '免工具拆装' },
    },
    designConstraints: '跨度不超过 2400 mm，层高可调范围 50 mm',
    evidence: [{ id: 'e1', name: '安装参考.png', mediaType: 'image/png', size: 1024, addedAt: '2026-10-28T00:00:00.000Z' }],
  };
  draft = componentReducer(draft, { type: 'definition.patch', patch });
  assert.equal(draft.definition.projectCode, patch.projectCode);
  assert.equal(draft.definition.connectionForms.interComponent.mode, 'custom');
  assert.deepEqual(draft.definition.searchTags, patch.searchTags);
  const result = JSON.parse(serializeComponent(draft));
  assert.deepEqual(result.stages.definition, { ...createComponentDocument().definition, ...patch });
});

test('导出保留旧连接和接口字段，并附带可无歧义读取的结构化引用', () => {
  const draft = createComponentDocument();
  draft.assembly.members = [member('a'), member('b')];
  draft.assembly.mates = [{ id: 'm', from: source('a'), to: source('b'), relation: '贴合', offset: 0 }];
  draft.ports = [{ id: 'p', name: '接口', source: source('a'), tags: [] }];
  const result = JSON.parse(serializeComponent(draft));
  assert.equal(result.stages.assembly.mates[0].from, 'a.face.left');
  assert.deepEqual(result.stages.assembly.mates[0].fromRef, { memberId: 'a', interfaceId: 'face.left' });
  assert.equal(result.stages.ports[0].sourceMemberId, 'a');
  assert.equal(result.stages.ports[0].sourceInterfaceId, 'face.left');
  assert.equal(result.stages.assembly.members[0].bindings.length, 2400);
});

test('组件编码匹配零部件平台的大写字母数字格式', () => {
  const draft = createComponentDocument();
  draft.definition.code = 'CMP-001_A';
  assert.equal(validateComponent(draft).find(check => check.id === 'code.format').status, 'pass');
  draft.definition.code = 'bad code';
  assert.equal(validateComponent(draft).find(check => check.id === 'code.format').status, 'fail');
  draft.definition.code = 'AB';
  assert.equal(validateComponent(draft).find(check => check.id === 'code.format').status, 'fail');
});

test('定义阶段的项目元数据、两级连接说明、约束和证据引用会保存并导出', () => {
  const original = createComponentDocument();
  const evidenceFiles = [{ id: 'evidence-1', fileName: '连接示意.png', mediaType: 'image/png', size: 12, sha256: 'b'.repeat(64), dataUrl: 'data:image/png;base64,AA==' }];
  const draft = componentReducer(original, { type: 'definition.patch', patch: {
    projectCode: 'RACK-2026-001', owner: '张工', organization: '结构组', searchTags: ['货架', '横梁'],
    partConnectionType: '自定义', partConnectionCustom: '零部件采用端板螺栓连接',
    componentConnectionType: '卡扣连接', designConstraints: '横梁长度可调，端部需避开立柱加强筋', evidenceFiles,
  } });
  const exported = JSON.parse(serializeComponent(draft));
  assert.equal(draft.definition.projectCode, 'RACK-2026-001');
  assert.equal(draft.definition.code, '');
  assert.equal(draft.definition.owner, '张工');
  assert.equal(exported.stages.definition.organization, '结构组');
  assert.deepEqual(exported.stages.definition.searchTags, ['货架', '横梁']);
  assert.equal(exported.stages.definition.partConnectionCustom, '零部件采用端板螺栓连接');
  assert.equal(exported.stages.definition.componentConnectionType, '卡扣连接');
  assert.equal(exported.stages.definition.designConstraints, '横梁长度可调，端部需避开立柱加强筋');
  assert.deepEqual(exported.stages.definition.evidenceFiles, evidenceFiles);
});
