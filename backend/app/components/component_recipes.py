"""The two supported component recipes and selection identity checks."""
from copy import deepcopy
import hashlib
import json


RECIPES = {
    'upright-frame': {'id': 'upright-frame', 'version': 1, 'label': '立柱组件', 'positions': [
        {'id': 'column-1', 'label': '立柱1', 'family': 'upright', 'required': True},
        {'id': 'column-2', 'label': '立柱2', 'family': 'upright', 'required': True},
        {'id': 'horizontal-prototype', 'label': '横撑', 'family': 'horizontal-brace', 'required': True},
        {'id': 'diagonal-prototype', 'label': '斜撑', 'family': 'diagonal-brace', 'required': True},
    ]},
    'beam': {'id': 'beam', 'version': 1, 'label': '横梁组件', 'positions': [
        {'id': 'beam-1', 'label': '梁体1', 'family': 'beam-body', 'required': True},
        {'id': 'claw-1', 'label': '柱爪1（左端）', 'family': 'column-claw', 'required': True},
        {'id': 'claw-2', 'label': '柱爪2（右端）', 'family': 'column-claw', 'required': True},
    ]},
}
FAMILIES = {'upright': '立柱', 'horizontal-brace': '横撑', 'diagonal-brace': '斜撑',
            'beam-body': '梁体', 'column-claw': '柱爪'}


def recipe(recipe_id, version=1):
    from .service import ComponentError
    if recipe_id not in RECIPES or version != RECIPES[recipe_id]['version']:
        raise ComponentError(422, 'UNKNOWN_COMPONENT_RECIPE', message='请选择受支持的组件模板。')
    return deepcopy(RECIPES[recipe_id])


def selection_hash(plan):
    payload = {key: plan[key] for key in ('recipeId', 'recipeVersion', 'selections', 'positionMemberIds')}
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def selection_confirmed(document):
    if document.get('uprightFrame'):
        ids = {m['id'] for m in document['assembly']['members']}
        return document['uprightFrame']['step'] == 'complete' and {'frame-column-left', 'frame-column-right'} <= ids
    plan = document.get('assemblyPlan')
    if plan is None:
        return True
    if not plan.get('recipeId') or not plan.get('confirmedSelectionHash'):
        return False
    definition = RECIPES.get(plan['recipeId'])
    if not definition or plan['recipeVersion'] != definition['version']:
        return False
    positions = {p['id'] for p in definition['positions']}
    if set(plan['selections']) != positions or set(plan['positionMemberIds']) != positions:
        return False
    ids = list(plan['positionMemberIds'].values())
    members = {m['id']: m for m in document['assembly']['members']}
    if len(set(ids)) != len(ids) or not set(ids).issubset(members):
        return False
    # Rule-generated braces are allowed; extra freely-added members are not recipe positions.
    if any(m['id'] not in ids and not m.get('generatedBy') for m in members.values()):
        return False
    for position, member_id in plan['positionMemberIds'].items():
        expected, actual = plan['selections'][position]['template'], members[member_id]['template']
        if any((str(expected.get(k)).lower() != str(actual.get(k)).lower()) if k == 'sha256'
               else expected.get(k, 'part') != actual.get(k, 'part')
               for k in ('publicationId', 'templateId', 'version', 'sha256', 'templateKind')):
            return False
    return plan['confirmedSelectionHash'] == selection_hash(plan)


def apply_plan_action(data, action):
    from .service import ComponentError
    if action.type == 'assemblyPlan.recipe.set':
        definition = recipe(action.recipeId, action.recipeVersion)
        old = data.get('assemblyPlan')
        if old and old['recipeId'] == action.recipeId and old['recipeVersion'] == action.recipeVersion:
            return
        if data['assembly']['members']:
            raise ComponentError(422, 'RECIPE_CHANGE_REQUIRES_NEW_DRAFT', message='已有装配成员，请新建对应类型的组件。')
        data['assemblyPlan'] = {'recipeId': action.recipeId, 'recipeVersion': action.recipeVersion,
                                'selections': {}, 'positionMemberIds': {}, 'confirmedSelectionHash': None}
        data['definition']['category'] = definition['label']
        if data['definition']['name'] in ('横梁组件', '立柱组件'):
            data['definition']['name'] = definition['label']
    else:
        plan = data.get('assemblyPlan')
        if not plan or not plan['recipeId']:
            raise ComponentError(422, 'COMPONENT_RECIPE_REQUIRED', message='请先选择组件模板。')
        positions = recipe(plan['recipeId'], plan['recipeVersion'])['positions']
        if action.positionId not in {p['id'] for p in positions}:
            raise ComponentError(422, 'SELECTION_POSITION_INVALID', message='该位置不属于当前组件模板。')
        value = action.selection.model_dump(by_alias=True, exclude_none=True) if action.selection else None
        if value == plan['selections'].get(action.positionId):
            return
        if value is None:
            plan['selections'].pop(action.positionId, None)
        else:
            plan['selections'][action.positionId] = value
        plan['confirmedSelectionHash'] = None
