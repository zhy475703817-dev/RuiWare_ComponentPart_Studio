"""Materialize all selected positions together, without changing a draft on failure."""
import asyncio

from .assembly import build_part_member, geometry, read_document
from .component_recipes import recipe, selection_confirmed, selection_hash
from .models import ComponentAction, ComponentDocument
from .selection_catalog import validate_selection
from .service import COMPONENT_CODE_PATTERN, ComponentError, apply_action


async def confirm_selection(app, draft_id, expected_revision, *, actor='user'):
    document = read_document(app, draft_id, expected_revision)
    data = document.model_dump(by_alias=True)
    plan = document.assemblyPlan
    if plan is None or plan.recipeId is None:
        raise ComponentError(422, 'COMPONENT_RECIPE_REQUIRED')
    definition = recipe(plan.recipeId, plan.recipeVersion)
    if set(plan.selections) != {p['id'] for p in definition['positions']}:
        raise ComponentError(422, 'SELECTION_INCOMPLETE', message='请为每个必需位置选择零件。')
    checks = app.state.drafts.get(draft_id)['checks']
    if (not document.definition.name.strip() or not COMPONENT_CODE_PATTERN.fullmatch(document.definition.code)
            or any(c['id'] == 'code.unique' and c['status'] == 'fail' for c in checks)):
        raise ComponentError(422, 'SELECTION_DEFINITION_REQUIRED')
    if selection_confirmed(data):
        return app.state.drafts.get(draft_id)

    # Validate every selection before doing any CAD work or changing members.
    values = {}
    for position in definition['positions']:
        values[position['id']] = await validate_selection(app.state, plan.selections[position['id']], position['family'])
    old_members = {m.id: m.model_dump(by_alias=True) for m in document.assembly.members}
    selected_ids, built = {}, {}
    for position in definition['positions']:
        key = position['id']
        selection = plan.selections[key]
        old = old_members.get(plan.positionMemberIds.get(key))
        reference = selection.template.model_dump(by_alias=True)
        if (old and old['template'] == reference and all(old['parameterValues'].get(k) == v for k, v in values[key].items())):
            built[key] = old
        else:
            member = await build_part_member(app, selection.template.publicationId, selection.template.sha256, values[key])
            member['role'] = position['label']
            built[key] = member
        selected_ids[key] = built[key]['id']

    # Use existing deletion cleanup for affected ports, mates, bindings and slots.
    keep = set(selected_ids.values())
    changed_ids = set(old_members) - keep
    for member_id in changed_ids:
        document = apply_action(document, ComponentAction.validate_python({'type': 'member.remove', 'id': member_id}))
    candidate = document.model_dump(by_alias=True)
    existing = {m['id'] for m in candidate['assembly']['members']}
    added = [m for m in built.values() if m['id'] not in existing]
    candidate['assembly']['members'].extend(added)
    if added or changed_ids:
        candidate.pop('geometryDesign', None)
        candidate['braceGenerationRules'] = [r for r in candidate.get('braceGenerationRules', [])
            if not {r['leftColumnMemberId'], r['rightColumnMemberId'], r['horizontalMemberId'], r['diagonalMemberId']} & changed_ids]
        measured = ComponentDocument.model_validate(candidate)
        boxes, _ = await geometry(app, measured)
        cursor = max((boxes[m['id']][1, 0] for m in candidate['assembly']['members'] if m['id'] in existing), default=0)
        for member in added:
            box = boxes[member['id']]
            member['position'] = [float(cursor - box[0, 0]), -float((box[0, 1] + box[1, 1]) / 2), -float(box[0, 2])]
            cursor += float(box[1, 0] - box[0, 0]) + 40
    candidate['assemblyPlan']['positionMemberIds'] = selected_ids
    candidate['assemblyPlan']['confirmedSelectionHash'] = selection_hash(candidate['assemblyPlan'])
    # replace_geometry is the existing server-candidate transaction: strict CAS,
    # evidence preservation, one revision and one actor-attributed change record.
    return await asyncio.to_thread(app.state.drafts.replace_geometry, draft_id, expected_revision, candidate, actor=actor)
