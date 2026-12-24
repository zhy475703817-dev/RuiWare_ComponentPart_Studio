import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrame, resolveFrameEdit } from '../src/domain/uprightFrame.ts';
import { createComponentDocument } from '../src/domain/component.ts';
import { serializeComponent } from '../src/domain/serialization.ts';
import { canEnterStage } from '../src/domain/selectionProgress.ts';

test('frame rules survive export and incomplete layouts cannot advance', () => {
  const doc = createComponentDocument(); doc.definition.code = 'FRAME-001';
  doc.assemblyPlan = { recipeId: 'upright-frame', recipeVersion: 1, selections: {}, positionMemberIds: {}, confirmedSelectionHash: null };
  doc.uprightFrame = createFrame({ selection: { template: { publicationId: 'column', templateId: 'column', version: 1, sha256: 'a'.repeat(64) }, parameterValues: {} }, lengthParameterId: 'length', startInterfaceId: '', endInterfaceId: '' }, 2400, 'holes');
  doc.uprightFrame.ports = [{ side: 'left', anchor: 'top', index: 0 }];
  assert.deepEqual(JSON.parse(serializeComponent(doc)).uprightFrame, doc.uprightFrame);
  assert.equal(canEnterStage(doc, 'interfaces').allowed, false);
  doc.uprightFrame.step = 'complete';
  assert.equal(canEnterStage(doc, 'interfaces').allowed, false);
  doc.assembly.members = ['frame-column-left', 'frame-column-right'].map(id => ({ id, name: id, code: 'COLUMN', role: '立柱', template: doc.uprightFrame.column.selection.template, position: [0, 0, 0], rotation: [0, 0, 0], parameterValues: {}, interfaces: [] }));
  assert.equal(canEnterStage(doc, 'interfaces').allowed, true);
});

test('未应用的柱片方案只与同一柱片的远端改动冲突', () => {
  const saved = { width: 500, ports: [] }, local = { ...saved, width: 520 };
  const edit = { base: saved, plan: local };
  assert.deepEqual(resolveFrameEdit({ ports: [], width: 500 }, edit), { plan: local, conflict: false });
  const remote = { ...saved, ports: [{ side: 'left', index: 0, anchor: 'bottom' }] };
  assert.deepEqual(resolveFrameEdit(remote, edit), { plan: local, conflict: true });
  assert.deepEqual(resolveFrameEdit(remote, null), { plan: remote, conflict: false });
  assert.deepEqual(resolveFrameEdit(remote, { base: remote, plan: local }), { plan: local, conflict: false });
  assert.equal(resolveFrameEdit(remote, { base: null, plan: local }).conflict, true);
});

test('legacy exports do not acquire frame metadata', () => {
  assert.equal('uprightFrame' in JSON.parse(serializeComponent(createComponentDocument())), false);
});
