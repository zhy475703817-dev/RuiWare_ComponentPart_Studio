"""Build column frames from pinned CAD hole locations and retained layout rules."""
from copy import deepcopy
from math import sqrt

import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation

from .models import UprightFrame
from .service import ComponentError
from .upright_frame_layout import available_heights, regular_layout


def fail(message, code='FRAME_INVALID', **details):
    raise ComponentError(422, code, message=message, details=[details] if details else [])


def unit(vector):
    length = np.linalg.norm(vector)
    if length < 1e-8:
        fail('选中的孔位无法确定零件方向。')
    return vector / length


def basis(axis, normal):
    z = unit(axis)
    x = unit(normal - z * np.dot(normal, z))
    return np.column_stack((x, np.cross(z, x), z))


def ref(part):
    return part['selection']['template']


def values(part):
    return dict(part['selection']['parameterValues'])


def parameter(shape, key):
    result = next((p for p in shape.definitions if p['id'] == key and p['valueType'] == 'number'), None)
    if result is None or result.get('allowedValues'):
        fail('请选择公开且可连续调整的数值驱动参数：' + key)
    return result


def member(part, shape, identifier, role, position, rotation, overrides=None):
    return {'id': identifier, 'name': role, 'code': ref(part)['templateId'], 'role': role,
            'template': deepcopy(ref(part)), 'position': [float(x) for x in position],
            'rotation': Rotation.from_matrix(rotation).as_euler('XYZ').tolist(),
            'parameterValues': {**{p['id']: p['default'] for p in shape.definitions}, **values(part), **(overrides or {})},
            'parameterDefinitions': shape.definitions, 'interfaces': shape.interfaces,
            'resolvedInterfaces': shape.resolved, 'generatedBy': 'upright-frame'}


def series(shape, identifier):
    result = [(key, frame) for key, frame in shape.frames.items()
              if frame.get('source', [None])[0] == identifier and frame.get('featureAxis')]
    if len(result) < 2:
        fail('所选立柱接口必须是包含至少两个真实孔的孔列。')
    points = np.array([f['center'] for _, f in result])
    axis = unit(points[np.argmax(np.linalg.norm(points - points[0], axis=1))] - points[0])
    # The extrusion length axis provides a stable bottom/top convention.
    major = int(np.argmax(shape.bounds[1] - shape.bounds[0]))
    if axis[major] < 0:
        axis = -axis
    result.sort(key=lambda x: np.dot(x[1]['center'], axis))
    return result, axis


def column_geometry(provider, plan):
    part = plan['column']
    original = provider.evaluate(ref(part), values(part))
    definition = parameter(original, part['lengthParameterId'])
    _, axis = series(original, plan['holeSeries'])
    facing = np.eye(3)['xyz'.index(plan['facingAxis'][-1])] * (-1 if plan['facingAxis'].startswith('-') else 1)
    rotation = basis(axis, facing).T
    corners = np.array(np.meshgrid(*zip(original.bounds[0], original.bounds[1]))).reshape(3, -1).T @ rotation.T
    old_height = np.ptp(corners[:, 2])
    old_value = values(part).get(definition['id'], definition['default'])
    target = old_value + plan['height'] - old_height
    low = max(plan['heightMin'], definition['minimum'] - old_value + old_height) if definition['minimum'] is not None else plan['heightMin']
    high = min(plan['heightMax'], definition['maximum'] - old_value + old_height) if definition['maximum'] is not None else plan['heightMax']
    if not low - 1e-6 <= plan['height'] <= high + 1e-6:
        fail('当前高度超出立柱和用户范围的交集。', 'FRAME_HEIGHT_RANGE', minimum=low, maximum=high)
    overrides = {definition['id']: target}
    shape = provider.evaluate(ref(part), {**values(part), **overrides})
    holes, axis = series(shape, plan['holeSeries'])
    rotation = basis(axis, facing).T
    corners = np.array(np.meshgrid(*zip(shape.bounds[0], shape.bounds[1]))).reshape(3, -1).T @ rotation.T
    box = np.array([corners.min(axis=0), corners.max(axis=0)])
    shift = -(box[0] + box[1]) / 2
    shift[2] = -box[0, 2]
    # Put the selected installation hole row on the same bracing plane on both columns.
    shift[1] = -float((rotation @ holes[0][1]['center'])[1])
    actual_height = box[1, 2] - box[0, 2]
    if abs(actual_height - plan['height']) > .05:
        fail('所选高度参数不能直接驱动立柱实际高度。')
    points = [rotation @ frame['center'] + shift for _, frame in holes]
    pitches = np.diff([p[2] for p in points])
    if np.any(np.abs(pitches - pitches[0]) > .05) or pitches[0] <= 0:
        fail('当前柱片排法要求等距且沿高度排列的安装孔列。')
    width = box[1, 0] - box[0, 0]
    basis_offset = {'outer': width, 'inner': -width, 'center': 0}[plan['widthBasis']]
    distance = plan['width'] - basis_offset
    if distance <= width:
        fail('两根立柱发生重叠，请增大宽度。')
    turn = np.diag([-1., -1., 1.])
    columns = [member(part, shape, 'frame-column-left', '立柱1', shift + [-distance / 2, 0, 0], rotation, overrides),
               member(part, shape, 'frame-column-right', '立柱2', turn @ shift + [distance / 2, 0, 0], turn @ rotation, overrides)]
    left = [p + [-distance / 2, 0, 0] for p in points]
    right = [turn @ p + [distance / 2, 0, 0] for p in points]
    return columns, holes, left, right, float(pitches[0]), float(actual_height - pitches[0] * (len(holes) - 1)), low, high, basis_offset


def end_frames(shape, part):
    start, end = shape.frames.get(part['startInterfaceId']), shape.frames.get(part['endInterfaceId'])
    if not start or not end or not start.get('featureAxis') or not end.get('featureAxis'):
        fail('撑杆必须选择两个真实连接孔，不能使用整面或示意点。')
    if np.linalg.norm(end['center'] - start['center']) < 1e-5:
        fail('撑杆两端不能选择同一个孔。')
    return start, end


def endpoint_distance(provider, part, drive):
    shape = provider.probe(ref(part), {**values(part), part['lengthParameterId']: drive})
    a, b = end_frames(shape, part)
    return float(np.linalg.norm(b['center'] - a['center']))


def fit_brace(provider, part, a, b, identifier, role, normal):
    seed = provider.evaluate(ref(part), values(part))
    definition = parameter(seed, part['lengthParameterId'])
    lo = definition['minimum'] if definition['minimum'] is not None else .001
    hi = definition['maximum'] if definition['maximum'] is not None else 1e7
    initial = values(part).get(definition['id'], definition['default'])
    target = float(np.linalg.norm(b - a))
    overrides = {}
    if part.get('riseParameterId'):
        rise = parameter(seed, part['riseParameterId'])
        horizontal, vertical = float(np.linalg.norm((b - a)[:2])), abs(float(b[2] - a[2]))
        if min(horizontal, vertical) < 1e-6:
            fail('跨度/高差驱动需要有实际高差的斜撑。')
        def scaled(scale):
            return {definition['id']: horizontal * scale, rise['id']: vertical * scale}
        scale_low = max(lo / horizontal, (rise['minimum'] or .001) / vertical)
        scale_high = min(hi / horizontal, (rise['maximum'] or 1e7) / vertical)
        if scale_low >= scale_high:
            fail('跨度和高差参数范围没有可行组合。')
        def residual_scale(x):
            trial = provider.probe(ref(part), {**values(part), **scaled(float(x[0]))})
            start, end = end_frames(trial, part)
            return [np.linalg.norm(end['center'] - start['center']) - target]
        solution = least_squares(residual_scale, [min(scale_high, max(scale_low, 1.))], bounds=([scale_low], [scale_high]))
        overrides = scaled(float(solution.x[0]))
    else:
        def residual(x):
            try:
                return [endpoint_distance(provider, part, float(x[0])) - target]
            except (ValueError, ComponentError):
                return [1e6]
        solution = least_squares(residual, [min(hi, max(lo, initial))], bounds=([lo], [hi]), xtol=1e-10, ftol=1e-10, gtol=1e-10)
        if abs(solution.fun[0]) > .05:
            fail('撑杆模板的长度范围无法连接当前两端孔位：' + role)
        overrides[definition['id']] = float(solution.x[0])
    shape = provider.evaluate(ref(part), {**values(part), **overrides})
    start, end = end_frames(shape, part)
    source = end['center'] - start['center']
    # Align both the axis and the bolt normal; preserve the selected end identity.
    rotation = basis(b - a, normal) @ basis(source, start['normal']).T
    position = a - rotation @ start['center']
    if np.linalg.norm(rotation @ end['center'] + position - b) > .05:
        fail('撑杆重建后两端孔位未对齐：' + role)
    if abs(np.dot(unit(rotation @ start['normal']), unit(normal))) < .999998:
        fail('撑杆孔轴与立柱孔轴不平行，请调整立柱相向面或安装孔列。')
    if abs(np.dot(unit(rotation @ end['normal']), unit(normal))) < .999998:
        fail('撑杆终点孔轴与立柱孔轴不平行，请更换端孔或模板。')
    return member(part, shape, identifier, role, position, rotation, overrides)


def build_frame(document, plan, provider, *, release_ports=()):
    """Return a new candidate plus constraints. Input documents are never mutated."""
    plan = UprightFrame.model_validate(plan).model_dump()
    columns, holes, left, right, pitch, margins, low, high, width_offset = column_geometry(provider, plan)
    count = len(holes)
    if plan['bottomHoles'] + plan['topHoles'] >= count - 1:
        fail('上下预留孔数没有给常规段留下完整分格。')
    first = plan['bottomHoles'] + plan['firstOffset']
    choices = available_heights(low, high, margins, pitch, first, plan['topHoles'], plan['span'])
    retained = [p['index'] for p in plan['ports'] if p['anchor'] == 'bottom'
                and f"frame-port-{p['side']}-{p['anchor']}-{p['index']}" not in release_ports]
    if retained:
        choices = [h for h in choices if round((h - margins) / pitch) >= max(retained)]
    summary = {'heightMinimum': low, 'heightMaximum': high, 'heights': choices,
               'holes': [{'index': i, 'id': key, 'height': float(left[i][2]), 'left': left[i].tolist(), 'right': right[i].tolist()} for i, (key, _) in enumerate(holes)],
               'widthMinimum': plan['widthMin'], 'widthMaximum': plan['widthMax'], 'removedPorts': []}
    if plan['regular']['diagonal']:
        diagonal = plan['regular']['diagonal']
        sample = provider.evaluate(ref(diagonal), values(diagonal))
        start, end = end_frames(sample, diagonal)
        distance = float(np.linalg.norm(end['center'] - start['center']))
        horizontal = float(np.linalg.norm((right[0] - left[0])[:2]))
        rise = sqrt(max(0., distance * distance - horizontal * horizontal))
        summary['suggestedSpan'] = max(1, round(rise / pitch))
    stage = ['columns', 'bottom', 'regular', 'top', 'ports', 'complete'].index(plan['step'])
    for p in plan['ports']:
        identifier = f"frame-port-{p['side']}-{p['anchor']}-{p['index']}"
        if p['index'] >= count and identifier not in release_ports:
            fail('此高度将移除已保留的对外接口，请明确允许移除或选择其他高度。', 'FRAME_PORT_REMOVAL', portId=identifier)
    if stage >= 2 and not choices:
        fail('当前范围内没有可用高度，请调整高度范围、预留孔数或常规段跨度。', 'FRAME_HEIGHT_GRID', **summary)
    if stage >= 2 and not any(abs(v - plan['height']) < .05 for v in choices):
        fail('当前高度不能排满完整常规格，请选择可用高度。', 'FRAME_HEIGHT_GRID', **summary)
    rows = []
    for section in ('bottom', 'regular', 'top'):
        spec = plan[section]
        if section == 'regular':
            placements = regular_layout(first, count - 1 - plan['topHoles'], plan['span'], plan['direction'], plan['horizontalEvery'], plan['firstSide']) if stage >= 2 else []
        else:
            placements = spec['braces'] if (section == 'bottom' and stage >= 1 or section == 'top' and stage >= 3) else []
        for i, placement in enumerate(placements):
            p, q = placement['left'], placement['right']
            limit = plan['bottomHoles'] if section == 'bottom' else plan['topHoles'] if section == 'top' else count
            if section != 'regular' and (p >= limit or q >= limit):
                fail('预留段撑杆选择了该段之外的孔位。')
            if section == 'top':
                p, q = count - 1 - p, count - 1 - q
            kind = placement['kind']
            if kind == 'horizontal' and p != q:
                fail('横撑两端必须选择同一高度的孔位。')
            if kind == 'diagonal' and p == q:
                fail('斜撑两端必须选择不同高度的孔位。')
            part = spec[kind]
            if part is None:
                fail(f'{section} 区段尚未选择{kind}型号。')
            rows.append((section, i, kind, part, p, q))
    # All physical horizontal braces contribute, including both reserved sections.
    for section, _, kind, part, p, q in rows:
        if kind != 'horizontal':
            continue
        shape = provider.evaluate(ref(part), values(part))
        definition = parameter(shape, part['lengthParameterId'])
        delta = right[q] - left[p]
        center_distance = plan['width'] - width_offset
        local_offset = delta[0] - center_distance
        for field, bound, mode in [('widthMinimum', definition['minimum'], max), ('widthMaximum', definition['maximum'], min)]:
            if bound is None:
                continue
            distance = endpoint_distance(provider, part, bound)
            transverse = float(delta[1] ** 2 + delta[2] ** 2)
            if distance * distance < transverse:
                if field == 'widthMaximum':
                    fail('横撑最大长度不足以连接所选孔位：' + section)
                width = 0
            else:
                width = sqrt(distance * distance - transverse) - local_offset + width_offset
            summary[field] = mode(summary[field], width)
    if summary['widthMinimum'] > summary['widthMaximum']:
        fail('用户宽度范围与各段横撑长度范围没有交集。', 'FRAME_WIDTH_RANGE', **summary)
    if not summary['widthMinimum'] - 1e-6 <= plan['width'] <= summary['widthMaximum'] + 1e-6:
        fail('当前宽度超出有效范围，请修改宽度后再应用。', 'FRAME_WIDTH_RANGE', **summary)
    members = columns[:]
    if len(rows) + 2 > 150:
        fail('柱片超过当前平台的 150 个零件上限，请增加常规分格跨度或缩小高度范围。', 'RESIZE_RESOURCE_LIMIT')
    for section, i, kind, part, p, q in rows:
        identifier = f'frame-{section}-{kind}-{i}'
        normal = Rotation.from_euler('XYZ', columns[0]['rotation']).apply(holes[p][1]['normal'])
        label = {'bottom': '底部', 'regular': '常规段', 'top': '顶部'}[section] + {'horizontal': '横撑', 'diagonal': '斜撑'}[kind]
        members.append(fit_brace(provider, part, left[p], right[q], identifier, f'{label}{i + 1}', normal))
    ports = []
    for port in plan['ports']:
        identifier = f"frame-port-{port['side']}-{port['anchor']}-{port['index']}"
        index = port['index'] if port['anchor'] == 'bottom' else count - 1 - port['index']
        if not 0 <= index < count:
            if identifier not in release_ports:
                fail('此高度将移除已保留的对外接口，请明确允许移除或选择其他高度。', 'FRAME_PORT_REMOVAL', portId=identifier)
            summary['removedPorts'].append(identifier)
            continue
        ports.append({'id': identifier, 'name': ('左柱' if port['side'] == 'left' else '右柱') + f'孔{index + 1}',
                      'source': {'memberId': 'frame-column-' + port['side'], 'interfaceId': holes[index][0]}, 'tags': []})
    plan['ports'] = [p for p in plan['ports'] if f"frame-port-{p['side']}-{p['anchor']}-{p['index']}" not in summary['removedPorts']]
    candidate = deepcopy(document)
    # Hole placement is a geometric rule. It does not invent a mating contract
    # for historical templates which have no engineering connection declaration.
    candidate.update(uprightFrame=plan, assembly={'members': members, 'mates': []}, ports=ports, bindings=[], patterns=[], braceGenerationRules=[], slots=[])
    candidate['parameters'] = [
        {'id': 'frameWidth', 'label': '柱片宽度', 'value': plan['width'], 'unit': 'mm', 'min': summary['widthMinimum'], 'max': summary['widthMaximum']},
        {'id': 'frameHeight', 'label': '柱片高度', 'value': plan['height'], 'unit': 'mm', 'min': low, 'max': high}]
    candidate.pop('geometryDesign', None)
    return candidate, summary
