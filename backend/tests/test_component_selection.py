"""Guided selection uses real package parsing and CAD; only object storage is replaced."""
import hashlib
from io import BytesIO
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZIP_DEFLATED

from backend.tests import test_mcp_authoring_workflow as workflow


class ComponentSelectionTests(unittest.TestCase):
    setUp = workflow.MCPAuthoringWorkflowTests.setUp
    rpc = workflow.MCPAuthoringWorkflowTests.rpc
    call = workflow.MCPAuthoringWorkflowTests.call

    def seed(self, identifier):
        original = self.storage.objects[self.settings.minio.bucket, self.part['objectKey']]
        with ZipFile(BytesIO(original)) as archive:
            docs = {name: json.loads(archive.read(name)) for name in archive.namelist()}
        docs['manifest.json']['id'] = identifier
        output = BytesIO()
        with ZipFile(output, 'w', ZIP_DEFLATED) as archive:
            for name, value in docs.items():
                archive.writestr(name, json.dumps(value))
        payload = output.getvalue()
        item = {**self.part, 'publicationId': identifier, 'templateId': identifier,
                'sha256': hashlib.sha256(payload).hexdigest(), 'size': len(payload),
                'objectKey': f'publishers/test/{identifier}/template.rwpart'}
        self.storage.objects[self.settings.minio.bucket, item['objectKey']] = payload
        self.storage.objects[self.settings.minio.bucket, f'publishers/test/{identifier}/metadata.json'] = json.dumps(item).encode()
        return {'template': {key: item[key] for key in ('publicationId', 'templateId', 'version', 'sha256')},
                'variantId': 'nominal', 'parameterValues': {'length': 600}}

    def create(self):
        return self.client.post('/api/component-drafts', json={}).json()

    def edit(self, draft, action):
        response = self.client.post(f"/api/component-drafts/{draft['draftId']}/actions", json={
            'expectedRevision': draft['document']['revision'], 'action': action})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def prepared(self):
        self.enterContext(patch.dict('backend.app.components.selection_catalog.PART_FAMILIES', {
            'test-beam': 'beam-body', 'test-claw': 'column-claw'}))
        beam, claw = self.seed('test-beam'), self.seed('test-claw')
        draft = self.edit(self.create(), {'type': 'assemblyPlan.recipe.set', 'recipeId': 'beam', 'recipeVersion': 1})
        for position, value in [('beam-1', beam), ('claw-1', claw), ('claw-2', claw)]:
            draft = self.edit(draft, {'type': 'assemblyPlan.selection.set', 'positionId': position, 'selection': value})
        return draft

    def confirm(self, draft):
        return self.client.post(f"/api/component-drafts/{draft['draftId']}/selection/confirm", json={
            'expectedRevision': draft['document']['revision']})

    def test_existing_component_templates_are_classified_for_multiple_choices(self):
        from backend.app.components.selection_catalog import PART_FAMILIES, list_selection_parts

        expected = {
            'upright': {'draft-193ec9148ce0', 'draft-14e6ec99b74d', 'draft-5d3744fa9977', 'draft-01c038da9214', 'draft-d12966334a15', 'draft-07d4618a45d6', 'draft-312688df0344'},
            'beam-body': {'draft-1b2b435aa42e', 'draft-6db780ddaf7f', 'draft-82dc0a4c8381', 'draft-20d3b426df97', 'draft-c5ff4af54a57', 'draft-e1a35690d215', 'draft-030a0cf593b6', 'draft-94df42ba6c59', 'draft-5252e56d68a9'},
            'horizontal-brace': {'draft-200aadc87b10', 'draft-2c85f0256a4d', 'draft-52e8050df648', 'draft-930b96404a42', 'draft-f13cb7d6fa8a', 'draft-356e7f3edabe', 'draft-6aacedce4515', 'draft-a6bb46b89851', 'draft-1c7aeec21b69'},
            'diagonal-brace': {'draft-7b38cb01e046', 'draft-eda0bb65234a'},
            'column-claw': {'draft-5cfd600aa1e6'},
        }
        for family, template_ids in expected.items():
            with self.subTest(family=family):
                self.assertTrue(template_ids.issubset({key for key, value in PART_FAMILIES.items() if value == family}))
        self.assertGreaterEqual(sum(family == 'upright' for family in PART_FAMILIES.values()), 2)
        self.assertGreaterEqual(sum(family == 'beam-body' for family in PART_FAMILIES.values()), 2)

        catalog = [{'templateId': template_id, 'publicationId': template_id, 'version': 1,
                    'createdAt': '2026-01-01T00:00:00Z'} for template_id in PART_FAMILIES]
        state = SimpleNamespace(library_cache=SimpleNamespace(catalog=lambda _kind: {
            'initialized': True, 'active': catalog}), published_storage=None)
        for family, template_ids in expected.items():
            items = list_selection_parts(state, family)['items']
            self.assertTrue(template_ids.issubset({item['templateId'] for item in items}), family)

    def test_recipes_and_old_documents_remain_separate(self):
        response = self.client.get('/api/component-recipes')
        self.assertEqual(response.status_code, 200)
        recipes = {r['id']: r for r in response.json()['items']}
        self.assertEqual([p['id'] for p in recipes['beam']['positions']], ['beam-1', 'claw-1', 'claw-2'])
        self.assertEqual(len(recipes['upright-frame']['positions']), 4)
        self.assertNotIn('assemblyPlan', self.create()['document'])

    def test_missing_position_cannot_confirm_or_start_geometry(self):
        draft = self.edit(self.create(), {'type': 'assemblyPlan.recipe.set', 'recipeId': 'beam', 'recipeVersion': 1})
        response = self.confirm(draft)
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(response.json()['error']['code'], 'SELECTION_INCOMPLETE')
        status = self.client.get(f"/api/component-drafts/{draft['draftId']}/qualification").json()
        self.assertEqual(status['status'], 'needs_input')
        self.assertFalse(status['deliveryReady'])

    def test_confirm_is_atomic_idempotent_and_preserves_independent_claws(self):
        draft = self.prepared()
        response = self.confirm(draft)
        self.assertEqual(response.status_code, 200, response.text)
        saved = response.json()
        self.assertEqual(saved['document']['revision'], draft['document']['revision'] + 1)
        self.assertEqual(len(saved['document']['assembly']['members']), 3)
        ids = saved['document']['assemblyPlan']['positionMemberIds']
        self.assertNotEqual(ids['claw-1'], ids['claw-2'])
        self.assertTrue(saved['document']['assemblyPlan']['confirmedSelectionHash'])
        members = {m['id']: m for m in saved['document']['assembly']['members']}
        self.assertEqual(members[ids['claw-1']]['parameterValues']['length'], 600)
        self.assertEqual(self.confirm(saved).json()['document'], saved['document'])
        exported = self.client.get(f"/api/component-drafts/{draft['draftId']}/export").json()
        self.assertEqual(exported['assemblyPlan'], saved['document']['assemblyPlan'])

    def test_wrong_type_or_parameters_never_partially_create_members(self):
        draft = self.prepared()
        wrong = draft['document']['assemblyPlan']['selections']['beam-1']
        draft = self.edit(draft, {'type': 'assemblyPlan.selection.set', 'positionId': 'claw-2', 'selection': wrong})
        response = self.confirm(draft)
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(response.json()['error']['code'], 'SELECTION_FAMILY_MISMATCH')
        current = self.client.get(f"/api/component-drafts/{draft['draftId']}").json()
        self.assertEqual(current['document']['assembly']['members'], [])

    def test_revision_conflict_and_model_edits_cannot_forge_confirmation(self):
        draft = self.prepared()
        saved = self.confirm(draft).json()
        self.assertEqual(self.confirm(draft).status_code, 409)
        ids = saved['document']['assemblyPlan']['positionMemberIds']
        changed = self.edit(saved, {'type': 'member.patch', 'id': ids['claw-1'], 'patch': {'parameterValues': {'length': 700}}})
        self.assertIsNone(changed['document']['assemblyPlan']['confirmedSelectionHash'])
        imported = self.client.post('/api/component-drafts', json={'document': saved['document']}).json()
        self.assertIsNone(imported['document']['assemblyPlan']['confirmedSelectionHash'])

    def test_catalog_filters_and_returns_real_variant_options(self):
        draft = self.prepared()
        for value in draft['document']['assemblyPlan']['selections'].values():
            item = self.client.app.state.published_storage.record('part', value['template']['publicationId'])
            self.client.app.state.library_cache.save_package(item.publication, self.client.app.state.published_storage.package(item))
        response = self.client.get('/api/component-selection/parts', params={'family': 'column-claw'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual([x['templateId'] for x in response.json()['items']], ['test-claw'])
        selection = draft['document']['assemblyPlan']['selections']['claw-1']
        options = self.client.get('/api/component-selection/parts/test-claw/options', params={'sha256': selection['template']['sha256']})
        self.assertEqual(options.status_code, 200, options.text)
        self.assertIn('nominal', [v['id'] for v in options.json()['variants']])
        self.assertTrue(any(p['id'] == 'length' for p in options.json()['parameters']))

    def test_parameter_failure_and_unknown_position_leave_draft_unchanged(self):
        draft = self.prepared()
        selection = draft['document']['assemblyPlan']['selections']['claw-2']
        selection['parameterValues']['length'] = -1
        draft = self.edit(draft, {'type': 'assemblyPlan.selection.set', 'positionId': 'claw-2', 'selection': selection})
        self.assertEqual(self.confirm(draft).status_code, 422)
        self.assertEqual(self.client.get(f"/api/component-drafts/{draft['draftId']}").json()['document']['assembly']['members'], [])
        result = self.client.post(f"/api/component-drafts/{draft['draftId']}/actions", json={
            'expectedRevision': draft['document']['revision'],
            'action': {'type': 'assemblyPlan.selection.set', 'positionId': 'extra-claw', 'selection': selection}})
        self.assertEqual(result.status_code, 422)
        self.assertEqual(self.client.get(f"/api/component-drafts/{draft['draftId']}").json()['document']['revision'], draft['document']['revision'])

    def test_reset_keeps_guided_recipe_and_confirmation_cannot_be_submitted_as_an_action(self):
        draft = self.prepared()
        reset = self.edit(draft, {'type': 'reset'})
        self.assertEqual(reset['document']['assemblyPlan']['recipeId'], 'beam')
        self.assertEqual(reset['document']['assemblyPlan']['selections'], {})
        response = self.client.post(f"/api/component-drafts/{reset['draftId']}/actions", json={
            'expectedRevision': reset['document']['revision'],
            'action': {'type': 'assemblyPlan.confirm', 'confirmedSelectionHash': 'forged'}})
        self.assertEqual(response.status_code, 422)

    def test_invalid_definition_cannot_be_confirmed_through_api(self):
        draft = self.prepared()
        draft = self.edit(draft, {'type': 'definition.patch', 'patch': {'code': '1'}})
        self.assertEqual(self.confirm(draft).status_code, 422)

    def test_model_restore_keeps_position_edits_but_invalidates_changed_part_parameters(self):
        saved = self.confirm(self.prepared()).json()
        document = saved['document']
        model = {key: document[key] for key in ('assembly', 'ports', 'bindings', 'patterns', 'slots', 'braceGenerationRules')}
        model['assembly']['members'][0]['position'][0] += 10
        moved = self.edit(saved, {'type': 'model.restore', 'model': model})
        self.assertTrue(moved['document']['assemblyPlan']['confirmedSelectionHash'])
        model['assembly']['members'][0]['parameterValues']['length'] = 700
        changed = self.edit(moved, {'type': 'model.restore', 'model': model})
        self.assertIsNone(changed['document']['assemblyPlan']['confirmedSelectionHash'])

    def test_free_copy_cannot_add_an_extra_recipe_position(self):
        saved = self.confirm(self.prepared()).json()
        document = saved['document']
        model = {key: document[key] for key in ('assembly', 'ports', 'bindings', 'patterns', 'slots', 'braceGenerationRules')}
        model['assembly']['members'].append({**model['assembly']['members'][0], 'id': 'extra'})
        response = self.client.post(f"/api/component-drafts/{saved['draftId']}/actions", json={
            'expectedRevision': document['revision'], 'action': {'type': 'model.restore', 'model': model}})
        self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(response.json()['error']['code'], 'SELECTION_POSITION_REQUIRED')

    def test_changing_selection_cancels_previously_queued_geometry_qualification(self):
        saved = self.confirm(self.prepared()).json()
        jobs = self.client.app.state.qualification_jobs
        self.client.post(f"/api/component-drafts/{saved['draftId']}/qualification", json={'expectedRevision': saved['document']['revision']})
        previous = jobs.jobs[saved['draftId']]
        changed = self.edit(saved, {'type': 'assemblyPlan.selection.set', 'positionId': 'claw-2', 'selection': None})
        result = self.client.post(f"/api/component-drafts/{saved['draftId']}/qualification", json={'expectedRevision': changed['document']['revision']}).json()
        self.assertEqual(result['status'], 'needs_input')
        self.assertTrue(previous['cancelled'])

    def test_mcp_and_rest_use_the_same_confirmation(self):
        draft = self.prepared()
        recipes = self.call('component_get_recipes')
        self.assertEqual(len(recipes['items']), 2)
        saved = self.call('component_confirm_selection', draftId=draft['draftId'], expectedRevision=draft['document']['revision'])
        self.assertTrue(saved['document']['assemblyPlan']['confirmedSelectionHash'])
        self.assertEqual(saved['document'], self.client.get(f"/api/component-drafts/{draft['draftId']}").json()['document'])
        self.assertEqual(saved['changes'][-1]['actor'], 'agent')
