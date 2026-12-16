"""Persistent GUI review and field-level reversal of Agent edits."""
from contextvars import ContextVar
from copy import deepcopy
import json
from uuid import uuid4

from pydantic import ValidationError

from .changes import document_changes
from .models import ComponentDocument
from .service import ComponentError, validate_component

# Only the MCP request enables this scope. Background qualification uses its
# separate commit method and deliberately retains its existing behavior.
agent_proposals = ContextVar('agent_proposals', default=False)
_MISSING = object()


def lookup(value, path):
    for key in path:
        if isinstance(value, dict):
            value = value.get(key, _MISSING)
        elif isinstance(value, list):
            value = next((item for item in value if isinstance(item, dict) and item.get('id') == key), _MISSING)
        else:
            return _MISSING
    return value


def overlap(a, b):
    return a[:min(len(a), len(b))] == b[:min(len(a), len(b))]


def merge_changes(current, changes, target=None):
    result = deepcopy(current)
    conflicts = []
    for item in changes:
        path = item['path']
        old = lookup(result, path)
        expected = _MISSING if item['kind'] == 'added' else item['before']
        parent = lookup(result, path[:-1])
        if old != expected or not isinstance(parent, (list, dict)):
            conflicts.append(item)
            continue
        if isinstance(parent, dict):
            if item['kind'] == 'removed':
                parent.pop(path[-1], None)
            else:
                parent[path[-1]] = deepcopy(item['after'])
        elif item['kind'] == 'added':
            ordered = lookup(target, path[:-1]) if target is not None else []
            keys = [child['id'] for child in ordered] if isinstance(ordered, list) else []
            following = keys[keys.index(path[-1])+1:] if path[-1] in keys else []
            index = next((i for key in following for i, child in enumerate(parent) if child.get('id') == key), len(parent))
            parent.insert(index, deepcopy(item['after']))
        else:
            index = next(i for i, child in enumerate(parent) if child.get('id') == path[-1])
            if item['kind'] == 'removed':
                parent.pop(index)
            else:
                parent[index] = deepcopy(item['after'])
    if conflicts:
        raise ComponentError(409, 'AGENT_REVIEW_CONFLICT', details=conflicts)
    return result


class AgentReviewRepository:
    def _init_reviews(self, connection):
        connection.execute('''CREATE TABLE IF NOT EXISTS component_agent_proposals (
            id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, base_revision INTEGER NOT NULL,
            kind TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL,
            items TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
            resolved_revision INTEGER, metadata TEXT NOT NULL)''')
        connection.execute('''CREATE INDEX IF NOT EXISTS agent_proposals_draft
            ON component_agent_proposals(draft_id, created_at)''')
        connection.execute('''CREATE TABLE IF NOT EXISTS component_agent_undo (
            draft_id TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL,
            before_state TEXT NOT NULL, after_state TEXT NOT NULL, undone_revision INTEGER,
            PRIMARY KEY(draft_id, revision))''')

    def _review_snapshot(self, connection, draft_id, document):
        data = document.model_dump(by_alias=True)
        data['definition']['evidenceFiles'] = self._portable_evidence(connection, draft_id, document)
        return data

    @staticmethod
    def _clean_snapshot(data):
        result = deepcopy(data)
        for item in result['definition']['evidenceFiles']:
            item['dataUrl'] = None
        return result

    def _propose(self, connection, draft_id, document, candidate, *, kind='document', metadata=None):
        pending = connection.execute("SELECT COUNT(*) FROM component_agent_proposals WHERE draft_id=? AND status='pending'", (draft_id,)).fetchone()[0]
        if kind == 'document':
            before = self._review_snapshot(connection, draft_id, document)
            # Validate embedded attachments without writing to the active draft's blobs.
            connection.execute('SAVEPOINT proposal_evidence')
            try:
                updated = self._store_embedded_evidence(connection, draft_id, candidate)
                self._require_evidence_content(connection, draft_id, updated)
                after = self._review_snapshot(connection, draft_id, updated)
            finally:
                connection.execute('ROLLBACK TO proposal_evidence')
                connection.execute('RELEASE proposal_evidence')
            items = document_changes(self._clean_snapshot(before), self._clean_snapshot(after))
        else:
            before, after = self._qualification_config(connection, draft_id), candidate
            items = document_changes(before, after)
        if not items:
            return self._envelope(connection, draft_id, document, document.revision)
        duplicate = connection.execute("""SELECT id FROM component_agent_proposals
            WHERE draft_id=? AND base_revision=? AND kind=? AND status='pending' AND items=?""",
            (draft_id, document.revision, kind, json.dumps(items, ensure_ascii=False))).fetchone()
        if duplicate:
            result = self._envelope(connection, draft_id, document, document.revision)
            result['proposal'] = next(item for item in result['proposals'] if item['id'] == duplicate['id'])
            return result
        if pending >= 50:
            raise ComponentError(409, 'AGENT_PROPOSAL_LIMIT')
        identifier = str(uuid4())
        connection.execute('INSERT INTO component_agent_proposals VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            (identifier, draft_id, document.revision, kind, json.dumps(before), json.dumps(after),
             json.dumps(items, ensure_ascii=False), 'pending', self._now(), None, json.dumps(metadata or {})))
        result = self._envelope(connection, draft_id, document, document.revision)
        result['proposal'] = next(item for item in result['proposals'] if item['id'] == identifier)
        return result

    def _record_agent_undo(self, connection, draft_id, revision, before, after, kind='document'):
        connection.execute('INSERT INTO component_agent_undo VALUES (?, ?, ?, ?, ?, NULL)',
            (draft_id, revision, kind, json.dumps(before), json.dumps(after)))

    def _review_state(self, connection, draft_id):
        # All pending suggestions are visible even when older than resolved history.
        rows = connection.execute("""SELECT id, kind, base_revision, status, created_at, resolved_revision, items
            FROM component_agent_proposals WHERE draft_id=?
            AND (status='pending' OR id IN (SELECT id FROM component_agent_proposals WHERE draft_id=?
            AND status<>'pending' ORDER BY rowid DESC LIMIT 20)) ORDER BY rowid DESC""", (draft_id, draft_id)).fetchall()
        history = connection.execute('''SELECT c.*, u.undone_revision, u.revision AS undo_revision
            FROM component_draft_changes c LEFT JOIN component_agent_undo u
            ON c.draft_id=u.draft_id AND c.revision=u.revision
            WHERE c.draft_id=? AND c.actor='agent' ORDER BY c.revision DESC LIMIT 50''', (draft_id,)).fetchall()
        return {'proposals': [{'id': r['id'], 'kind': r['kind'], 'baseRevision': r['base_revision'],
            'status': r['status'], 'createdAt': r['created_at'], 'resolvedRevision': r['resolved_revision'],
            'items': json.loads(r['items'])} for r in rows],
            'agentHistory': [{'actor': 'agent', 'fromRevision': r['revision']-1, 'revision': r['revision'],
                'createdAt': r['created_at'], 'items': json.loads(r['items']),
                'canUndo': r['undo_revision'] is not None and r['undone_revision'] is None,
                'undoneRevision': r['undone_revision']} for r in history]}

    def _check_intervening(self, connection, draft_id, revision, kind, changes):
        rows = connection.execute('SELECT items FROM component_draft_changes WHERE draft_id=? AND revision>?', (draft_id, revision)).fetchall()
        paths = [item['path'] for row in rows for item in json.loads(row['items'])]
        if kind == 'config':
            changes = [{**item, 'path': ['qualificationConfig', *item['path']]} for item in changes]
        conflicts = [item for item in changes if any(overlap(item['path'], path) for path in paths)]
        if conflicts:
            raise ComponentError(409, 'AGENT_REVIEW_CONFLICT', details=conflicts)

    def _merge_document(self, connection, draft_id, current, source, target, changes):
        merged = merge_changes(current.model_dump(by_alias=True), changes, self._clean_snapshot(target))
        # Restore attachment content only when its full metadata still matches.
        files = {item['id']: item for item in target['definition']['evidenceFiles']}
        for item in merged['definition']['evidenceFiles']:
            snapshot = files.get(item['id'])
            if snapshot and {**snapshot, 'dataUrl': None} == item:
                item['dataUrl'] = snapshot['dataUrl']
        merged['revision'] = current.revision + 1
        if merged.get('geometryDesign') and current.revision != source['revision']:
            merged['geometryDesign']['verified'] = False
        try:
            updated = ComponentDocument.model_validate(merged)
            # Full model validation also catches invalid group membership. Do not
            # permit a reverse patch to orphan references added by the user.
            intended = ComponentDocument.model_validate(self._clean_snapshot(target))
            if self._review_reference_issues(updated) - self._review_reference_issues(current) - self._review_reference_issues(intended):
                raise ValueError('合并会使后续编辑的接口、连接、槽位、参数或几何约束失去引用')
            old_fail = {c['id'] for d in (current, intended) for c in validate_component(d) if c['status'] == 'fail'}
            new_fail = {c['id'] for c in validate_component(updated) if c['status'] == 'fail'}
            if new_fail - old_fail - {'members', 'ports', 'selection', 'brace.builtin'}:
                raise ValueError('合并后的数据检查未通过')
        except (ValidationError, ValueError) as error:
            raise ComponentError(409, 'AGENT_REVIEW_CONFLICT', message=str(error), details=changes) from error
        return updated

    @staticmethod
    def _review_reference_issues(document):
        from .service import has_interface, get_interface
        members = {m.id: m for m in document.assembly.members}
        parameters = {p.id for p in document.parameters}
        issues = set()
        sources = set()
        for port in document.ports:
            if not has_interface(document, port.source): issues.add(('port', port.id))
            elif port.interface is not None and port.interface != get_interface(document, port.source):
                issues.add(('port-snapshot', port.id))
            source = (port.source.memberId, port.source.interfaceId)
            if source in sources: issues.add(('duplicate-port-source', *source))
            sources.add(source)
        for mate in document.assembly.mates:
            if not has_interface(document, mate.from_) or not has_interface(document, mate.to): issues.add(('mate', mate.id))
        for binding in document.bindings:
            if binding.memberId not in members or binding.parameterId not in parameters: issues.add(('binding', binding.id))
        for pattern in document.patterns:
            if any(m not in members for m in pattern.memberIds) or pattern.countParameterId not in parameters or pattern.spacingParameterId not in parameters:
                issues.add(('pattern', pattern.id))
        occupied = set()
        for slot in document.slots:
            if ((slot.memberId is not None and slot.memberId not in members)
                or (slot.baseInterface is not None and not has_interface(document, slot.baseInterface))
                or (slot.interfaceId is not None and (slot.memberId not in members or not any(i.id == slot.interfaceId for i in members[slot.memberId].interfaces)))):
                issues.add(('slot', slot.id))
            if slot.memberId is not None and slot.interfaceId is not None:
                source = (slot.memberId, slot.interfaceId)
                if source in occupied: issues.add(('duplicate-slot-source', *source))
                occupied.add(source)
        for rule in document.braceGenerationRules:
            if (any(getattr(rule, key) not in members for key in ('leftColumnMemberId', 'rightColumnMemberId', 'horizontalMemberId', 'diagonalMemberId'))
                or any(getattr(rule, key) not in parameters for key in ('heightParameterId', 'pitchParameterId', 'bottomOffsetParameterId', 'topClearanceParameterId'))
                or rule.diagonalPitchParameterId is not None and rule.diagonalPitchParameterId not in parameters):
                issues.add(('brace', rule.id))
        def geometry_member(path):
            current = document
            member = None
            for identifier in path:
                member = next((m for m in current.assembly.members if m.id == identifier), None) if current else None
                if member is None: return None
                current = member.instanceDocument
            return member
        if document.geometryDesign:
            for lock in document.geometryDesign.locks:
                member = geometry_member(lock.path)
                if member is None or lock.parameterId is not None and lock.parameterId not in member.parameterValues:
                    issues.add(('lock', tuple(lock.path), lock.parameterId))
            for relation in document.geometryDesign.relations:
                for endpoint in (relation.a, relation.b):
                    member = geometry_member(endpoint.path)
                    if member is None or not any(i.id == endpoint.interfaceId for i in member.interfaces):
                        issues.add(('relation', relation.id))
        for member in members.values():
            if member.instanceDocument:
                issues.update((member.id, *issue) for issue in AgentReviewRepository._review_reference_issues(member.instanceDocument))
        return issues

    def _commit_review(self, connection, draft_id, document, source, target, changes, kind, actor, metadata=None):
        now = self._now()
        before = self._review_snapshot(connection, draft_id, document) if kind == 'document' else self._qualification_config(connection, draft_id)
        if kind == 'document':
            updated = self._merge_document(connection, draft_id, document, source, target, changes)
            updated = self._store_embedded_evidence(connection, draft_id, updated)
            self._require_evidence_content(connection, draft_id, updated)
            after = self._review_snapshot(connection, draft_id, updated)
            items = document_changes(document.model_dump(by_alias=True), updated.model_dump(by_alias=True))
        else:
            from .qualification_policy import QualificationConfig
            try:
                after = QualificationConfig.model_validate(merge_changes(before, changes)).model_dump()
            except ValidationError as error:
                raise ComponentError(409, 'AGENT_REVIEW_CONFLICT', message=str(error), details=changes) from error
            updated = document.model_copy(update={'revision': document.revision + 1})
            connection.execute('INSERT OR REPLACE INTO component_qualification_configs VALUES (?, ?)', (draft_id, json.dumps(after)))
            items = [{**c, 'path': ['qualificationConfig', *c['path']], 'label': '验收范围 / '+c['label']} for c in document_changes(before, after)]
        connection.execute('UPDATE component_drafts SET name=?, revision=?, document=?, updated_at=? WHERE id=?',
            (updated.definition.name, updated.revision, updated.model_dump_json(by_alias=True), now, draft_id))
        connection.execute('INSERT INTO component_draft_changes VALUES (?, ?, ?, ?, ?)', (draft_id, updated.revision, actor, now, json.dumps(items, ensure_ascii=False)))
        if actor == 'agent':
            self._record_agent_undo(connection, draft_id, updated.revision, before, after, kind)
        if kind == 'document':
            self._remove_detached_evidence(connection, draft_id, document, updated)
        if metadata and metadata.get('jobId'):
            connection.execute('INSERT OR REPLACE INTO component_resize_history VALUES (?, ?, ?, ?, ?)',
                (draft_id, metadata['jobId'], metadata['checksum'], updated.revision, json.dumps(before)))
        elif metadata and metadata.get('undoJobId'):
            connection.execute('DELETE FROM component_resize_history WHERE draft_id=? AND job_id=?', (draft_id, metadata['undoJobId']))
        self.on_change(draft_id)
        return updated

    def review_proposal(self, draft_id, proposal_id, expected_revision, decision):
        from contextlib import closing
        if decision not in ('accept', 'reject'):
            raise ComponentError(422, 'INVALID_REVIEW_DECISION')
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            document = self._read(connection, draft_id)
            row = connection.execute('SELECT * FROM component_agent_proposals WHERE id=? AND draft_id=?', (proposal_id, draft_id)).fetchone()
            if row is None:
                raise ComponentError(404, 'AGENT_PROPOSAL_NOT_FOUND')
            desired = 'accepted' if decision == 'accept' else 'rejected'
            if row['status'] == desired:
                return self._envelope(connection, draft_id, document, expected_revision)
            if row['status'] != 'pending':
                raise ComponentError(409, 'AGENT_PROPOSAL_RESOLVED')
            if document.revision != expected_revision:
                raise ComponentError(409, 'REVISION_CONFLICT')
            if decision == 'accept':
                changes = json.loads(row['items'])
                self._check_intervening(connection, draft_id, row['base_revision'], row['kind'], changes)
                document = self._commit_review(connection, draft_id, document, json.loads(row['before_state']),
                    json.loads(row['after_state']), changes, row['kind'], 'agent', json.loads(row['metadata']))
            connection.execute('UPDATE component_agent_proposals SET status=?, resolved_revision=? WHERE id=?', (desired, document.revision, proposal_id))
            return self._envelope(connection, draft_id, document, expected_revision)

    def undo_agent_change(self, draft_id, revision, expected_revision):
        from contextlib import closing
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            document = self._read(connection, draft_id)
            row = connection.execute('SELECT * FROM component_agent_undo WHERE draft_id=? AND revision=?', (draft_id, revision)).fetchone()
            if row is None:
                raise ComponentError(404, 'AGENT_UNDO_UNAVAILABLE')
            if row['undone_revision'] is not None:
                return self._envelope(connection, draft_id, document, expected_revision)
            if document.revision != expected_revision:
                raise ComponentError(409, 'REVISION_CONFLICT')
            source, target = json.loads(row['after_state']), json.loads(row['before_state'])
            changes = document_changes(self._clean_snapshot(source), self._clean_snapshot(target)) if row['kind'] == 'document' else document_changes(source, target)
            self._check_intervening(connection, draft_id, revision, row['kind'], changes)
            document = self._commit_review(connection, draft_id, document, source, target, changes, row['kind'], 'user')
            connection.execute('UPDATE component_agent_undo SET undone_revision=? WHERE draft_id=? AND revision=?', (document.revision, draft_id, revision))
            connection.execute('DELETE FROM component_resize_history WHERE draft_id=? AND applied_revision=?', (draft_id, revision))
            return self._envelope(connection, draft_id, document, expected_revision)
