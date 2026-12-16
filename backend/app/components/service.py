import math
import re

from .models import ComponentAction, ComponentDocument, InterfaceSource, TypedAction
from .interface_compatibility import assess_interface_compatibility
from .hardware_selection import audit_hardware_selection
from .brace_policy import brace_rule_conflicts, valid_interface_pattern, built_in_brace_issues, column_frame_members
from .component_recipes import apply_plan_action, selection_confirmed

PRESET_INTERFACE_TYPE_IDS = {
    "bolt.male.v1", "bolt.female.v1", "threaded.stud.v1", "threaded.hole.v1",
    "pin.v1", "hole.v1", "weld.surface.v1", "snap.hook.v1", "snap.slot.v1",
    "rail.v1", "rail.slot.v1", "plane.contact.v1", "shaft.v1", "bore.v1",
}
DEFAULT_CONNECTABLE_TYPE_IDS = {
    "bolt.male.v1": ["bolt.female.v1"], "bolt.female.v1": ["bolt.male.v1"],
    "threaded.stud.v1": ["threaded.hole.v1"], "threaded.hole.v1": ["threaded.stud.v1"],
    "pin.v1": ["hole.v1"], "hole.v1": ["pin.v1"], "weld.surface.v1": ["weld.surface.v1"],
    "snap.hook.v1": ["snap.slot.v1"], "snap.slot.v1": ["snap.hook.v1"],
    "rail.v1": ["rail.slot.v1"], "rail.slot.v1": ["rail.v1"],
    "plane.contact.v1": ["plane.contact.v1"], "shaft.v1": ["bore.v1"], "bore.v1": ["shaft.v1"],
}

COMPONENT_CODE_PATTERN = re.compile(r"^[A-Z][A-Z0-9_-]{2,39}$")


class ComponentError(Exception):
    def __init__(self, status: int, code: str, current: dict | None = None, *, message: str | None = None, details: list | None = None):
        super().__init__(code)
        self.status = status
        self.code = code
        self.current = current
        self.message, self.details = message, details

    def as_dict(self) -> dict:
        error = {"code": self.code}
        if self.current is not None:
            error["current"] = self.current
        if self.message is not None:
            error['message'] = self.message
        if self.details is not None:
            error['details'] = self.details
        return {"error": error}


def create_component_document() -> ComponentDocument:
    return ComponentDocument.model_validate({
        "schemaVersion": "component-1.0", "templateKind": "component", "revision": 1,
        "unitSystem": "mm-kg-s", "coordinateSystem": "right-handed-z-up",
        "definition": {
            "name": "横梁组件", "code": "", "category": "货架组件", "description": "由多个已发布零部件组成的可复用组件模板",
            "projectCode": "", "owner": "", "organization": "", "searchTags": [],
            "partConnectionType": "螺栓连接", "partConnectionCustom": "",
            "componentConnectionType": "螺栓连接", "componentConnectionCustom": "",
            "connectionForms": {
                "internal": {"mode": "preset", "value": "螺栓连接", "details": ""},
                "interComponent": {"mode": "preset", "value": "插接/卡扣", "details": ""},
            },
            "designConstraints": "", "evidenceFiles": [], "evidence": [],
        },
        "assembly": {"members": [], "mates": []}, "ports": [], "interfaceTypes": [], "slots": [], "bindings": [], "patterns": [],
        "parameters": [
            {"id": "componentLength", "label": "组件总长", "value": 2400, "unit": "mm", "min": 1000, "max": 6000},
            {"id": "componentWidth", "label": "组件总宽", "value": 600, "unit": "mm", "min": 100, "max": 3000},
            {"id": "componentHeight", "label": "组件总高", "value": 1800, "unit": "mm", "min": 300, "max": 8000},
        ],
        "rules": [{"id": "rule-1", "kind": "constraint", "label": "工程限制", "expression": "组件总长必须在 1000~6000 mm 范围内"}],
    })


DIMENSION_ALIASES = {
    "length": ("componentLength", "length", "overallLength", "总长", "长度"),
    "width": ("componentWidth", "width", "overallWidth", "总宽", "宽度"),
    "height": ("componentHeight", "height", "overallHeight", "总高", "高度"),
}


def _brace_rule_error(document: ComponentDocument, rule) -> str | None:
    """Return a stable validation code for a declarative brace rule."""
    members = document.assembly.members
    parameter_ids = {item.id for item in document.parameters}
    parameters_by_id = {item.id: item for item in document.parameters}
    members_by_id = {item.id: item for item in members}
    if not rule.id.strip() or not rule.label.strip():
        return "INVALID_BRACE_RULE"
    references = (
        rule.heightParameterId, rule.pitchParameterId, rule.bottomOffsetParameterId, rule.topClearanceParameterId,
    )
    if len(set(references)) != 4 or any(item not in parameter_ids for item in references):
        return "INVALID_BRACE_RULE_PARAMETERS"
    references = (*references, *([rule.diagonalPitchParameterId] if rule.diagonalPitchParameterId else []))
    if any(item not in parameter_ids for item in references):
        return "INVALID_BRACE_RULE_PARAMETERS"
    if any(parameters_by_id[item].unit != "mm" for item in references):
        return "INVALID_BRACE_RULE_UNIT"
    if any(parameters_by_id[item].min < 0 or parameters_by_id[item].max < parameters_by_id[item].min for item in references):
        return "INVALID_BRACE_RULE_RANGE"
    values = [parameters_by_id[item].value for item in references]
    if any(value is None or not math.isfinite(value) for value in values):
        return "INVALID_BRACE_RULE_RANGE"
    height, pitch, bottom, top = values[:4]
    if pitch <= 0 or height < bottom + top or rule.diagonalPitchParameterId and parameters_by_id[rule.diagonalPitchParameterId].value <= 0:
        return "INVALID_BRACE_RULE_RANGE"
    for member_id in (rule.leftColumnMemberId, rule.rightColumnMemberId, rule.horizontalMemberId, rule.diagonalMemberId):
        if member_id not in members_by_id:
            return "INVALID_BRACE_RULE_MEMBER"
    for member_id, interface_id in (
        (rule.horizontalMemberId, rule.horizontalLeftInterfaceId), (rule.horizontalMemberId, rule.horizontalRightInterfaceId),
        (rule.diagonalMemberId, rule.diagonalLeftInterfaceId), (rule.diagonalMemberId, rule.diagonalRightInterfaceId),
    ):
        if not any(item.id == interface_id for item in members_by_id[member_id].interfaces):
            return "INVALID_BRACE_RULE_INTERFACE"
    if rule.horizontalLeftInterfaceId == rule.horizontalRightInterfaceId or rule.diagonalLeftInterfaceId == rule.diagonalRightInterfaceId:
        return "INVALID_BRACE_RULE_INTERFACE"
    patterns = [rule.leftColumnInterfacePattern, rule.rightColumnInterfacePattern,
                rule.diagonalLeftColumnInterfacePattern, rule.diagonalRightColumnInterfacePattern]
    if any(not valid_interface_pattern(pattern) for pattern in patterns if pattern is not None):
        return "INVALID_BRACE_RULE_PATTERN"
    if rule.leftColumnMemberId == rule.rightColumnMemberId:
        return "INVALID_BRACE_RULE_COLUMNS"
    if len({rule.leftColumnMemberId, rule.rightColumnMemberId, rule.horizontalMemberId, rule.diagonalMemberId}) != 4:
        return "INVALID_BRACE_RULE_MEMBER_ROLE"
    return None


def _numeric_member_value(member: dict, aliases: tuple[str, ...]) -> float | None:
    for identifier, value in member.get("parameterValues", {}).items():
        if identifier.lower() in {alias.lower() for alias in aliases} and isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            return float(value)
    for definition in member.get("parameterDefinitions", []):
        if not any(definition.get(key, "").lower() in {alias.lower() for alias in aliases} for key in ("id", "label")):
            continue
        value = member.get("parameterValues", {}).get(definition["id"], definition.get("default"))
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            return float(value)
    return None


def _member_extent(member: dict, axis: int) -> tuple[float, float] | None:
    axes = (DIMENSION_ALIASES["length"], DIMENSION_ALIASES["width"], DIMENSION_ALIASES["height"])
    dimensions = [_numeric_member_value(member, aliases) for aliases in axes]
    if dimensions[axis] is None:
        return None
    half = [max(0.0, value) / 2 if value is not None else 0.0 for value in dimensions]
    x, y, z = member.get("rotation", [0, 0, 0])
    a, b, c, d, e, f = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    rotation = (
        (c * e, -c * f, d),
        (a * f + b * d * e, -a * e + b * d * f, -b * c),
        (b * f - a * d * e, b * e + a * d * f, a * c),
    )
    radius = sum(abs(factor) * half[index] for index, factor in enumerate(rotation[axis]))
    center = float(member.get("position", [0, 0, 0])[axis])
    return center - radius, center + radius


def _round_component_integer(value: float) -> int:
    # Match Math.round without rounding the intermediate sum at a half-integer.
    lower = math.floor(value)
    return lower + 1 if value - lower >= 0.5 else lower


def _infer_envelope_dimensions(parameters: list[dict], members: list[dict], patterns: list[dict]) -> dict[str, float | None]:
    expanded = []
    by_id = {parameter["id"]: parameter for parameter in parameters}
    for member in members:
        expanded.append(member)
        for pattern in patterns:
            if member["id"] not in pattern["memberIds"]:
                continue
            count = max(1, _round_component_integer(by_id.get(pattern["countParameterId"], {}).get("value") or 1))
            spacing = by_id.get(pattern["spacingParameterId"], {}).get("value") or 0
            axis = {"x": 0, "y": 1, "z": 2}[pattern["axis"]]
            for index in range(1, count):
                copy = {**member, "position": list(member["position"])}
                copy["position"][axis] += spacing * index
                expanded.append(copy)
    values: list[float | None] = []
    for axis in range(3):
        extents = [extent for member in expanded if (extent := _member_extent(member, axis)) is not None]
        values.append(max(0.0, max(end for _, end in extents) - min(start for start, _ in extents)) if extents else None)
    return dict(zip(("length", "width", "height"), values))


def has_interface(document: ComponentDocument, source: InterfaceSource) -> bool:
    return any(member.id == source.memberId and any(item.id == source.interfaceId for item in member.interfaces)
               for member in document.assembly.members)


def get_interface(document: ComponentDocument, source: InterfaceSource):
    for member in document.assembly.members:
        if member.id == source.memberId:
            return next((item for item in member.interfaces if item.id == source.interfaceId), None)
    return None


def _interface_size(interface):
    size = interface.interfaceSize or {}
    unit = str(size.get("unit", "")).strip().lower()
    scale = {"m": 1000, "meter": 1000, "meters": 1000, "米": 1000, "cm": 10, "centimeter": 10, "centimeters": 10, "厘米": 10,
             "in": 25.4, "inch": 25.4, "inches": 25.4, "英寸": 25.4, "ft": 304.8, "foot": 304.8, "feet": 304.8, "英尺": 304.8}.get(unit, 1)
    tolerance = float(size.get("tolerance", 0) or 0) * scale
    diameter = size.get("diameter")
    if isinstance(diameter, (int, float)) and diameter > 0:
        return "round", [diameter * scale], tolerance
    values = sorted(float(value) * scale for key in ("width", "height", "depth")
                    if isinstance((value := size.get(key)), (int, float)) and value > 0)
    if values:
        return f"rect-{len(values)}", values, tolerance
    region = interface.region or {}
    values = sorted(float(value) for key in ("uSpan", "vSpan")
                    if isinstance((value := region.get(key)), (int, float)) and value > 0)
    return (f"rect-{len(values)}", values, 0) if values else None


def interfaces_compatible(a, b):
    assessment = assess_interface_compatibility(a, b)
    return assessment.compatible, next((item.message for item in assessment.checks if item.status != "pass"), "")


def apply_action(document: ComponentDocument, action: TypedAction) -> ComponentDocument:
    action = ComponentAction.validate_python(action)
    if document.uprightFrame and (action.type.startswith(('member.', 'assemblyPlan.', 'parameter.', 'binding.', 'pattern.', 'brace.')) or action.type == 'model.restore'):
        raise ComponentError(422, 'FRAME_WORKFLOW_REQUIRED', message='请通过柱片拼装面板调整型号、孔位和尺寸。')
    if document.geometryDesign and (action.type in ("pattern.add", "binding.set") or action.type == "parameter.value" and (
        action.id.startswith("geometryEnvelope") or any(b.parameterId == action.id for b in document.bindings)
        or any(action.id in (p.countParameterId, p.spacingParameterId) for p in document.patterns))):
        raise ComponentError(422, "GEOMETRY_RESIZE_REQUIRED")
    family = action.type.split(".", 1)[0]
    data = document.model_dump(by_alias=True)
    if family == 'assemblyPlan':
        apply_plan_action(data, action)
    elif action.type == "model.restore":
        if document.assemblyPlan and {m.id for m in action.model.assembly.members} - {m.id for m in document.assembly.members}:
            raise ComponentError(422, 'SELECTION_POSITION_REQUIRED', message='请通过预设位置更换零件。')
        data.update(action.model.model_dump(by_alias=True, exclude={
            field for field in ("parameters", "interfaceTypes") if getattr(action.model, field) is None
        }))
    elif action.type == "reset":
        data = create_component_document().model_dump(by_alias=True)
        data["revision"] = document.revision
        if document.assemblyPlan is not None:
            data['assemblyPlan'] = {**document.assemblyPlan.model_dump(), 'selections': {},
                                    'positionMemberIds': {}, 'confirmedSelectionHash': None}
    elif action.type == "definition.patch":
        patch = action.patch.model_dump(exclude_unset=True)
        if isinstance(patch.get("code"), str):
            patch["code"] = patch["code"].upper()
        data["definition"].update(patch)
    elif family == "member":
        if data.get('assemblyPlan') and action.type == 'member.add':
            raise ComponentError(422, 'SELECTION_POSITION_REQUIRED', message='请在预设位置中选择零件。')
        _apply_member_action(data, action)
    elif family in ("mate", "slot", "port", "interface"):
        if not _apply_interface_action(data, action, document=document):
            return document
    elif family in ("binding", "parameter", "pattern"):
        _apply_parameter_action(data, action, document=document)
    elif action.type == "brace.rule.set":
        rule = action.rule.model_dump()
        if (error := _brace_rule_error(document, action.rule)) is not None:
            messages = {
                'INVALID_BRACE_RULE_PATTERN': '孔列模式必须含一个编号占位符，如 hole.{index:03d}；补零宽度限1到10。',
                'INVALID_BRACE_RULE_UNIT': '高度、余量及横撑和斜撑孔距参数均须使用 mm 单位。',
                'INVALID_BRACE_RULE_PARAMETERS': '请引用已定义的高度、孔距和余量参数；高度、横撑孔距、底部余量、顶部余量需分别使用独立参数。',
                'INVALID_BRACE_RULE_RANGE': '请检查高度和余量范围，横撑与斜撑孔距必须为正数。',
                'INVALID_BRACE_RULE_INTERFACE': '撑杆两端须引用存在且不同的真实接口。',
            }
            raise ComponentError(422, error, message=messages.get(error))
        if any(item["id"] == rule["id"] for item in data.get("braceGenerationRules", [])):
            data["braceGenerationRules"] = [item for item in data["braceGenerationRules"] if item["id"] != rule["id"]]
        data.setdefault("braceGenerationRules", []).append(rule)
        if conflicts := brace_rule_conflicts(data):
            raise ComponentError(422, conflicts[0]['code'], message=conflicts[0]['message'], details=conflicts)
    elif action.type == "rule.add":
        rule = action.rule.model_dump()
        if not rule["id"].strip() or not rule["expression"].strip() or any(item["id"] == rule["id"] for item in data["rules"]):
            raise ComponentError(422, "INVALID_RULE")
        data["rules"].append(rule)
    elif action.type == "rule.remove":
        if not any(item["id"] == action.id for item in data["rules"]):
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        data["rules"] = [item for item in data["rules"] if item["id"] != action.id]
    elif action.type == "rule.expression":
        rule = next((item for item in data["rules"] if item["id"] == action.id), None)
        if rule is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        rule["expression"] = action.expression
    if plan := data.get('assemblyPlan'):
        old_values = {m.id: m.parameterValues for m in document.assembly.members}
        changed_values = action.type in ('member.patch', 'model.restore') and any(
            m['id'] in plan['positionMemberIds'].values() and old_values.get(m['id']) != m['parameterValues']
            for m in data['assembly']['members'])
        if not selection_confirmed(data) or changed_values:
            plan['confirmedSelectionHash'] = None
    if data.get("geometryDesign") and action.type not in ("definition.patch", "rule.expression", "rule.add", "rule.remove", "interface.hardware.set"):
        data["geometryDesign"]["verified"] = False
    if data == document.model_dump(by_alias=True):
        return document
    data["revision"] = document.revision + 1
    return ComponentDocument.model_validate(data)


def _apply_member_action(data: dict, action: TypedAction) -> None:
    if action.type == "member.add" and data.get("geometryDesign"):
        if any(member["id"] == action.member.id for member in data["assembly"]["members"]):
            raise ComponentError(422, "DUPLICATE_ID")
        data["assembly"]["members"].append(action.member.model_dump(by_alias=True))
    elif action.type == "member.add":
        if any(member["id"] == action.member.id for member in data["assembly"]["members"]):
            raise ComponentError(422, "DUPLICATE_ID")
        previous_inferred = _infer_envelope_dimensions(data["parameters"], data["assembly"]["members"], data["patterns"])
        first_member = not data["assembly"]["members"]
        member = action.member.model_dump(by_alias=True)
        data["assembly"]["members"].append(member)
        existing = {(item["parameterId"], item["memberId"], item["memberParameterId"]) for item in data["bindings"]}
        for parameter in data["parameters"]:
            parameter_text = f"{parameter['id']} {parameter['label']}".lower()
            axis = "length" if "length" in parameter_text or "长" in parameter_text else "width" if "width" in parameter_text or "宽" in parameter_text else "height" if "height" in parameter_text or "高" in parameter_text else None
            names = DIMENSION_ALIASES.get(axis, ())
            definition = next((item for item in member.get("parameterDefinitions", [])
                               if item.get("unit") == parameter["unit"] and item.get("valueType") in ("number", "integer")
                               and any(alias.lower() in item.get(key, "").lower() for key in ("id", "label") for alias in names)), None)
            if definition is None:
                continue
            if first_member and parameter["value"] is not None and isinstance(definition.get("default"), (int, float)) and not isinstance(definition.get("default"), bool):
                minimum = max(parameter["min"], definition.get("minimum") if definition.get("minimum") is not None else float("-inf"))
                maximum = min(parameter["max"], definition.get("maximum") if definition.get("maximum") is not None else float("inf"))
                parameter["value"] = min(maximum, max(minimum, definition["default"]))
            key = (parameter["id"], member["id"], definition["id"])
            if key not in existing:
                data["bindings"].append({"id": f"{member['id']}:{parameter['id']}:{definition['id']}", "parameterId": parameter["id"], "memberId": member["id"], "memberParameterId": definition["id"]})
                existing.add(key)
        inferred = _infer_envelope_dimensions(data["parameters"], data["assembly"]["members"], data["patterns"])
        defaults = {"componentLength": 2400, "componentWidth": 600, "componentHeight": 1800}
        for parameter in data["parameters"]:
            parameter_text = f"{parameter['id']} {parameter['label']}".lower()
            axis = "length" if "length" in parameter_text or "长" in parameter_text else "width" if "width" in parameter_text or "宽" in parameter_text else "height" if "height" in parameter_text or "高" in parameter_text else None
            value = inferred.get(axis) if axis else None
            previous_value = previous_inferred.get(axis) if axis else None
            untouched = defaults.get(parameter["id"]) == parameter["value"] or parameter["value"] is not None and previous_value is not None and abs(previous_value - parameter["value"]) < 1e-8
            if value is not None and untouched:
                parameter["value"] = min(parameter["max"], max(parameter["min"], value))
        member["parameterValues"] = dict(member.get("parameterValues", {}))
        for binding in data["bindings"]:
            if binding["memberId"] != member["id"]:
                continue
            parameter = next(item for item in data["parameters"] if item["id"] == binding["parameterId"])
            definition = next(item for item in member.get("parameterDefinitions", []) if item["id"] == binding["memberParameterId"])
            if parameter["value"] is None:
                continue
            minimum = max(parameter["min"], definition.get("minimum") if definition.get("minimum") is not None else float("-inf"))
            maximum = min(parameter["max"], definition.get("maximum") if definition.get("maximum") is not None else float("inf"))
            if minimum <= maximum:
                value = _round_component_integer(parameter["value"]) if definition.get("valueType") == "integer" else parameter["value"]
                member["parameterValues"][definition["id"]] = min(maximum, max(minimum, value))
    elif action.type in ("member.patch", "member.remove"):
        member = next((member for member in data["assembly"]["members"] if member["id"] == action.id), None)
        if member is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        if action.type == "member.patch":
            member.update(action.patch.model_dump(exclude_unset=True))
        else:
            data["assembly"]["members"] = [item for item in data["assembly"]["members"] if item["id"] != action.id]
            data["assembly"]["mates"] = [item for item in data["assembly"]["mates"] if item["from"]["memberId"] != action.id and item["to"]["memberId"] != action.id]
            if "groups" in data["assembly"]:
                groups = [{**group, "memberIds": [identifier for identifier in group["memberIds"] if identifier != action.id]}
                          for group in data["assembly"]["groups"]]
                groups = [group for group in groups if group["memberIds"]]
                group_ids = {group["id"] for group in groups}
                for group in groups:
                    if group.get("parentId") not in group_ids:
                        group.pop("parentId", None)
                data["assembly"]["groups"] = groups
            data["ports"] = [item for item in data["ports"] if item["source"]["memberId"] != action.id]
            data["bindings"] = [item for item in data["bindings"] if item["memberId"] != action.id]
            data["patterns"] = [
                {**pattern, "memberIds": [identifier for identifier in pattern["memberIds"] if identifier != action.id]}
                for pattern in data["patterns"] if any(identifier != action.id for identifier in pattern["memberIds"])
            ]
            for slot in data["slots"]:
                if slot["memberId"] == action.id:
                    slot["memberId"] = None
                    slot["interfaceId"] = None
                if (slot.get("baseInterface") or {}).get("memberId") == action.id:
                    slot["baseInterface"] = None


def _apply_interface_action(data: dict, action: TypedAction, *, document: ComponentDocument) -> bool:
    """Return false for actions that bypass revision and verification updates."""
    if action.type == "mate.add":
        mate = action.mate
        if not has_interface(document, mate.from_) or not has_interface(document, mate.to) or mate.from_.memberId == mate.to.memberId:
            raise ComponentError(422, "INVALID_REFERENCE")
        source, target = get_interface(document, mate.from_), get_interface(document, mate.to)
        source_member = next((item for item in document.assembly.members if item.id == mate.from_.memberId), None)
        target_member = next((item for item in document.assembly.members if item.id == mate.to.memberId), None)
        assessment = assess_interface_compatibility(source, target, mate.relation, source_member, target_member)
        if assessment.status != "compatible":
            raise ComponentError(422, "INCOMPATIBLE_INTERFACE" if assessment.status == "incompatible" else "INTERFACE_REQUIRES_REVIEW",
                                 [{"code": item.code, "status": item.status, "message": item.message} for item in assessment.checks])
        def endpoint_usage(member_id, interface_id):
            return sum(1 for item in document.assembly.mates if
                (item.from_.memberId == member_id and item.from_.interfaceId == interface_id) or
                (item.to.memberId == member_id and item.to.interfaceId == interface_id))
        if source is None or target is None or endpoint_usage(mate.from_.memberId, mate.from_.interfaceId) >= source.mating.capacity or endpoint_usage(mate.to.memberId, mate.to.interfaceId) >= target.mating.capacity:
            raise ComponentError(422, "ENDPOINT_ALREADY_CONSUMED")
        if any(item.id == mate.id or (item.from_ == mate.from_ and item.to == mate.to) for item in document.assembly.mates):
            raise ComponentError(422, "DUPLICATE_CONNECTION")
        data["assembly"]["mates"].append(mate.model_dump(by_alias=True))
    elif action.type == "mate.remove":
        if not any(item["id"] == action.id for item in data["assembly"]["mates"]):
            return False
        data["assembly"]["mates"] = [item for item in data["assembly"]["mates"] if item["id"] != action.id]
    elif action.type == "slot.add":
        slot = action.slot
        name = slot.name.strip()
        if any(item["id"] == slot.id for item in data["slots"]):
            raise ComponentError(422, "DUPLICATE_ID")
        if not slot.id.strip() or not name:
            raise ComponentError(422, "INVALID_SLOT_NAME")
        if slot.baseInterface is not None and not has_interface(document, slot.baseInterface):
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        if slot.memberId is not None or slot.interfaceId is not None:
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        data["slots"].append({**slot.model_dump(by_alias=True), "name": name})
    elif action.type == "slot.patch":
        slot_data = next((item for item in data["slots"] if item["id"] == action.id), None)
        if slot_data is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        patch = action.patch.model_dump(by_alias=True, exclude_unset=True)
        if not patch:
            return False
        if "name" in patch:
            name = (patch["name"] or "").strip()
            if not name:
                raise ComponentError(422, "INVALID_SLOT_NAME")
            patch["name"] = name
        if "required" in patch and patch["required"] is None:
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        occupancy_fields = {"memberId", "interfaceId"}
        occupancy_patched = occupancy_fields.intersection(patch)
        if occupancy_patched and occupancy_patched != occupancy_fields:
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        base_changed = "baseInterface" in patch and patch["baseInterface"] != slot_data.get("baseInterface")
        if base_changed and not occupancy_patched:
            patch["memberId"] = None
            patch["interfaceId"] = None
        if patch.get("baseInterface") is not None and not has_interface(document, InterfaceSource.model_validate(patch["baseInterface"])):
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        if patch.get("baseInterface", slot_data.get("baseInterface")) is None and occupancy_patched and (patch["memberId"] is not None or patch["interfaceId"] is not None):
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        slot_data.update(patch)
        if slot_data.get("baseInterface") is None:
            slot_data["memberId"] = None
            slot_data["interfaceId"] = None
        member_id, interface_id = slot_data.get("memberId"), slot_data.get("interfaceId")
        if (member_id is None) != (interface_id is None):
            raise ComponentError(422, "INVALID_SLOT_REFERENCE")
        if member_id is not None:
            base_data = slot_data.get("baseInterface")
            if not base_data:
                raise ComponentError(422, "INVALID_SLOT_REFERENCE")
            base = InterfaceSource.model_validate(base_data)
            target = InterfaceSource(memberId=member_id, interfaceId=interface_id)
            if not has_interface(document, target) or member_id == base.memberId:
                raise ComponentError(422, "INVALID_SLOT_REFERENCE")
            assessment = assess_interface_compatibility(get_interface(document, base), get_interface(document, target), context_a=next((member for member in document.assembly.members if member.id == base.memberId), None), context_b=next((member for member in document.assembly.members if member.id == target.memberId), None))
            if not assessment.compatible:
                raise ComponentError(422, "INCOMPATIBLE_SLOT_INTERFACE")
            if any(item["id"] != action.id and item.get("memberId") == member_id and item.get("interfaceId") == interface_id for item in data["slots"]):
                raise ComponentError(422, "DUPLICATE_SLOT_INTERFACE")
    elif action.type == "slot.remove":
        if not any(item["id"] == action.id for item in data["slots"]):
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        data["slots"] = [item for item in data["slots"] if item["id"] != action.id]
    elif action.type == "port.add":
        port = action.port
        name = port.name.strip()
        if not name:
            raise ComponentError(422, "INVALID_PORT_NAME")
        source_member = next((member for member in document.assembly.members if member.id == port.source.memberId), None)
        source_interface = next((item for item in (source_member.interfaces if source_member else []) if item.id == port.source.interfaceId), None)
        if source_interface is None:
            raise ComponentError(422, "INVALID_REFERENCE")
        if any(item.id == port.id or item.source == port.source for item in document.ports):
            raise ComponentError(422, "DUPLICATE_PORT")
        # New clients send the source declaration as a snapshot so physical
        # size, mode, and geometry references remain visible after inheritance.
        # Reject a mismatched snapshot instead of publishing stale metadata.
        if port.interface is not None and port.interface != source_interface:
            raise ComponentError(422, "INTERFACE_SNAPSHOT_MISMATCH")
        data["ports"].append({
            **{**port.model_dump(by_alias=True), "name": name},
            "interface": source_interface.model_dump(by_alias=True),
        })
    elif action.type in ("port.remove", "port.rename"):
        port = next((item for item in data["ports"] if item["id"] == action.id), None)
        if port is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        if action.type == "port.remove":
            data["ports"] = [item for item in data["ports"] if item["id"] != action.id]
        else:
            name = action.name.strip()
            if not name:
                raise ComponentError(422, "INVALID_PORT_NAME")
            port["name"] = name
    elif action.type == "interface.type.set":
        member = next((item for item in data["assembly"]["members"] if item["id"] == action.memberId), None)
        interface = next((item for item in (member["interfaces"] if member else []) if item["id"] == action.interfaceId), None)
        if interface is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        connection_type_id = action.connectionTypeId.strip() if action.connectionTypeId else None
        if action.customTypeLabel is not None:
            label = " ".join(action.customTypeLabel.split())
            if not label or not connection_type_id or connection_type_id != f"custom:{label}" or len(connection_type_id) > 120:
                raise ComponentError(422, "INVALID_INTERFACE_TYPE")
            existing = next((item for item in data["interfaceTypes"] if item["id"] == connection_type_id), None)
            if existing and existing["label"] != label:
                raise ComponentError(422, "INVALID_INTERFACE_TYPE")
            if not existing:
                if len(data["interfaceTypes"]) >= 500:
                    raise ComponentError(422, "INTERFACE_TYPE_LIMIT")
                data["interfaceTypes"].append({"id": connection_type_id, "label": label})
        elif connection_type_id and connection_type_id not in PRESET_INTERFACE_TYPE_IDS and not any(item["id"] == connection_type_id for item in data["interfaceTypes"]):
            raise ComponentError(422, "INVALID_INTERFACE_TYPE")
        raw_connectable = action.connectableTypeIds if action.connectableTypeIds is not None else DEFAULT_CONNECTABLE_TYPE_IDS.get(connection_type_id, [])
        allowed_ids = {item["id"] for item in data["interfaceTypes"]} | PRESET_INTERFACE_TYPE_IDS
        connectable_type_ids = list(dict.fromkeys(item.strip() for item in raw_connectable if item.strip()))
        if len(connectable_type_ids) > 50 or any(item not in allowed_ids for item in connectable_type_ids):
            raise ComponentError(422, "INVALID_INTERFACE_TYPE")
        interface["connectionTypeId"] = connection_type_id
        interface["connectableTypeIds"] = connectable_type_ids
        for port in data["ports"]:
            if port["source"]["memberId"] == action.memberId and port["source"]["interfaceId"] == action.interfaceId:
                if port.get("interface") is None:
                    port["interface"] = dict(interface)
                else:
                    port["interface"]["connectionTypeId"] = connection_type_id
                    port["interface"]["connectableTypeIds"] = connectable_type_ids
    elif action.type == "interface.connectable.set":
        member = next((item for item in data["assembly"]["members"] if item["id"] == action.memberId), None)
        interface = next((item for item in (member["interfaces"] if member else []) if item["id"] == action.interfaceId), None)
        if interface is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        allowed_ids = {item["id"] for item in data["interfaceTypes"]} | PRESET_INTERFACE_TYPE_IDS
        connectable_type_ids = list(dict.fromkeys(item.strip() for item in action.connectableTypeIds if item.strip()))
        if len(connectable_type_ids) != len(action.connectableTypeIds) or len(connectable_type_ids) > 50 or any(item not in allowed_ids for item in connectable_type_ids):
            raise ComponentError(422, "INVALID_INTERFACE_TYPE")
        interface["connectableTypeIds"] = connectable_type_ids
        for port in data["ports"]:
            if port["source"]["memberId"] == action.memberId and port["source"]["interfaceId"] == action.interfaceId and port.get("interface") is not None:
                port["interface"]["connectableTypeIds"] = connectable_type_ids
    elif action.type == "interface.hardware.set":
        member = next((item for item in data["assembly"]["members"] if item["id"] == action.memberId), None)
        interface = next((item for item in (member["interfaces"] if member else []) if item["id"] == action.interfaceId), None)
        if interface is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        hardware = action.hardware.model_dump(exclude_unset=True)
        for field in ("scenarioId", "note"):
            if isinstance(hardware.get(field), str):
                hardware[field] = hardware[field].strip()
        if hardware.get("mode") == "manual" and not hardware.get("items"):
            raise ComponentError(422, "INVALID_INTERFACE_HARDWARE")
        hardware["items"] = [{
            **({"category": item["category"].strip()} if item.get("category", "") and item["category"].strip() else {}),
            "name": item["name"].strip(), "specification": item["specification"].strip(), "quantity": item["quantity"],
        } for item in hardware.get("items", [])] if hardware["mode"] == "manual" else []
        if any(not item["name"] for item in hardware["items"]):
            raise ComponentError(422, "INVALID_INTERFACE_HARDWARE")
        interface["hardware"] = hardware
        for port in data["ports"]:
            if port["source"]["memberId"] == action.memberId and port["source"]["interfaceId"] == action.interfaceId:
                if port.get("interface") is None:
                    port["interface"] = dict(interface)
                else:
                    port["interface"]["hardware"] = hardware
    elif action.type == "interface.types.merge":
        existing_types = {item["id"]: item for item in data["interfaceTypes"]}
        requested_types = {}
        additions = []
        for item in action.types:
            label = " ".join(item.label.split())
            type_id = " ".join(item.id.split())
            if not label or not type_id.startswith("custom:") or type_id != f"custom:{label}" or len(type_id) > 120:
                raise ComponentError(422, "INVALID_INTERFACE_TYPE")
            existing = existing_types.get(type_id)
            if existing and existing["label"] != label:
                raise ComponentError(422, "INVALID_INTERFACE_TYPE")
            requested = requested_types.get(type_id)
            if requested and requested != label:
                raise ComponentError(422, "INVALID_INTERFACE_TYPE")
            requested_types[type_id] = label
            if not existing and not requested:
                additions.append({"id": type_id, "label": label})
        if len(data["interfaceTypes"]) + len(additions) > 500:
            raise ComponentError(422, "INTERFACE_TYPE_LIMIT")
        data["interfaceTypes"].extend(additions)
    return True


def _apply_parameter_action(data: dict, action: TypedAction, *, document: ComponentDocument) -> None:
    if action.type == "binding.set":
        data["bindings"] = [item for item in data["bindings"] if item["id"] != action.id]
        if action.binding is not None:
            if action.binding.id != action.id:
                raise ComponentError(422, "INVALID_BINDING")
            parameter = next((item for item in document.parameters if item.id == action.binding.parameterId), None)
            member = next((item for item in document.assembly.members if item.id == action.binding.memberId), None)
            definition = next((item for item in (member.parameterDefinitions if member else []) if item.id == action.binding.memberParameterId), None)
            if parameter is None or member is None or definition is None or definition.valueType not in ("number", "integer") or definition.unit != parameter.unit:
                raise ComponentError(422, "INVALID_BINDING")
            data["bindings"].append(action.binding.model_dump())
            targets = [item for item in data["bindings"] if item["parameterId"] == parameter.id]
            target_definitions = []
            for target_binding in targets:
                target_member = next(entry for entry in data["assembly"]["members"] if entry["id"] == target_binding["memberId"])
                target_definition = next((entry for entry in target_member.get("parameterDefinitions", []) if entry["id"] == target_binding["memberParameterId"]), None)
                if target_definition is None or target_definition.get("unit") != parameter.unit or target_definition.get("valueType") not in ("number", "integer"):
                    raise ComponentError(422, "INVALID_BINDING")
                target_definitions.append(target_definition)
            minimum = max([parameter.min, *(item["minimum"] for item in target_definitions if item.get("minimum") is not None)])
            maximum = min([parameter.max, *(item["maximum"] for item in target_definitions if item.get("maximum") is not None)])
            integer_bound = any(item["valueType"] == "integer" for item in target_definitions)
            lower = math.ceil(minimum) if integer_bound else minimum
            upper = math.floor(maximum) if integer_bound else maximum
            if lower > upper:
                raise ComponentError(422, "INVALID_BINDING_RANGE")
            parameter_data = next(item for item in data["parameters"] if item["id"] == parameter.id)
            if parameter_data["value"] is not None:
                current = _round_component_integer(parameter_data["value"]) if integer_bound else parameter_data["value"]
                parameter_data["value"] = min(upper, max(lower, current))
                for target_binding in targets:
                    target_member = next(entry for entry in data["assembly"]["members"] if entry["id"] == target_binding["memberId"])
                    target_member["parameterValues"][target_binding["memberParameterId"]] = parameter_data["value"]
    elif action.type == "parameter.add":
        if any(item["id"] == action.parameter.id for item in data["parameters"]):
            raise ComponentError(422, "DUPLICATE_ID")
        if action.parameter.min > action.parameter.max or action.parameter.value is None or not action.parameter.min <= action.parameter.value <= action.parameter.max:
            raise ComponentError(422, "INVALID_PARAMETER_RANGE")
        data["parameters"].append(action.parameter.model_dump())
    elif action.type == "parameter.remove":
        if not any(item["id"] == action.id for item in data["parameters"]):
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        data["parameters"] = [item for item in data["parameters"] if item["id"] != action.id]
        data["bindings"] = [item for item in data["bindings"] if item["parameterId"] != action.id]
        data["patterns"] = [item for item in data["patterns"] if item["countParameterId"] != action.id and item["spacingParameterId"] != action.id]
    elif action.type == "pattern.add":
        pattern = action.pattern
        parameter_by_id = {item.id: item for item in document.parameters}
        count = parameter_by_id.get(pattern.countParameterId)
        spacing = parameter_by_id.get(pattern.spacingParameterId)
        member_ids = list(dict.fromkeys(pattern.memberIds))
        member_id_set = {member.id for member in document.assembly.members}
        used_member_ids = {identifier for item in document.patterns for identifier in item.memberIds}
        if (not pattern.id.strip() or not pattern.label.strip() or any(item.id == pattern.id for item in document.patterns)
                or not member_ids or any(identifier not in member_id_set or identifier in used_member_ids for identifier in member_ids)
                or count is None or count.unit not in ("个", "件") or count.value is None or not count.value.is_integer() or count.min < 1 or count.value < count.min or count.value > count.max
                or spacing is None or spacing.unit != "mm" or spacing.value is None or spacing.value < 0 or spacing.min < 0 or spacing.value < spacing.min or spacing.value > spacing.max):
            raise ComponentError(422, "INVALID_PATTERN")
        data["patterns"].append({**pattern.model_dump(), "memberIds": member_ids})
    elif action.type == "pattern.remove":
        if not any(item["id"] == action.id for item in data["patterns"]):
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        data["patterns"] = [item for item in data["patterns"] if item["id"] != action.id]
    elif action.type == "parameter.value":
        item = next((item for item in data["parameters"] if item["id"] == action.id), None)
        if item is None:
            raise ComponentError(404, "COMPONENT_ITEM_NOT_FOUND")
        if action.value is not None:
            definitions = []
            for binding in data["bindings"]:
                if binding["parameterId"] != action.id:
                    continue
                member = next((entry for entry in data["assembly"]["members"] if entry["id"] == binding["memberId"]), None)
                definition = next((entry for entry in (member or {}).get("parameterDefinitions", []) if entry["id"] == binding["memberParameterId"] and entry.get("unit") == item["unit"] and entry.get("valueType") in ("number", "integer")), None)
                if definition is not None:
                    definitions.append(definition)
            lower = max([item["min"], *(definition["minimum"] for definition in definitions if definition.get("minimum") is not None)])
            upper = min([item["max"], *(definition["maximum"] for definition in definitions if definition.get("maximum") is not None)])
            integer_bound = any(definition["valueType"] == "integer" for definition in definitions)
            if integer_bound:
                lower, upper = math.ceil(lower), math.floor(upper)
            if lower > upper:
                raise ComponentError(422, "INVALID_BINDING_RANGE")
            candidate = _round_component_integer(action.value) if integer_bound else action.value
            item["value"] = min(upper, max(lower, candidate))
        else:
            item["value"] = None
        for binding in data["bindings"]:
            if binding["parameterId"] != action.id:
                continue
            member = next((entry for entry in data["assembly"]["members"] if entry["id"] == binding["memberId"]), None)
            definition = next((entry for entry in (member or {}).get("parameterDefinitions", []) if entry["id"] == binding["memberParameterId"] and entry.get("unit") == item["unit"] and entry.get("valueType") in ("number", "integer")), None)
            if member is not None:
                if action.value is None:
                    member["parameterValues"].pop(binding["memberParameterId"], None)
                elif definition is not None:
                    minimum = max(item["min"], definition["minimum"]) if definition.get("minimum") is not None else item["min"]
                    maximum = min(item["max"], definition["maximum"]) if definition.get("maximum") is not None else item["max"]
                    member["parameterValues"][binding["memberParameterId"]] = min(maximum, max(minimum, item["value"]))


def validate_component(document: ComponentDocument, *, code_unique: bool = True) -> list[dict]:
    hardware = audit_hardware_selection(document.model_dump(by_alias=True))
    members, mates = document.assembly.members, document.assembly.mates
    member_ids = {member.id for member in members}
    parameter_ids = {parameter.id for parameter in document.parameters}

    def check(identifier, label, passed, failure):
        return {"id": identifier, "label": label, "status": "pass" if passed else "fail", "message": "基础数据检查通过" if passed else failure}

    def binding_valid(binding):
        parameter = next((item for item in document.parameters if item.id == binding.parameterId), None)
        member = next((item for item in members if item.id == binding.memberId), None)
        definition = next((item for item in (member.parameterDefinitions if member else []) if item.id == binding.memberParameterId), None)
        if parameter is None or member is None or definition is None or binding.memberParameterId not in member.parameterValues:
            return False
        if definition.valueType not in ("number", "integer") or definition.unit != parameter.unit:
            return False
        minimum = max(parameter.min, definition.minimum) if definition.minimum is not None else parameter.min
        maximum = min(parameter.max, definition.maximum) if definition.maximum is not None else parameter.max
        if definition.valueType == "integer":
            minimum, maximum = math.ceil(minimum), math.floor(maximum)
        return minimum <= maximum

    def pattern_valid(pattern):
        count = next((item for item in document.parameters if item.id == pattern.countParameterId), None)
        spacing = next((item for item in document.parameters if item.id == pattern.spacingParameterId), None)
        return bool(pattern.memberIds and len(set(pattern.memberIds)) == len(pattern.memberIds)
                    and all(identifier in member_ids for identifier in pattern.memberIds)
                    and count is not None and count.unit in ("件", "个") and count.value is not None and count.value.is_integer()
                    and count.min >= 1 and count.min <= count.value <= count.max
                    and spacing is not None and spacing.unit == "mm" and spacing.value is not None
                    and spacing.min >= 0 and spacing.min <= spacing.value <= spacing.max and spacing.value >= 0)

    occupied_slot_interfaces = set()
    def slot_valid(slot):
        if not slot.id.strip() or not slot.name.strip() or slot.baseInterface is None or not has_interface(document, slot.baseInterface):
            return False
        if slot.memberId is None and slot.interfaceId is None:
            return not slot.required
        if not slot.memberId or not slot.interfaceId:
            return False
        target = InterfaceSource(memberId=slot.memberId, interfaceId=slot.interfaceId)
        if slot.memberId == slot.baseInterface.memberId or not has_interface(document, target):
            return False
        key = (slot.memberId, slot.interfaceId)
        if key in occupied_slot_interfaces:
            return False
        occupied_slot_interfaces.add(key)
        return assess_interface_compatibility(get_interface(document, slot.baseInterface), get_interface(document, target), context_a=next((member for member in members if member.id == slot.baseInterface.memberId), None), context_b=next((member for member in members if member.id == target.memberId), None)).compatible

    def mate_valid(mate):
        if not has_interface(document, mate.from_) or not has_interface(document, mate.to) or mate.from_.memberId == mate.to.memberId or not math.isfinite(mate.offset):
            return False
        source, target = get_interface(document, mate.from_), get_interface(document, mate.to)
        if not assess_interface_compatibility(source, target, mate.relation,
                next((member for member in members if member.id == mate.from_.memberId), None),
                next((member for member in members if member.id == mate.to.memberId), None)).compatible:
            return False
        for endpoint, interface in ((mate.from_, source), (mate.to, target)):
            usage = sum(1 for item in mates if item.from_ == endpoint or item.to == endpoint)
            if usage > interface.mating.capacity:
                return False
        return True

    return [
        check("definition", "组件名称", bool(document.definition.name.strip()), "请填写组件名称"),
        *([check('selection', '组件选型确认', selection_confirmed(document.model_dump(by_alias=True)),
                 '请按预设位置选齐零件并确认选型')] if document.assemblyPlan is not None or document.uprightFrame is not None else []),
        check("code.format", "组件编码格式", bool(COMPONENT_CODE_PATTERN.fullmatch(document.definition.code)), "编码须以大写字母开头，仅包含大写字母、数字、下划线或短横线，长度 3–40 位"),
        check("code.unique", "组件编码唯一", code_unique, "该编码已被其他组件草稿使用"),
        check("members", "装配成员", bool(members) and all(member.id.strip() for member in members) and len(member_ids) == len(members), "请加入零部件，成员标识需唯一"),
        check("references", "固定版本引用", bool(members) and all(member.template.publicationId.strip() and member.template.templateId.strip() and 0 < member.template.version <= 9007199254740991 and re.fullmatch(r"[a-fA-F0-9]{64}", member.template.sha256) for member in members), "成员需引用有效发布版本及模板包校验值"),
        check("mates", "内部连接数据", len({mate.id for mate in mates}) == len(mates) and all(mate_valid(mate) for mate in mates), "连接两端必须有明确兼容契约、允许所选关系并遵守接口容量；历史未评估连接需复核"),
        check("ports", "对外接口", bool(document.ports) and all(
            bool(port.name.strip()) and has_interface(document, port.source) and (port.interface is None or port.interface == next(
                item for member in members if member.id == port.source.memberId for item in member.interfaces if item.id == port.source.interfaceId
            )) for port in document.ports), "请继承有效的零部件接口，并检查接口信息是否仍与来源一致"),
        check("parameters", "参数范围", bool(document.parameters) and len(parameter_ids) == len(document.parameters) and all(parameter.value is not None and parameter.min <= parameter.max and parameter.min <= parameter.value <= parameter.max for parameter in document.parameters), "参数需为范围内的有效数值"),
        check("bindings", "参数绑定来源", all(binding_valid(binding) for binding in document.bindings) and all(
            max([parameter.min, *(definition.minimum for binding in document.bindings if binding.parameterId == parameter.id
                for member in members if member.id == binding.memberId
                for definition in member.parameterDefinitions if definition.id == binding.memberParameterId
                and definition.minimum is not None)])
            <= min([parameter.max, *(definition.maximum for binding in document.bindings if binding.parameterId == parameter.id
                for member in members if member.id == binding.memberId
                for definition in member.parameterDefinitions if definition.id == binding.memberParameterId
                and definition.maximum is not None)])
            for parameter in document.parameters), "参数绑定引用无效，或与成员参数范围没有交集"),
        check("patterns", "组件构成规则", all(pattern_valid(pattern) for pattern in document.patterns)
              and len({identifier for pattern in document.patterns for identifier in pattern.memberIds}) == sum(len(pattern.memberIds) for pattern in document.patterns), "重复构成规则引用无效成员、参数或重叠成员"),
        *([check("brace.builtin", "柱片内置补齐", not built_in_brace_issues(document.model_dump(by_alias=True)),
                 "柱片模板须在制作时内置完整补齐规则、覆盖立柱和撑杆并绑定高度；完成增高、缩短验收后交付")]
          if column_frame_members(document.model_dump(by_alias=True)) is not None else []),
        *([check("brace.rules", "撑杆生成规则", all(_brace_rule_error(document, rule) is None for rule in document.braceGenerationRules)
                 and not brace_rule_conflicts(document.model_dump(by_alias=True)), "撑杆规则引用无效成员、参数、单位或撑杆接口，或多条规则重复使用同一撑杆原型")] if document.braceGenerationRules else []),
        check("slots", "槽位引用", len({slot.id for slot in document.slots}) == len(document.slots) and all(slot_valid(slot) for slot in document.slots), "槽位缺少有效基准接口、占用接口不兼容，或必填槽位尚未分配"),
        {"id": "hardware.selection", "label": "连接五金选型", "status": "pass" if hardware["complete"] else "pending",
         "message": f"已检查 {hardware['total']} 个已连接节点，五金配置已明确" if hardware["complete"] else f"{hardware['pending']} 个已连接节点五金待确认；请在接口阶段查看选型清单"},
        {"id": "assembly.solve", "label": "几何联动检查", "status": "pass" if document.geometryDesign and document.geometryDesign.verified else "pending", "message": "实际外形及已配置几何约束通过" if document.geometryDesign and document.geometryDesign.verified else "请在参数阶段试算并应用几何联动；当前未验证"},
        {"id": "rules.execution", "label": "工程规则执行", "status": "pending", "message": "当前仅保存规则说明，尚未接入规则执行"},
    ]


def serialize_component(document: ComponentDocument) -> dict:
    data = document.model_dump(by_alias=True)
    members = []
    for member in data["assembly"]["members"]:
        template = member["template"]
        bindings = {**member["parameterValues"], **({} if document.geometryDesign else {binding.memberParameterId: binding.parameterId for binding in document.bindings if binding.memberId == member["id"]})}
        members.append({
            "memberId": member["id"], "partTemplateVersion": template["publicationId"], "partTemplateRef": template,
            **{key: member.get(key, []) if key in ("parameterDefinitions", "resolvedInterfaces") else member[key] for key in ("name", "code", "role", "position", "rotation", "parameterValues", "parameterDefinitions", "resolvedInterfaces", "interfaces")}, "bindings": bindings,
            **({"planarMovement": True} if member.get("planarMovement") else {}),
            **({"instanceDocument": member["instanceDocument"]} if member.get("instanceDocument") else {}),
            **{key: member[key] for key in ('generatedBy', 'generatedIndex') if key in member},
        })
    mates = [{
        "id": mate.id, "from": f"{mate.from_.memberId}.{mate.from_.interfaceId}", "to": f"{mate.to.memberId}.{mate.to.interfaceId}",
        "fromRef": mate.from_.model_dump(), "toRef": mate.to.model_dump(), "relation": mate.relation, "offset": mate.offset,
    } for mate in document.assembly.mates]
    ports = []
    for port in document.ports:
        source_member = next((member for member in document.assembly.members if member.id == port.source.memberId), None)
        source_interface = next((item for item in (source_member.interfaces if source_member else []) if item.id == port.source.interfaceId), None)
        ports.append({
            "id": port.id, "name": port.name, "sourceMemberId": port.source.memberId,
            "sourceInterfaceId": port.source.interfaceId, "source": port.source.model_dump(), "tags": port.tags,
            "interface": (port.interface or source_interface).model_dump(by_alias=True) if port.interface or source_interface else None,
        })
    return {
        **{key: data[key] for key in ("schemaVersion", "templateKind", "revision", "unitSystem", "coordinateSystem")},
        "name": document.definition.name,
        **({"geometryDesign": data["geometryDesign"]} if data.get("geometryDesign") else {}),
        **({'assemblyPlan': data['assemblyPlan']} if data.get('assemblyPlan') is not None else {}),
        **({'uprightFrame': data['uprightFrame']} if data.get('uprightFrame') is not None else {}),
        "stages": {
            "definition": data["definition"], "assembly": {"members": members, "mates": mates, **({"groups": data["assembly"]["groups"]} if data["assembly"].get("groups") else {})}, "ports": ports,
            "interfaceTypes": data.get("interfaceTypes", []),
            "slots": data["slots"], "parameters": {parameter.id: parameter.value for parameter in document.parameters},
            "parameterDefinitions": data["parameters"], "bindings": data["bindings"], "patterns": data["patterns"], "braceGenerationRules": data.get("braceGenerationRules", []), "rules": data["rules"],
            "validation": [{"name": check["label"], "passed": check["status"] == "pass", **check} for check in validate_component(document)],
        },
    }
