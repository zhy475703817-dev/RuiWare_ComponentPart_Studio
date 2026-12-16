from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from backend.app.components.repository import DraftRepository
from backend.app.components.reviews import agent_proposals
from backend.app.components.service import ComponentError
from backend.tests.test_components import member


class AgentReviewTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.repo = DraftRepository(Path(directory) / 'drafts.db')
        self.draft = self.repo.create()
        self.id = self.draft['draftId']

    def propose(self, actions, revision=1):
        token = agent_proposals.set(True)
        try:
            return self.repo.update(self.id, revision, actions, actor='agent')
        finally:
            agent_proposals.reset(token)

    def test_staging_rejection_and_restart_do_not_modify_document(self):
        proposed = self.propose({'type': 'definition.patch', 'patch': {'name': 'Agent'}})
        self.assertEqual(proposed['document'], self.draft['document'])
        proposal = proposed['proposal']
        restarted = DraftRepository(self.repo.path)
        self.assertEqual(restarted.get(self.id)['proposals'][0]['id'], proposal['id'])
        rejected = restarted.review_proposal(self.id, proposal['id'], 1, 'reject')
        self.assertEqual(rejected['document'], self.draft['document'])
        self.assertEqual(rejected['proposals'][0]['status'], 'rejected')

    def test_accept_and_selective_undo_keep_later_user_fields(self):
        proposal = self.propose({'type': 'definition.patch', 'patch': {'name': 'Agent'}})['proposal']
        self.repo.update(self.id, 1, {'type': 'definition.patch', 'patch': {'description': '用户说明'}})
        accepted = self.repo.review_proposal(self.id, proposal['id'], 2, 'accept')
        self.assertEqual(accepted['document']['definition']['name'], 'Agent')
        self.repo.update(self.id, 3, {'type': 'definition.patch', 'patch': {'owner': '用户'}})
        undone = self.repo.undo_agent_change(self.id, 3, 4)
        self.assertEqual(undone['document']['definition']['name'], self.draft['document']['definition']['name'])
        self.assertEqual(undone['document']['definition']['description'], '用户说明')
        self.assertEqual(undone['document']['definition']['owner'], '用户')
        self.assertEqual(undone['agentHistory'][0]['undoneRevision'], 5)
        self.assertEqual(self.repo.undo_agent_change(self.id, 3, 5)['document']['revision'], 5)

    def test_overlapping_user_write_conflicts_without_partial_accept(self):
        proposal = self.propose({'type': 'definition.patch', 'patch': {'name': 'Agent', 'owner': 'Agent'}})['proposal']
        self.repo.update(self.id, 1, {'type': 'definition.patch', 'patch': {'name': '用户'}})
        with self.assertRaises(ComponentError) as caught:
            self.repo.review_proposal(self.id, proposal['id'], 2, 'accept')
        self.assertEqual(caught.exception.code, 'AGENT_REVIEW_CONFLICT')
        self.assertEqual(self.repo.get(self.id)['document']['definition']['owner'], '')

    def test_undo_refuses_user_dependencies_on_new_member(self):
        proposal = self.propose({'type': 'member.add', 'member': member('a')})['proposal']
        self.repo.review_proposal(self.id, proposal['id'], 1, 'accept')
        self.repo.update(self.id, 2, {'type': 'port.add', 'port': {
            'id': 'p', 'name': '用户接口', 'source': {'memberId': 'a', 'interfaceId': 'face.left'}, 'tags': []}})
        with self.assertRaises(ComponentError) as caught:
            self.repo.undo_agent_change(self.id, 2, 3)
        self.assertEqual(caught.exception.code, 'AGENT_REVIEW_CONFLICT')
        self.assertEqual(len(self.repo.get(self.id)['document']['assembly']['members']), 1)

    def test_undo_overlapping_edit_even_if_user_restores_same_value(self):
        proposal = self.propose({'type': 'definition.patch', 'patch': {'name': 'Agent'}})['proposal']
        self.repo.review_proposal(self.id, proposal['id'], 1, 'accept')
        for revision, name in ((2, '用户'), (3, 'Agent')):
            self.repo.update(self.id, revision, {'type': 'definition.patch', 'patch': {'name': name}})
        with self.assertRaises(ComponentError):
            self.repo.undo_agent_change(self.id, 2, 4)

    def test_duplicate_interface_exposure_from_independent_edits_conflicts(self):
        self.repo.update(self.id, 1, {'type': 'member.add', 'member': member('a')})
        token = agent_proposals.set(True)
        try:
            proposed = self.repo.update(self.id, 2, {'type': 'port.add', 'port': {
                'id': 'agent', 'name': 'Agent', 'source': {'memberId': 'a', 'interfaceId': 'face.left'}, 'tags': []}}, actor='agent')
        finally:
            agent_proposals.reset(token)
        self.repo.update(self.id, 2, {'type': 'port.add', 'port': {
            'id': 'user', 'name': 'User', 'source': {'memberId': 'a', 'interfaceId': 'face.left'}, 'tags': []}})
        with self.assertRaises(ComponentError) as caught:
            self.repo.review_proposal(self.id, proposed['proposal']['id'], 3, 'accept')
        self.assertEqual(caught.exception.code, 'AGENT_REVIEW_CONFLICT')
        self.assertEqual([p['id'] for p in self.repo.get(self.id)['document']['ports']], ['user'])

    def test_pending_port_cannot_expose_outdated_interface_snapshot(self):
        self.repo.update(self.id, 1, {'type': 'member.add', 'member': member('a')})
        token = agent_proposals.set(True)
        try:
            proposed = self.repo.update(self.id, 2, {'type': 'port.add', 'port': {
                'id': 'agent', 'name': 'Agent', 'source': {'memberId': 'a', 'interfaceId': 'face.left'}, 'tags': []}}, actor='agent')
        finally:
            agent_proposals.reset(token)
        self.repo.update(self.id, 2, {'type': 'interface.hardware.set', 'memberId': 'a', 'interfaceId': 'face.left',
            'hardware': {'mode': 'manual', 'items': [{'name': '用户螺栓', 'specification': 'M8', 'quantity': 1}]}})
        with self.assertRaises(ComponentError) as caught:
            self.repo.review_proposal(self.id, proposed['proposal']['id'], 3, 'accept')
        self.assertEqual(caught.exception.code, 'AGENT_REVIEW_CONFLICT')

    def test_config_suggestion_requires_acceptance_and_can_be_undone(self):
        token = agent_proposals.set(True)
        try:
            proposed = self.repo.configure_qualification(self.id, 1, {'axes': [2]})
        finally:
            agent_proposals.reset(token)
        self.assertIsNone(self.repo.qualification(self.id)['config']['axes'])
        accepted = self.repo.review_proposal(self.id, proposed['proposal']['id'], 1, 'accept')
        self.assertEqual(accepted['document']['revision'], 2)
        self.assertEqual(self.repo.qualification(self.id)['config']['axes'], [2])
        self.repo.undo_agent_change(self.id, 2, 2)
        self.assertIsNone(self.repo.qualification(self.id)['config']['axes'])

    def test_config_merge_invalid_combination_is_a_conflict(self):
        token = agent_proposals.set(True)
        try:
            proposed = self.repo.configure_qualification(self.id, 1, {'minimumDimensions': [1, 1, 1], 'maximumDimensions': [5, 5, 5]})
        finally:
            agent_proposals.reset(token)
        self.repo.configure_qualification(self.id, 1, {'targets': [[10, 10, 10]]})
        with self.assertRaises(ComponentError) as caught:
            self.repo.review_proposal(self.id, proposed['proposal']['id'], 1, 'accept')
        self.assertEqual(caught.exception.code, 'AGENT_REVIEW_CONFLICT')
        self.assertEqual(self.repo.qualification(self.id)['config']['targets'], [[10, 10, 10]])
        self.assertEqual(self.repo.get(self.id)['document']['revision'], 1)

    def test_repeated_suggestion_and_acceptance_are_idempotent(self):
        action = {'type': 'definition.patch', 'patch': {'name': 'Agent'}}
        first, retry = self.propose(action), self.propose(action)
        self.assertEqual(first['proposal']['id'], retry['proposal']['id'])
        self.repo.review_proposal(self.id, first['proposal']['id'], 1, 'accept')
        self.assertEqual(self.repo.review_proposal(self.id, first['proposal']['id'], 1, 'accept')['document']['revision'], 2)

    def test_removed_attachment_bytes_survive_reject_accept_undo_and_restart(self):
        import base64
        import hashlib
        content = b'original requirements'
        attachment = {'id': 'drawing', 'fileName': 'requirements.txt', 'mediaType': 'text/plain', 'size': len(content),
            'sha256': hashlib.sha256(content).hexdigest(), 'dataUrl': 'data:text/plain;base64,'+base64.b64encode(content).decode()}
        self.repo.update(self.id, 1, {'type': 'definition.patch', 'patch': {'evidenceFiles': [attachment]}})
        token = agent_proposals.set(True)
        try:
            proposed = self.repo.update(self.id, 2, {'type': 'definition.patch', 'patch': {'evidenceFiles': []}}, actor='agent')
        finally:
            agent_proposals.reset(token)
        self.assertEqual(self.repo.get_evidence(self.id, 'drawing')['content'], content)
        self.repo.review_proposal(self.id, proposed['proposal']['id'], 2, 'accept')
        self.repo = DraftRepository(self.repo.path)
        self.repo.undo_agent_change(self.id, 3, 3)
        self.assertEqual(self.repo.get_evidence(self.id, 'drawing')['content'], content)

    def test_undo_restores_deleted_list_item_at_original_position(self):
        self.repo.update(self.id, 1, [{'type': 'member.add', 'member': member(i)} for i in ('a', 'b', 'c')])
        token = agent_proposals.set(True)
        try:
            proposed = self.repo.update(self.id, 2, {'type': 'member.remove', 'id': 'b'}, actor='agent')
        finally:
            agent_proposals.reset(token)
        self.repo.review_proposal(self.id, proposed['proposal']['id'], 2, 'accept')
        self.repo.update(self.id, 3, {'type': 'member.patch', 'id': 'a', 'patch': {'role': 'user'}})
        restored = self.repo.undo_agent_change(self.id, 3, 4)['document']
        self.assertEqual([m['id'] for m in restored['assembly']['members']], ['a', 'b', 'c'])
        self.assertEqual(restored['assembly']['members'][0]['role'], 'user')

    def test_geometry_accept_after_unrelated_edit_updates_job_and_undo_status(self):
        from types import SimpleNamespace
        from copy import deepcopy
        from backend.app.components.resize_jobs import ResizeJobs, ResizeApplyRequest
        self.repo.update(self.id, 1, {'type': 'member.add', 'member': member('a')})
        document = self.repo.get(self.id)['document']
        candidate = deepcopy(document)
        candidate['assembly']['members'][0]['position'] = [5, 0, 0]
        jobs = ResizeJobs(SimpleNamespace(state=SimpleNamespace(drafts=self.repo)))
        jobs.jobs['job'] = {'jobId': 'job', 'draftId': self.id, 'expectedRevision': 2, 'status': 'ready',
            'before': document, 'cancelled': False, 'result': {'document': candidate, 'checksum': 'a'*64}}
        token = agent_proposals.set(True)
        try:
            proposed = jobs.apply(self.id, ResizeApplyRequest(expectedRevision=2, jobId='job', checksum='a'*64), actor='agent')
        finally:
            agent_proposals.reset(token)
        self.assertEqual(jobs.get(self.id, 'job')['status'], 'ready')
        self.repo.update(self.id, 2, {'type': 'definition.patch', 'patch': {'owner': 'user'}})
        self.assertEqual(jobs.get(self.id, 'job')['status'], 'stale')
        self.repo.review_proposal(self.id, proposed['proposal']['id'], 3, 'accept')
        self.assertEqual(jobs.get(self.id, 'job')['status'], 'applied')
        self.repo.undo_agent_change(self.id, 4, 4)
        self.assertEqual(jobs.get(self.id, 'job')['status'], 'stale')

    def test_legacy_geometry_undo_uses_accepted_base_and_does_not_revive(self):
        from types import SimpleNamespace
        from copy import deepcopy
        from backend.app.components.resize_jobs import ResizeJobs, ResizeApplyRequest
        self.repo.update(self.id, 1, {'type': 'member.add', 'member': member('a')})
        document = self.repo.get(self.id)['document']
        candidate = deepcopy(document)
        candidate['assembly']['members'][0]['position'] = [5, 0, 0]
        jobs = ResizeJobs(SimpleNamespace(state=SimpleNamespace(drafts=self.repo)))
        jobs.jobs['job'] = {'jobId': 'job', 'draftId': self.id, 'expectedRevision': 2, 'status': 'ready',
            'before': document, 'cancelled': False, 'result': {'document': candidate, 'checksum': 'a'*64}}
        token = agent_proposals.set(True)
        try:
            proposed = jobs.apply(self.id, ResizeApplyRequest(expectedRevision=2, jobId='job', checksum='a'*64), actor='agent')
        finally:
            agent_proposals.reset(token)
        self.repo.update(self.id, 2, {'type': 'definition.patch', 'patch': {'owner': 'user'}})
        self.repo.review_proposal(self.id, proposed['proposal']['id'], 3, 'accept')
        undone = jobs.undo(self.id, ResizeApplyRequest(expectedRevision=4, jobId='job', checksum='a'*64))
        self.assertEqual(undone['document']['definition']['owner'], 'user')
        self.assertEqual(undone['document']['assembly']['members'][0]['position'], [0, 0, 0])
        self.assertIsNone(self.repo.resize_history(self.id))
        self.assertEqual(jobs.get(self.id, 'job')['status'], 'stale')


if __name__ == '__main__':
    unittest.main()
