"""Column-frame layout preserves hole identities instead of scaling positions."""
import unittest
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import numpy as np

from backend.app.components.upright_frame import build_frame
from backend.app.components.service import create_component_document, ComponentError
from backend.tests import test_mcp_authoring_workflow as workflow

from backend.app.components.upright_frame_layout import regular_layout, available_heights


class UprightLayoutTests(unittest.TestCase):
    def test_six_patterns_allow_odd_final_bay_and_close_the_top(self):
        for direction in ('alternate', 'same'):
            for interval in (0, 1, 2):
                with self.subTest(direction=direction, interval=interval):
                    rows = regular_layout(2, 14, 4, direction, interval)
                    diagonals = [x for x in rows if x['kind'] == 'diagonal']
                    self.assertEqual(len(diagonals), 3)
                    self.assertEqual(diagonals[1]['left'], 10 if direction == 'alternate' else 6)
                    horizontal = [x['left'] for x in rows if x['kind'] == 'horizontal']
                    self.assertEqual(horizontal, {0: [2, 14], 1: [2, 6, 10, 14], 2: [2, 10, 14]}[interval])

    def test_partial_bay_is_rejected(self):
        with self.assertRaises(ValueError):
            regular_layout(2, 13, 4, 'alternate', 1)

    def test_first_diagonal_can_start_from_right(self):
        rows = regular_layout(2, 14, 4, 'alternate', 2, 'right')
        self.assertEqual([(r['left'], r['right']) for r in rows if r['kind'] == 'diagonal'], [(6, 2), (6, 10), (14, 10)])

    def test_height_choices_use_one_bay_and_limits(self):
        # 100 mm is fixed combined head/tail margin, 50 mm per hole interval.
        self.assertEqual(available_heights(700, 1500, 100, 50, 2, 2, 4), [700, 900, 1100, 1300, 1500])


def part(kind):
    return {'selection': {'template': {'publicationId': kind, 'templateId': kind, 'version': 1, 'sha256': 'a' * 64},
                          'parameterValues': {}}, 'lengthParameterId': 'length',
            'startInterfaceId': 'start', 'endInterfaceId': 'end'}


def frame_plan():
    return {'column': part('column'), 'holeSeries': 'row', 'width': 500, 'widthMin': 300, 'widthMax': 2500,
            'height': 900, 'heightMin': 700, 'heightMax': 1500, 'bottomHoles': 2, 'topHoles': 2, 'span': 4,
            'step': 'complete', 'regular': {'horizontal': part('horizontal'), 'diagonal': part('diagonal')},
            'top': {'horizontal': part('horizontal'), 'braces': [{'kind': 'horizontal', 'left': 0, 'right': 0}]},
            'ports': [{'side': 'left', 'anchor': 'top', 'index': 0}]}


class TestGeometryProvider:
    """Analytic pin-ended members isolate placement math from the CAD engine."""
    def evaluate(self, reference, values):
        kind = reference['templateId']
        length = values.get('length', 900 if kind == 'column' else 600)
        if kind == 'column':
            frames = {f'hole.{i}': {'center': np.array([0., 10., 50. + 50 * i]), 'normal': np.array([0., 1., 0.]),
                      'featureAxis': True, 'source': ('row',)} for i in range(int((length - 100) // 50) + 1)}
        else:
            frames = {key: {'center': np.array([0., 0., z]), 'normal': np.array([0., 1., 0.]),
                           'featureAxis': True, 'source': (key,)} for key, z in [('start', 40.), ('end', length - 40.)]}
        definitions = [{'id': 'length', 'label': '长度', 'valueType': 'number', 'unit': 'mm', 'default': 900 if kind == 'column' else 600,
                        'minimum': 500 if kind == 'column' else 100, 'maximum': 3000 if kind == 'column' else 2000}]
        return SimpleNamespace(bounds=np.array([[-20., -10., 0.], [20., 10., length]]), frames=frames,
                               definitions=definitions, interfaces=[{'id': key, 'name': key, 'type': 'axis', 'tags': []} for key in frames], resolved=[])

    probe = evaluate


class FrameGeometryTests(unittest.TestCase):
    def setUp(self):
        self.document = create_component_document().model_dump(by_alias=True)
        self.provider = TestGeometryProvider()

    def test_width_is_symmetric_and_uses_real_pin_offsets(self):
        plan = frame_plan()
        result, summary = build_frame(self.document, plan, self.provider)
        left, right = result['assembly']['members'][:2]
        self.assertEqual(left['position'][0], -230)
        self.assertEqual(right['position'][0], 230)
        self.assertAlmostEqual(summary['widthMaximum'], 1960)
        horizontal = next(m for m in result['assembly']['members'] if m['id'] == 'frame-regular-horizontal-0')
        self.assertAlmostEqual(horizontal['parameterValues']['length'], 460 + 80)
        self.assertNotIn('uprightFrame', self.document)

    def test_top_hole_tracks_height_and_regular_bays_grow(self):
        a, _ = build_frame(self.document, frame_plan(), self.provider)
        plan = frame_plan(); plan['height'] = 1100
        b, _ = build_frame(a, plan, self.provider)
        self.assertEqual(a['ports'][0]['id'], b['ports'][0]['id'])
        self.assertNotEqual(a['ports'][0]['source']['interfaceId'], b['ports'][0]['source']['interfaceId'])
        self.assertEqual(len(b['assembly']['members']) - len(a['assembly']['members']), 2)

    def test_width_basis_reinterprets_the_same_numeric_value(self):
        for basis, distance in [('outer', 460), ('center', 500), ('inner', 540)]:
            plan = frame_plan(); plan['widthBasis'] = basis
            result, _ = build_frame(self.document, plan, self.provider)
            self.assertEqual(result['uprightFrame']['width'], 500)
            left, right = result['assembly']['members'][:2]
            self.assertAlmostEqual(right['position'][0] - left['position'][0], distance)

    def test_reserved_section_width_limits_are_included(self):
        class ShortTop(TestGeometryProvider):
            def evaluate(self, reference, values):
                shape = super().evaluate(reference, values)
                if reference['templateId'] == 'short':
                    shape.definitions[0]['maximum'] = 700
                return shape
        plan = frame_plan(); plan['top']['horizontal'] = part('short')
        _, summary = build_frame(self.document, plan, ShortTop())
        self.assertAlmostEqual(summary['widthMaximum'], 660)

    def test_missing_horizontal_limits_do_not_restrict_width(self):
        class Unlimited(TestGeometryProvider):
            def evaluate(self, reference, values):
                shape = super().evaluate(reference, values)
                if reference['templateId'] == 'horizontal':
                    shape.definitions[0].update(minimum=None, maximum=None)
                return shape
        _, summary = build_frame(self.document, frame_plan(), Unlimited())
        self.assertEqual(summary['widthMaximum'], 2500)

    def test_retained_port_excludes_lower_heights(self):
        plan = frame_plan(); plan['height'] = 1500
        plan['ports'] = [{'side': 'left', 'index': 21, 'anchor': 'bottom'}]
        _, summary = build_frame(self.document, plan, self.provider)
        self.assertEqual(summary['heights'], [1300, 1500])

    def test_no_available_height_explains_which_settings_to_adjust(self):
        plan = frame_plan(); plan.update(height=950, heightMin=940, heightMax=960)
        with self.assertRaises(ComponentError) as error:
            build_frame(self.document, plan, self.provider)
        self.assertEqual(error.exception.code, 'FRAME_HEIGHT_GRID')
        self.assertIn('调整高度范围', error.exception.message)
        self.assertEqual(error.exception.details[0]['heights'], [])

    def test_out_of_range_and_partial_height_do_not_mutate(self):
        for key, value, code in [('width', 2400, 'FRAME_WIDTH_RANGE'), ('height', 950, 'FRAME_HEIGHT_GRID')]:
            plan = frame_plan(); plan[key] = value
            before = deepcopy(self.document)
            with self.assertRaises(ComponentError) as error:
                build_frame(self.document, plan, self.provider)
            self.assertEqual(error.exception.code, code)
            self.assertEqual(before, self.document)

    def test_selected_bottom_hole_cannot_disappear_without_permission(self):
        plan = frame_plan(); plan['ports'] = [{'side': 'left', 'index': 18, 'anchor': 'bottom'}]
        with self.assertRaises(ComponentError) as error:
            build_frame(self.document, plan, self.provider)
        self.assertEqual(error.exception.code, 'FRAME_PORT_REMOVAL')
        result, summary = build_frame(self.document, plan, self.provider, release_ports=['frame-port-left-bottom-18'])
        self.assertEqual(result['ports'], [])
        self.assertEqual(summary['removedPorts'], ['frame-port-left-bottom-18'])


class FrameAPITests(unittest.TestCase):
    setUp = workflow.MCPAuthoringWorkflowTests.setUp

    def create(self):
        doc = create_component_document().model_dump(by_alias=True)
        doc['definition']['code'] = 'FRAME-API-001'
        doc['assemblyPlan'] = {'recipeId': 'upright-frame', 'recipeVersion': 1, 'selections': {}, 'positionMemberIds': {}, 'confirmedSelectionHash': None}
        return self.client.post('/api/component-drafts', json={'document': doc}).json()

    def test_preview_atomic_save_reload_export_and_stale_revision(self):
        draft = self.create()
        provider = AsyncMock(return_value=TestGeometryProvider())
        body = {'expectedRevision': draft['document']['revision'], 'plan': frame_plan()}
        route = f"/api/component-drafts/{draft['draftId']}/upright-frame"
        with patch('backend.app.components.upright_frame_service.provider_for', provider):
            preview = self.client.post(route + '/preview', json=body)
            self.assertEqual(preview.status_code, 200, preview.text)
            current = self.client.get(f"/api/component-drafts/{draft['draftId']}").json()
            self.assertEqual(current['document'], draft['document'])
            saved = self.client.post(route + '/apply', json=body)
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertEqual(saved.json()['summary']['heightMinimum'], preview.json()['summary']['heightMinimum'])
            stored = saved.json()['document']
            self.assertEqual(stored['revision'], body['expectedRevision'] + 1)
            self.assertEqual(stored['uprightFrame']['step'], 'complete')
            self.assertEqual(self.client.get(f"/api/component-drafts/{draft['draftId']}").json()['document'], stored)
            exported = self.client.get(f"/api/component-drafts/{draft['draftId']}/export").json()
            self.assertEqual(exported['uprightFrame'], stored['uprightFrame'])
            self.assertEqual(self.client.post(route + '/apply', json=body).status_code, 409)

    def test_qualification_reports_the_committed_frame_revision(self):
        import time
        provider = TestGeometryProvider()
        plan = frame_plan(); plan['widthMax'] = 650
        doc, _ = build_frame(create_component_document().model_dump(by_alias=True), plan, provider)
        with patch('backend.app.components.qualification.load_geometry', AsyncMock(return_value=(provider, {}))), \
             patch('backend.app.components.upright_frame_resize.measure', return_value=([500., 20., 900.], [])):
            self.app.state.qualification_jobs.debounce = .01
            draft = self.client.post('/api/component-drafts', json={'document': doc}).json()
            path = f"/api/component-drafts/{draft['draftId']}"
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                report = self.client.get(path + '/qualification').json()
                if report['status'] not in ('queued', 'pending', 'running'): break
                time.sleep(.03)
            self.assertTrue(report['deliveryReady'], report)
            self.assertEqual(report['revision'], self.client.get(path).json()['document']['revision'])
            self.assertGreater(report['revision'], draft['document']['revision'])

    def test_rejected_width_does_not_replace_current_document(self):
        draft = self.create(); plan = frame_plan(); plan['width'] = 2400
        with patch('backend.app.components.upright_frame_service.provider_for', AsyncMock(return_value=TestGeometryProvider())):
            response = self.client.post(f"/api/component-drafts/{draft['draftId']}/upright-frame/apply", json={'expectedRevision': draft['document']['revision'], 'plan': plan})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.client.get(f"/api/component-drafts/{draft['draftId']}").json()['document'], draft['document'])

    def test_instance_resize_changes_only_selected_instance(self):
        frame, _ = build_frame(create_component_document().model_dump(by_alias=True), frame_plan(), TestGeometryProvider())
        root = create_component_document().model_dump(by_alias=True)
        root['definition']['code'] = 'FRAME-INST-001'
        root['assembly']['members'] = [{
            'id': name, 'name': name, 'code': name, 'role': name,
            'template': {'templateKind': 'component', 'publicationId': 'frame-pub', 'templateId': 'frame-tpl', 'version': 1, 'sha256': 'b' * 64},
            'position': [offset, 0., 0.], 'rotation': [0., 0., 0.], 'parameterValues': {'frameWidth': 500., 'frameHeight': 900.},
            'interfaces': [], 'instanceDocument': deepcopy(frame),
        } for name, offset in [('frame-a', 0.), ('frame-b', 2000.)]]
        draft = self.client.post('/api/component-drafts', json={'document': root}).json()
        plan = deepcopy(draft['document']['assembly']['members'][0]['instanceDocument']['uprightFrame'])
        plan['width'] = 650
        with patch('backend.app.components.upright_frame_service.provider_for', AsyncMock(return_value=TestGeometryProvider())):
            response = self.client.post(f"/api/component-drafts/{draft['draftId']}/upright-frame/apply", json={
                'expectedRevision': draft['document']['revision'], 'memberId': 'frame-a', 'plan': plan})
            self.assertEqual(response.status_code, 200, response.text)
            a, b = response.json()['document']['assembly']['members']
            self.assertEqual(a['instanceDocument']['uprightFrame']['width'], 650)
            self.assertEqual(b, draft['document']['assembly']['members'][1])
            plan['span'] = 8
            response = self.client.post(f"/api/component-drafts/{draft['draftId']}/upright-frame/apply", json={
                'expectedRevision': response.json()['document']['revision'], 'memberId': 'frame-a', 'plan': plan})
            self.assertEqual(response.status_code, 422)
            self.assertEqual(response.json()['error']['code'], 'FRAME_INSTANCE_RULES_FIXED')


if __name__ == '__main__':
    unittest.main()
