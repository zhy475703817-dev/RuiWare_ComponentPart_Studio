import { getInterface, hasInterface, samePartInterface } from "./component.ts";
import type { ComponentDocument } from "./component.ts";
import { effectiveParameterBounds } from "./parameterMetrics.ts";
import { isValidComponentCode } from "./componentCode.ts";
import { assessInterfaceCompatibility } from "./interfaceCompatibility.ts";
import { columnFrameMembers, hasBuiltInBraces } from "./bracePolicy.ts";
import { auditHardwareSelection } from "./hardwareSelection.ts";
import { selectionConfirmed } from "./selectionProgress.ts";

export type ValidationCheck = { id: string; label: string; status: "pass" | "fail" | "pending"; message: string };

function braceRulesValid(document: ComponentDocument): boolean {
  const rules = document.braceGenerationRules || [];
  const ruleIds = new Set(rules.map(rule => rule.id));
  const columns = new Set(rules.flatMap(rule => [rule.leftColumnMemberId, rule.rightColumnMemberId]));
  const prototypes = rules.flatMap(rule => [rule.horizontalMemberId, rule.diagonalMemberId]);
  if (ruleIds.size !== rules.length || new Set(prototypes).size !== prototypes.length || prototypes.some(id => columns.has(id))) return false;
  const validPattern = (pattern: string) => {
    const tokens = [...pattern.matchAll(/\{index(?::0?(\d+)d)?\}/g)];
    if (tokens.length !== 1) return false;
    const width = tokens[0][1];
    return (width === undefined || width.length <= 2 && Number(width) >= 1 && Number(width) <= 10)
      && !/[{}]/.test(pattern.replace(tokens[0][0], ""));
  };
  return rules.every(rule => {
    const ids = [rule.heightParameterId, rule.pitchParameterId, rule.bottomOffsetParameterId, rule.topClearanceParameterId];
    if (!rule.id.trim() || !rule.label.trim() || new Set(ids).size !== 4) return false;
    const values = [...ids, ...(rule.diagonalPitchParameterId ? [rule.diagonalPitchParameterId] : [])]
      .map(id => document.parameters.find(parameter => parameter.id === id));
    if (values.some(p => !p || p.unit !== "mm" || p.min < 0 || p.max < p.min || p.value === null || !Number.isFinite(p.value))) return false;
    if (values[1]!.value! <= 0 || values[0]!.value! < values[2]!.value! + values[3]!.value!
      || values.length > 4 && values[4]!.value! <= 0) return false;
    const memberIds = [rule.leftColumnMemberId, rule.rightColumnMemberId, ...[rule.horizontalMemberId, rule.diagonalMemberId]];
    if (new Set(memberIds).size !== 4 || memberIds.some(id => !document.assembly.members.some(member => member.id === id))) return false;
    if ([rule.horizontalMemberId, rule.diagonalMemberId].some(id => {
      const source = document.assembly.members.find(member => member.id === id)!;
      return source.generatedBy != null && ruleIds.has(source.generatedBy);
    })) return false;
    if (![[rule.horizontalMemberId, rule.horizontalLeftInterfaceId], [rule.horizontalMemberId, rule.horizontalRightInterfaceId],
      [rule.diagonalMemberId, rule.diagonalLeftInterfaceId], [rule.diagonalMemberId, rule.diagonalRightInterfaceId]]
      .every(([memberId, interfaceId]) => hasInterface(document, { memberId, interfaceId }))) return false;
    if (rule.horizontalLeftInterfaceId === rule.horizontalRightInterfaceId || rule.diagonalLeftInterfaceId === rule.diagonalRightInterfaceId) return false;
    return [rule.leftColumnInterfacePattern ?? "hole.{index}", rule.rightColumnInterfacePattern ?? "hole.{index}",
      rule.diagonalLeftColumnInterfacePattern, rule.diagonalRightColumnInterfacePattern]
      .every(pattern => pattern === undefined || pattern === null || validPattern(pattern));
  });
}

export function validateComponent(document: ComponentDocument, codeUnique = true): ValidationCheck[] {
  const { members, mates } = document.assembly;
  const hardware = auditHardwareSelection(members, mates, document.geometryDesign, document.ports);
  const memberIds = new Set(members.map(member => member.id));
  const parameterIds = new Set(document.parameters.map(parameter => parameter.id));
  const occupiedInterfaces = new Set<string>();
  const slotsValid = document.slots.every(slot => {
    if (!slot.id.trim() || !slot.name.trim() || !slot.baseInterface || !hasInterface(document, slot.baseInterface)) return false;
    if (slot.memberId === null && slot.interfaceId === null) return !slot.required;
    if (!slot.memberId || !slot.interfaceId) return false;
    const assignment = { memberId: slot.memberId, interfaceId: slot.interfaceId };
    if (!hasInterface(document, assignment) || slot.memberId === slot.baseInterface.memberId) return false;
    const key = `${slot.memberId}:${slot.interfaceId}`;
    if (occupiedInterfaces.has(key)) return false;
    occupiedInterfaces.add(key);
    const baseMember = members.find(member => member.id === slot.baseInterface!.memberId);
    const targetMember = members.find(member => member.id === assignment.memberId);
    return assessInterfaceCompatibility(getInterface(document, slot.baseInterface), getInterface(document, assignment), undefined, baseMember, targetMember).status === "compatible";
  }) && new Set(document.slots.map(slot => slot.id)).size === document.slots.length;
  const check = (id: string, label: string, passed: boolean, failure: string): ValidationCheck => ({ id, label, status: passed ? "pass" : "fail", message: passed ? "基础数据检查通过" : failure });
  return [
    check("definition", "组件名称", document.definition.name.trim().length > 0, "请填写组件名称"),
    ...(document.assemblyPlan ? [check("selection", "组件选型确认", selectionConfirmed(document), "请按预设位置选齐零件并确认选型")] : []),
    check("code.format", "组件编码格式", isValidComponentCode(document.definition.code), "编码须以大写字母开头，仅包含大写字母、数字、下划线或短横线，长度 3–40 位"),
    check("code.unique", "组件编码唯一", codeUnique, "该编码已被其他组件草稿使用"),
    check("members", "装配成员", members.length > 0 && members.every(member => member.id.trim()) && memberIds.size === members.length, "请加入零部件，成员标识需唯一"),
    check("references", "固定版本引用", members.length > 0 && members.every(member => member.template.publicationId.trim() && member.template.templateId.trim() && Number.isSafeInteger(member.template.version) && member.template.version > 0 && /^[a-f0-9]{64}$/i.test(member.template.sha256)), "成员需引用有效发布版本及模板包校验值"),
    check("mates", "内部连接数据", new Set(mates.map(mate => mate.id)).size === mates.length && mates.every(mate => {
      if (!hasInterface(document, mate.from) || !hasInterface(document, mate.to) || mate.from.memberId === mate.to.memberId || !Number.isFinite(mate.offset)) return false;
      const source = getInterface(document, mate.from), target = getInterface(document, mate.to);
      const sourceMember = members.find(member => member.id === mate.from.memberId), targetMember = members.find(member => member.id === mate.to.memberId);
      if (assessInterfaceCompatibility(source, target, mate.relation, sourceMember, targetMember).status !== "compatible") return false;
      return [mate.from, mate.to].every(endpoint => mates.filter(item =>
        item.from.memberId === endpoint.memberId && item.from.interfaceId === endpoint.interfaceId ||
        item.to.memberId === endpoint.memberId && item.to.interfaceId === endpoint.interfaceId).length <= (getInterface(document, endpoint)?.mating?.capacity || 0));
    }), "连接两端必须引用有效的不同零部件接口，且每个接口只能连接一次"),
    check("ports", "对外接口", document.ports.length > 0 && document.ports.every(port => port.name.trim().length > 0 && hasInterface(document, port.source) && (port.interface === undefined || samePartInterface(port.interface, getInterface(document, port.source)))), "请继承有效的零部件接口，并检查接口信息是否仍与来源一致"),
    check("parameters", "参数范围", document.parameters.length > 0 && parameterIds.size === document.parameters.length && document.parameters.every(parameter => parameter.value !== null && Number.isFinite(parameter.value) && Number.isFinite(parameter.min) && Number.isFinite(parameter.max) && parameter.min <= parameter.max && parameter.value >= parameter.min && parameter.value <= parameter.max), "参数需为范围内的有效数值"),
    check("bindings", "参数绑定来源", document.bindings.every(binding => {
      const parameter = document.parameters.find(item => item.id === binding.parameterId);
      const member = members.find(item => item.id === binding.memberId);
      const definition = member?.parameterDefinitions?.find(item => item.id === binding.memberParameterId);
      return Boolean(parameter && member && definition && Object.hasOwn(member.parameterValues, binding.memberParameterId)
        && ["number", "integer"].includes(definition.valueType)
          && definition.unit === parameter.unit
        && (definition.minimum === null || definition.minimum <= parameter.max)
        && (definition.maximum === null || definition.maximum >= parameter.min)
        && (definition.valueType !== "integer" || Math.ceil(Math.max(parameter.min, definition.minimum ?? -Infinity)) <= Math.floor(Math.min(parameter.max, definition.maximum ?? Infinity))));
    }) && document.parameters.every(parameter => {
      const bounds = effectiveParameterBounds(parameter, document.bindings, members);
      return bounds.min <= bounds.max;
    }), "参数绑定引用了不存在的成员参数，或与成员参数范围没有交集"),
    check("patterns", "组件构成规则", document.patterns.every(pattern => {
      const count = document.parameters.find(parameter => parameter.id === pattern.countParameterId);
      const spacing = document.parameters.find(parameter => parameter.id === pattern.spacingParameterId);
      return pattern.memberIds.length > 0 && new Set(pattern.memberIds).size === pattern.memberIds.length
        && pattern.memberIds.every(id => memberIds.has(id))
        && count !== undefined && ["个", "件"].includes(count.unit) && count.value !== null && Number.isInteger(count.value)
        && count.min >= 1 && count.min <= count.value && count.value <= count.max
        && spacing !== undefined && spacing.unit === "mm" && spacing.value !== null && spacing.value >= 0
        && spacing.min >= 0 && spacing.min <= spacing.value && spacing.value <= spacing.max;
    }) && new Set(document.patterns.flatMap(pattern => pattern.memberIds)).size === document.patterns.reduce((total, pattern) => total + pattern.memberIds.length, 0), "重复构成规则引用无效成员、参数或重叠成员"),
    ...(columnFrameMembers(document) ? [check("brace.builtin", "柱片内置补齐", hasBuiltInBraces(document), "柱片模板须在制作时内置完整补齐规则、覆盖立柱和撑杆并绑定高度；完成增高、缩短验收后交付")] : []),
    ...(document.braceGenerationRules?.length ? [check("brace.rules", "撑杆生成规则", braceRulesValid(document), "撑杆规则引用无效成员、参数、单位或撑杆接口，或多条规则重复使用同一撑杆原型")] : []),
    check("slots", "槽位引用", slotsValid, "槽位缺少有效基准接口、占用接口不兼容，或必填槽位尚未分配"),
    { id: "hardware.selection", label: "连接五金选型", status: hardware.complete ? "pass" : "pending",
      message: hardware.complete ? `已检查 ${hardware.total} 个已连接节点，五金配置已明确` : `${hardware.pending} 个已连接节点五金待确认；请在接口阶段查看选型清单` },
    { id: "assembly.solve", label: "几何联动检查", status: document.geometryDesign?.verified ? "pass" : "pending", message: document.geometryDesign?.verified ? "实际外形及已配置几何约束通过" : "请在参数阶段试算并应用几何联动；当前未验证" },
    { id: "rules.execution", label: "工程规则执行", status: "pending", message: "当前仅保存规则说明，尚未接入规则执行" },
  ];
}
