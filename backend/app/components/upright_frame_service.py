"""Preview and atomic authoring/instance updates for the column-frame workflow."""
import asyncio
from copy import deepcopy

from fastapi import APIRouter, Request
from pydantic import Field

from .assembly import read_document
from .geometry_sources import load_sources
from .models import ComponentModel, ComponentDocument, PositionSelection, Revision, UprightFrame
from .resize_geometry import CadProvider
from .selection_catalog import PART_FAMILIES
from .service import COMPONENT_CODE_PATTERN, ComponentError
from .upright_frame import build_frame


router = APIRouter(prefix='/api', tags=['柱片拼装'])


class FrameRequest(ComponentModel):
    expectedRevision: Revision
    plan: UprightFrame
    memberId: str | None = None
    releasePorts: list[str] = Field(default_factory=list, max_length=1000)


def frame_sources(plan):
    yield plan.column, 'upright'
    for section in (plan.bottom, plan.regular, plan.top):
        if section.horizontal:
            yield section.horizontal, 'horizontal-brace'
        if section.diagonal:
            yield section.diagonal, 'diagonal-brace'


async def provider_for(app, document, plan):
    source = deepcopy(document)
    source['assembly'] = {'members': [], 'mates': []}
    for i, (part, family) in enumerate(frame_sources(plan)):
        if PART_FAMILIES.get(part.selection.template.templateId) != family:
            raise ComponentError(422, 'SELECTION_FAMILY_MISMATCH', message='所选模板类型与该柱片位置不符。')
        source['assembly']['members'].append({'id': str(i), 'name': family, 'template': part.selection.template.model_dump(),
                                             'parameterValues': part.selection.parameterValues})
    templates, _ = await load_sources(app, source)
    provider = CadProvider(templates)
    provider.include_hull = False
    provider.cache = app.state.resize_jobs.geometry_cache
    return provider


@router.post('/component-selection/frame-part')
async def frame_part_options(request: Request, body: PositionSelection):
    from ..reconstruction import _read_template
    publication, draft, material = await _read_template(request.app.state, body.template.publicationId, body.template.sha256)
    provider = CadProvider({(publication.publicationId, publication.sha256.lower()): (draft, material)})
    provider.include_hull = False
    async with request.app.state.reconstruction_slots:
        shape = await asyncio.to_thread(provider.evaluate, body.template.model_dump(), body.parameterValues)
    return {'parameters': shape.definitions, 'bounds': shape.bounds.tolist(),
            'holes': [{'id': key, 'series': f['source'][0], 'center': f['center'].tolist(), 'normal': f['normal'].tolist()}
                      for key, f in shape.frames.items() if f.get('featureAxis')]}


async def generate(request, draft_id, body):
    root = read_document(request.app, draft_id, body.expectedRevision).model_dump(by_alias=True)
    if not root['definition']['name'].strip() or not COMPONENT_CODE_PATTERN.fullmatch(root['definition']['code']):
        raise ComponentError(422, 'SELECTION_DEFINITION_REQUIRED', message='请先填写组件名称和有效编码。')
    target = root
    if body.memberId:
        instance = next((m for m in root['assembly']['members'] if m['id'] == body.memberId), None)
        if not instance or not (instance.get('instanceDocument') or {}).get('uprightFrame'):
            raise ComponentError(422, 'FRAME_INSTANCE_REQUIRED')
        target = instance['instanceDocument']
        original = deepcopy(target['uprightFrame'])
        desired = body.plan.model_dump()
        # Instance consumers may change dimensions and explicitly released ports only.
        original.update(width=desired['width'], height=desired['height'])
        if original != desired:
            raise ComponentError(422, 'FRAME_INSTANCE_RULES_FIXED', message='实例只能调整宽高，拼装规则由发布模板定义。')
    elif (root.get('assemblyPlan') or {}).get('recipeId') != 'upright-frame' and not root.get('uprightFrame'):
        raise ComponentError(422, 'FRAME_RECIPE_REQUIRED')
    provider = await provider_for(request.app, target, body.plan)
    async with request.app.state.reconstruction_slots:
        candidate, summary = await asyncio.to_thread(build_frame, target, body.plan.model_dump(), provider, release_ports=body.releasePorts)
    if body.memberId:
        old_ports = {p['id'] for p in target['ports']}
        removed = old_ports - {p['id'] for p in candidate['ports']}
        connected = {end['interfaceId'] for mate in root['assembly']['mates'] for end in (mate['from'], mate['to']) if end['memberId'] == body.memberId}
        if removed & connected:
            raise ComponentError(422, 'FRAME_CONNECTED_PORT', message='该孔已与其他组件连接，请先解除连接后调整高度。')
        instance['instanceDocument'] = candidate
        instance['parameterValues'].update({p['id']: p['value'] for p in candidate['parameters']})
        by_id = {m['id']: m for m in candidate['assembly']['members']}
        instance['interfaces'] = [{**deepcopy(next(i for i in by_id[p['source']['memberId']]['interfaces'] if i['id'] == p['source']['interfaceId'])),
                                   'id': p['id'], 'name': p['name']} for p in candidate['ports']]
        root.pop('geometryDesign', None)
        candidate = root
    return ComponentDocument.model_validate(candidate).model_dump(by_alias=True), summary


@router.post('/component-drafts/{draft_id}/upright-frame/preview')
async def preview_frame(request: Request, draft_id: str, body: FrameRequest):
    candidate, summary = await generate(request, draft_id, body)
    return {'document': candidate, 'summary': summary}


@router.post('/component-drafts/{draft_id}/upright-frame/apply')
async def apply_frame(request: Request, draft_id: str, body: FrameRequest):
    candidate, summary = await generate(request, draft_id, body)
    saved = await asyncio.to_thread(request.app.state.drafts.replace_geometry, draft_id, body.expectedRevision, candidate)
    return {**saved, 'summary': summary}
