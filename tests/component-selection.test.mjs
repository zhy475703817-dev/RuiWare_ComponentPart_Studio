import assert from 'node:assert/strict';
import test from 'node:test';
import { createComponentDocument } from '../src/domain/component.ts';
import { componentReducer } from '../src/domain/componentReducer.ts';
import { canEnterStage } from '../src/domain/selectionProgress.ts';
import { serializeComponent } from '../src/domain/serialization.ts';

test('guided drafts save a position choice and require server confirmation before proceeding', () => {
  let document = createComponentDocument();
  document.definition.code = 'CMP-001';
  document = componentReducer(document, { type: 'assemblyPlan.recipe.set', recipeId: 'beam', recipeVersion: 1 });
  assert.equal(document.assemblyPlan.recipeId, 'beam');
  assert.equal(canEnterStage(document, 'assembly').allowed, true);
  assert.equal(canEnterStage(document, 'interfaces').allowed, false);
  const selection = { template: { publicationId: 'claw', templateId: 'claw', version: 1, sha256: 'a'.repeat(64) }, parameterValues: { length: 200 } };
  document = componentReducer(document, { type: 'assemblyPlan.selection.set', positionId: 'claw-1', selection });
  assert.deepEqual(document.assemblyPlan.selections['claw-1'], selection);
  assert.equal(document.assembly.members.length, 0);
  assert.deepEqual(JSON.parse(serializeComponent(document)).assemblyPlan, document.assemblyPlan);
});

test('old drafts keep their stage access and missing assemblyPlan on export', () => {
  const document = createComponentDocument();
  assert.equal(canEnterStage(document, 'publish').allowed, true);
  assert.equal('assemblyPlan' in JSON.parse(serializeComponent(document)), false);
});

test('pending saves and empty definitions cannot advance a guided draft', () => {
  let document = componentReducer(createComponentDocument(), { type: 'assemblyPlan.recipe.set', recipeId: 'beam', recipeVersion: 1 });
  assert.equal(canEnterStage(document, 'assembly', { dirty: true }).allowed, false);
  document.definition.name = '';
  assert.equal(canEnterStage(document, 'assembly').allowed, false);
  assert.equal(canEnterStage(document, 'definition').allowed, true);
});
