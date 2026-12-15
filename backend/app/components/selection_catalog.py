"""Typed selection catalog; historical product classifications use explicit template IDs."""
import json
from pathlib import Path

from ..library import latest_catalog_items
from ..reconstruction import _read_template, editable_parameters, template_info
from .component_recipes import FAMILIES
from .service import ComponentError


PART_FAMILIES = json.loads(Path(__file__).with_name('part_families.json').read_text(encoding='utf-8'))


def list_selection_parts(state, family):
    if family not in FAMILIES:
        raise ComponentError(422, 'SELECTION_FAMILY_INVALID')
    catalog = state.library_cache.catalog('part')
    if catalog['initialized']:
        items = catalog['active']
    else:
        items = [r.publication.model_dump(exclude_unset=True) for r in state.published_storage.records('part')]
    items = latest_catalog_items(items)
    selected = [{**item, 'family': family} for item in items if PART_FAMILIES.get(item['templateId']) == family]
    return {'items': selected, 'count': len(selected), 'family': family,
            'unclassifiedCount': sum(item['templateId'] not in PART_FAMILIES for item in items)}


async def selection_options(state, publication_id, sha256):
    publication, draft, _material = await _read_template(state, publication_id, sha256)
    family = PART_FAMILIES.get(publication.templateId)
    if family is None:
        raise ComponentError(422, 'SELECTION_PART_UNCLASSIFIED', message='该零件尚未明确产品种类。')
    parameters = editable_parameters(draft)
    public_ids = {p['id'] for p in parameters}
    variants = []
    for variant in draft.get('variants', []):
        if variant.get('expected', 'valid') != 'valid':
            continue
        overrides = variant.get('overrides') or {}
        variants.append({**variant, 'selectable': set(overrides).issubset(public_ids),
                         'reason': '' if set(overrides).issubset(public_ids) else '该规格包含非公开参数，暂不可选。'})
    return {'publication': publication.model_dump(exclude_unset=True), 'family': family,
            'parameters': parameters, 'variants': variants}


async def validate_selection(state, selection, family):
    reference = selection.template
    options = await selection_options(state, reference.publicationId, reference.sha256)
    publication = options['publication']
    if (reference.templateKind != 'part' or reference.templateId != publication['templateId']
            or reference.version != publication['version']):
        raise ComponentError(422, 'SELECTION_REFERENCE_INVALID')
    if options['family'] != family:
        raise ComponentError(422, 'SELECTION_FAMILY_MISMATCH', message='所选零件类型与位置不符。')
    values = {}
    if selection.variantId:
        variant = next((v for v in options['variants'] if v['id'] == selection.variantId), None)
        if not variant or not variant['selectable']:
            raise ComponentError(422, 'SELECTION_VARIANT_INVALID', message='该规格不存在或不支持选用。')
        values.update(variant.get('overrides') or {})
    values.update(selection.parameterValues)
    # Reuse public/protected parameter checks, including finite values and discrete limits.
    await template_info(state, reference.publicationId, reference.sha256, values)
    return {p['id']: values.get(p['id'], p['default']) for p in options['parameters']}
