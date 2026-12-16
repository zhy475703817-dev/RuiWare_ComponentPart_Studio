"""Use the frame generator for qualification and dimension changes."""
from copy import deepcopy

import numpy as np

from .geometry_common import ResizeFailure, fingerprint
from .resize_geometry import exact_bounds, matrix
from .service import ComponentError
from .upright_frame import build_frame


def measure(document, provider):
    boxes, members = [], []
    for member in document['assembly']['members']:
        shape = provider.evaluate(member['template'], member['parameterValues'])
        boxes.append(exact_bounds(shape.shape, matrix(member['position'], member['rotation'])))
        members.append({'path': [member['id']], 'name': member['name'], 'parameters': shape.definitions})
    dimensions = (np.max([b[1] for b in boxes], axis=0) - np.min([b[0] for b in boxes], axis=0)).tolist()
    return dimensions, members


def solve_frame(document, provider, request):
    original = deepcopy(document)
    old_size, member_info = measure(original, provider)
    if request.get('inspectOnly'):
        return {'dimensions': old_size, 'members': member_info, 'interfaces': [], 'parameterDifferences': [], 'diagnostics': []}
    plan = deepcopy(original['uprightFrame'])
    if request.get('dimensions'):
        raise ResizeFailure('柱片宽度有专门的测量基准，请通过柱片面板或柱片接口调整宽高。', 'FRAME_WORKFLOW_REQUIRED')
    if target := request.get('frameDimensions'):
        plan.update(width=target['width'], height=target['height'])
    try:
        result, summary = build_frame(original, plan, provider)
    except ComponentError as error:
        raise ResizeFailure(error.message or error.code, error.code, error.details) from error
    size, member_info = measure(result, provider)
    result['schemaVersion'] = 'component-1.1'
    result['geometryDesign'] = {'version': 1, 'axes': 'xyz', 'anchor': 'bottom-center', 'locks': [], 'relations': [],
        'dimensions': size, 'solverVersion': 'upright-frame-1', 'inputHash': fingerprint(plan), 'verified': True,
        'verification': {'cadValid': True, 'leafCount': len(result['assembly']['members']), 'frameSummary': summary}}
    before = {m['id']: m for m in original['assembly']['members']}
    changes = [{'path': [m['id']], 'name': m['name'],
                'before': {k: before[m['id']][k] for k in ('position', 'rotation', 'parameterValues')},
                'after': {k: m[k] for k in ('position', 'rotation', 'parameterValues')}}
               for m in result['assembly']['members'] if m['id'] in before and m != before[m['id']]]
    return {'document': result, 'dimensions': size, 'originalDimensions': old_size, 'changes': changes,
            'influences': [], 'diagnostics': [], 'checksum': fingerprint(result)}
