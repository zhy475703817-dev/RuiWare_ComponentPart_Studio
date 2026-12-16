import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrame } from '../src/domain/uprightFrame.ts';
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

test('legacy exports do not acquire frame metadata', () => {
  assert.equal('uprightFrame' in JSON.parse(serializeComponent(createComponentDocument())), false);
});
