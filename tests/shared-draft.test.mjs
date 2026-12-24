import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDocument } from '../src/domain/component.ts';
import { componentReducer } from '../src/domain/componentReducer.ts';
import { validateComponent } from '../src/domain/validation.ts';
import { SharedDraftController } from '../src/app/sharedDraft.ts';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const envelope = (draftId, document) => ({ draftId, document, checks: validateComponent(document) });
function server() {
  const documents = new Map([['draft-1', createComponentDocument()]]);
  let serial = 1;
  const api = {
    async list() { return { items: [...documents].map(([draftId, d]) => ({ draftId, name: d.definition.name, revision: d.revision, updatedAt: '' })) }; },
    async create() { const id = `draft-${++serial}`; documents.set(id, createComponentDocument()); return envelope(id, structuredClone(documents.get(id))); },
    async remove(id, revision) {
      const { document } = await api.get(id);
      if (document.revision !== revision) throw Object.assign(new Error('conflict'), { code: 'REVISION_CONFLICT' });
      documents.delete(id);
    },
    async get(id) { if (!documents.has(id)) throw Object.assign(new Error('missing'), { code: 'DRAFT_NOT_FOUND' }); return envelope(id, structuredClone(documents.get(id))); },
    async apply(id, revision, action) {
      const doc = documents.get(id);
      if (doc.revision !== revision) throw Object.assign(new Error('conflict'), { code: 'REVISION_CONFLICT', current: await api.get(id) });
      documents.set(id, componentReducer(doc, action));
      return api.get(id);
    },
    async export(id) { return { name: documents.get(id).definition.name }; },
  };
  return { api, documents };
}

test('待审建议在修订不变时同步，审阅期间排队输入不会丢失', async () => {
  const { api, documents } = server();
  const read = api.get;
  const proposal = { id: 'p', status: 'pending', baseRevision: 1, kind: 'document', createdAt: '', items: [] };
  api.get = async (...args) => ({ ...await read(...args), proposals: [proposal] });
  const workspace = new SharedDraftController(api);
  await workspace.start();
  assert.equal(workspace.getSnapshot().proposals[0].id, 'p');
  const gate = deferred(), requested = deferred();
  api.reviewProposal = async (id, proposalId, revision, decision) => {
    assert.equal(decision, 'accept');
    requested.resolve(); await gate.promise;
    documents.set(id, componentReducer(documents.get(id), { type: 'definition.patch', patch: { name: 'Agent' } }));
    return { ...await read(id), proposals: [{ ...proposal, status: 'accepted' }] };
  };
  const accepting = workspace.reviewProposal('p', 'accept');
  await requested.promise;
  workspace.dispatch({ type: 'definition.patch', patch: { description: '用户输入' } });
  gate.resolve(); await accepting; await workspace.flush();
  assert.equal(documents.get('draft-1').definition.name, 'Agent');
  assert.equal(documents.get('draft-1').definition.description, '用户输入');
  assert.equal(workspace.getSnapshot().reviewBusy, false);
});

test('审阅冲突显示字段且保留待审建议，编辑仍可继续', async () => {
  const { api } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  api.reviewProposal = async () => { throw Object.assign(new Error(), {
    code: 'AGENT_REVIEW_CONFLICT', details: [{ label: '组件定义 / 名称' }],
  }); };
  await workspace.reviewProposal('p', 'accept');
  assert.match(workspace.getSnapshot().reviewError, /名称/);
  assert.equal(workspace.getSnapshot().status, 'ready');
  workspace.dispatch({ type: 'definition.patch', patch: { name: '仍可编辑' } });
  await workspace.flush();
  assert.equal(workspace.getSnapshot().document.definition.name, '仍可编辑');
});

test('同修订建议能轮询出现，拒绝前发出的迟到轮询不能恢复待审状态', async () => {
  const { api } = server();
  const read = api.get;
  let proposals = [];
  api.get = async (...args) => ({ ...await read(...args), proposals: structuredClone(proposals) });
  const workspace = new SharedDraftController(api);
  await workspace.start();
  proposals = [{ id: 'p', status: 'pending', baseRevision: 1, kind: 'document', createdAt: '', items: [] }];
  await workspace.poll();
  assert.equal(workspace.getSnapshot().proposals[0].status, 'pending');
  const gate = deferred(), requested = deferred();
  const get = api.get;
  api.get = async (...args) => { const result = await get(...args); requested.resolve(); await gate.promise; return result; };
  const polling = workspace.poll();
  await requested.promise;
  api.reviewProposal = async () => {
    proposals = [{ ...proposals[0], status: 'rejected' }];
    return { ...await read('draft-1'), proposals };
  };
  await workspace.reviewProposal('p', 'reject');
  gate.resolve(); await polling;
  assert.equal(workspace.getSnapshot().proposals[0].status, 'rejected');
});

test('删除后打开剩余草稿，清空后刷新不重建，仍可新增', async () => {
  const { api, documents } = server();
  const second = await api.create();
  const workspace = new SharedDraftController(api);
  await workspace.start(second.draftId);
  await workspace.deleteCurrent(second.draftId, 1);
  assert.equal(workspace.getSnapshot().draftId, 'draft-1');
  assert.deepEqual(workspace.getSnapshot().items.map(item => item.draftId), ['draft-1']);
  await workspace.deleteCurrent('draft-1', 1);
  assert.equal(workspace.getSnapshot().draftId, null);
  assert.equal(workspace.getSnapshot().status, 'empty');
  assert.deepEqual(workspace.getSnapshot().items, []);
  await workspace.start('draft-1');
  assert.equal(documents.size, 0);
  await workspace.create();
  assert.equal(workspace.getSnapshot().draftId, 'draft-3');
  assert.equal(workspace.getSnapshot().status, 'ready');
});

test('保存中、确认对象过期或远端修订变化时不会误删', async () => {
  const { api, documents } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '保存中' } });
  await workspace.deleteCurrent('draft-1', 1);
  await workspace.flush();
  await workspace.deleteCurrent('draft-1', 1);
  await workspace.deleteCurrent('draft-2', 2);
  assert.equal(documents.size, 1);
  await api.apply('draft-1', 2, { type: 'definition.patch', patch: { name: '远端新版本' } });
  await workspace.deleteCurrent('draft-1', 2);
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.match(workspace.getSnapshot().error, /未删除/);
  await workspace.reload();
  assert.equal(workspace.getSnapshot().document.definition.name, '远端新版本');
});

test('其他页面删除后自动切换，迟到的列表不会重新显示已删除项', async () => {
  const { api, documents } = server();
  await api.create();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const gate = deferred(), requested = deferred();
  const list = api.list;
  api.list = async () => {
    api.list = list;
    const result = await list();
    requested.resolve();
    await gate.promise;
    return result;
  };
  const polling = workspace.poll();
  await requested.promise;
  await workspace.deleteCurrent('draft-1', 1);
  gate.resolve();
  await polling;
  assert.deepEqual(workspace.getSnapshot().items.map(item => item.draftId), ['draft-2']);
  documents.delete('draft-2');
  await workspace.poll();
  assert.equal(workspace.getSnapshot().status, 'empty');
});

test('删除响应丢失后重新读取，不会重复删除或丢失剩余草稿', async () => {
  const { api, documents } = server();
  const second = await api.create();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const remove = api.remove;
  let attempts = 0;
  api.remove = async (...args) => {
    attempts++;
    await remove(...args);
    throw new Error('connection closed');
  };
  await workspace.deleteCurrent('draft-1', 1);
  assert.equal(workspace.getSnapshot().status, 'error');
  assert.match(workspace.getSnapshot().error, /无法确认删除结果/);
  await workspace.retry();
  assert.equal(attempts, 1);
  assert.equal(workspace.getSnapshot().draftId, second.draftId);
  assert.equal(documents.size, 1);
});

test('其他页面删除当前草稿后保留未保存输入，直到用户主动放弃', async () => {
  const { api, documents } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  documents.delete('draft-1');
  api.apply = async id => api.get(id);
  workspace.dispatch({ type: 'definition.patch', patch: { name: '待备份的输入' } });
  await assert.rejects(workspace.flush());
  await workspace.poll();
  assert.equal(workspace.getSnapshot().dirty, true);
  assert.equal(workspace.getSnapshot().document.definition.name, '待备份的输入');
  await workspace.reload();
  assert.equal(workspace.getSnapshot().status, 'empty');
  assert.equal(workspace.getSnapshot().dirty, false);
});

test('未插入的连接不能报告成功，且不影响后续保存', async () => {
  const { api } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  assert.equal(workspace.dispatch({ type: 'mate.add', mate: {
    id: 'invalid-mate', from: { memberId: 'missing-a', interfaceId: 'face' },
    to: { memberId: 'missing-b', interfaceId: 'face' }, relation: '贴合', offset: 0,
  } }), false);
  assert.equal(workspace.getSnapshot().document.assembly.mates.length, 0);
  assert.equal(workspace.dispatch({ type: 'definition.patch', patch: { name: '仍可保存' } }), true);
  await workspace.flush();
  assert.equal(workspace.getSnapshot().document.definition.name, '仍可保存');
  workspace.dispose();
});

test('服务端拒绝连接后移除失败操作，后续编辑仍能保存', async () => {
  const { api } = server();
  const apply = api.apply;
  let reject = true;
  api.apply = async (...args) => {
    if (reject) { reject = false; throw Object.assign(new Error('occupied'), { code: 'ENDPOINT_ALREADY_CONSUMED' }); }
    return apply(...args);
  };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '被拒绝的操作' } });
  workspace.dispatch({ type: 'definition.patch', patch: { name: '后续操作保存成功' } });
  await workspace.flush();
  assert.equal(workspace.getSnapshot().status, 'ready');
  assert.equal(workspace.getSnapshot().document.definition.name, '后续操作保存成功');
  workspace.dispose();
});

test('快速输入立即显示，按服务端修订串行保存，不丢失后续输入', async () => {
  const { api, documents } = server();
  const gate = deferred();
  const apply = api.apply;
  api.apply = async (...args) => { await gate.promise; return apply(...args); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '横' } });
  workspace.dispatch({ type: 'definition.patch', patch: { name: '横梁' } });
  workspace.dispatch({ type: 'parameter.value', id: 'componentLength', value: 3200 });
  assert.equal(workspace.getSnapshot().document.definition.name, '横梁');
  assert.equal(workspace.getSnapshot().document.parameters[0].value, 3200);
  assert.equal(workspace.getSnapshot().dirty, true);
  gate.resolve();
  await workspace.flush();
  assert.equal(documents.get('draft-1').definition.name, '横梁');
  assert.equal(documents.get('draft-1').parameters[0].value, 3200);
  assert.equal(workspace.getSnapshot().document.revision, 4);
  assert.equal(workspace.getSnapshot().status, 'ready');
  assert.equal(workspace.getSnapshot().items.find(item => item.draftId === 'draft-1').name, '横梁');
  assert.equal(workspace.getSnapshot().items.find(item => item.draftId === 'draft-1').revision, 4);
});

test('空闲轮询只需一次列表请求，修订未变化时不读取完整草稿', async () => {
  const { api } = server();
  let lists = 0, gets = 0, reviewVersion = 0;
  const list = api.list, get = api.get;
  api.list = async () => { lists++; return {items: (await list()).items.map(i => ({...i, reviewVersion}))}; };
  api.get = async (...args) => { gets++; return {...await get(...args), reviewVersion}; };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  lists = gets = 0;
  await workspace.poll();
  assert.equal(lists, 1);
  assert.equal(gets, 0);
  reviewVersion++;
  await workspace.poll();
  assert.equal(gets, 1);
  workspace.dispose();
});

test('轮询读取 AI 修改，编辑开始后迟到的轮询不能覆盖本地输入', async () => {
  const { api } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await api.apply('draft-1', 1, { type: 'definition.patch', patch: { name: 'AI 修改' } });
  await workspace.poll();
  assert.equal(workspace.getSnapshot().document.definition.name, 'AI 修改');
  const gate = deferred();
  const get = api.get;
  api.get = async id => { const old = await get(id); await gate.promise; return old; };
  const polling = workspace.poll();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '网页新输入' } });
  assert.equal(workspace.getSnapshot().document.definition.name, '网页新输入');
  gate.resolve();
  await polling;
  await workspace.flush();
  assert.equal(workspace.getSnapshot().document.definition.name, '网页新输入');
});

test('修订冲突保留本地输入，冻结保存，显式重读后采用服务端草稿', async () => {
  const { api, documents } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await api.apply('draft-1', 1, { type: 'definition.patch', patch: { name: 'AI 版本' } });
  workspace.dispatch({ type: 'definition.patch', patch: { name: '网页未保存' } });
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.equal(workspace.getSnapshot().document.definition.name, '网页未保存');
  await workspace.poll();
  assert.equal(workspace.getSnapshot().document.definition.name, '网页未保存');
  assert.equal(documents.get('draft-1').definition.name, 'AI 版本');
  await assert.rejects(workspace.create());
  await workspace.reload();
  assert.equal(workspace.getSnapshot().document.definition.name, 'AI 版本');
  assert.equal(workspace.getSnapshot().dirty, false);
});

test('网络失败保留待保存编辑，重试仍用原修订；响应丢失时不会重复覆盖', async () => {
  const { api, documents } = server();
  const apply = api.apply;
  let dropResponse = true;
  api.apply = async (...args) => {
    const result = await apply(...args);
    if (dropResponse) { dropResponse = false; throw new Error('网络中断'); }
    return result;
  };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '已保存但响应丢失' } });
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot().dirty, true);
  await assert.rejects(workspace.retry());
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.equal(documents.get('draft-1').revision, 2);
  await workspace.reload();
  assert.equal(workspace.getSnapshot().document.definition.name, '已保存但响应丢失');
});

test('服务端拒绝无效槽位操作后恢复编辑状态', async () => {
  const { api } = server();
  const apply = api.apply;
  api.apply = async (...args) => {
    throw Object.assign(new Error('invalid slot'), { code: 'INVALID_SLOT_NAME' });
  };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'slot.add', slot: { id: 'slot.invalid', name: '无效', required: false, baseInterface: null, memberId: null, interfaceId: null } });
  await workspace.flush();
  assert.equal(workspace.getSnapshot().status, 'ready');
  assert.equal(workspace.getSnapshot().dirty, false);
  assert.equal(workspace.getSnapshot().document.slots.length, 0);
  assert.match(workspace.getSnapshot().notice, /槽位名称不能为空/);
  api.apply = apply;
});

test('切换草稿前保存，迟到的旧草稿读取不覆盖新选择', async () => {
  const { api, documents } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const second = await api.create();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '旧草稿保存' } });
  await workspace.select(second.draftId);
  assert.equal(documents.get('draft-1').definition.name, '旧草稿保存');
  assert.equal(workspace.getSnapshot().draftId, 'draft-2');
  const gate = deferred();
  const get = api.get;
  api.get = async id => { const doc = await get(id); if (id === 'draft-1') await gate.promise; return doc; };
  const slow = workspace.select('draft-1');
  await workspace.select('draft-2');
  gate.resolve();
  await slow;
  assert.equal(workspace.getSnapshot().draftId, 'draft-2');
});

test('失效的保存标识回退到可用草稿；释放后迟到响应不会发布状态', async () => {
  const { api } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start('deleted-draft');
  assert.equal(workspace.getSnapshot().draftId, 'draft-1');
  assert.match(workspace.getSnapshot().notice, /不存在/);
  const gate = deferred();
  const get = api.get;
  api.get = async id => { await gate.promise; return get(id); };
  let updates = 0;
  workspace.subscribe(() => updates++);
  const polling = workspace.poll();
  workspace.dispose();
  const before = updates;
  gate.resolve();
  await polling;
  assert.equal(updates, before);
});

test('导出等待所有待保存操作，错误期间拒绝导出旧版本', async () => {
  const { api } = server();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '最终名称' } });
  assert.deepEqual(await workspace.export(), { name: '最终名称' });
  api.apply = async () => { throw new Error('offline'); };
  workspace.dispatch({ type: 'definition.patch', patch: { name: '不能导出' } });
  await assert.rejects(workspace.export());
});

test('首次连接失败后重试仍打开链接指定的草稿，不切换到列表第一项', async () => {
  const { api } = server();
  await api.create();
  const get = api.get;
  let offline = true;
  api.get = async id => { if (offline) throw new Error('offline'); return get(id); };
  const workspace = new SharedDraftController(api);
  await workspace.start('draft-2');
  assert.equal(workspace.getSnapshot().status, 'error');
  offline = false;
  await workspace.retry();
  assert.equal(workspace.getSnapshot().draftId, 'draft-2');
});

const agentChange = (revision, before, after) => ({
  actor: 'agent', fromRevision: revision - 1, revision, createdAt: '2026-10-20T08:00:00Z',
  items: [{ path: ['definition', 'name'], label: '组件定义 / 名称', kind: 'updated', before, after }],
});

test('空闲同步展示并累积 Agent 前后差异，同版本轮询不清除提示，切换草稿清除', async () => {
  const { api } = server();
  const get = api.get;
  let events = [];
  api.get = async (...args) => ({ ...await get(...args), changes: events });
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await api.apply('draft-1', 1, { type: 'definition.patch', patch: { name: 'Agent 名称' } });
  events = [agentChange(2, '横梁组件', 'Agent 名称')];
  await workspace.poll();
  assert.equal(workspace.getSnapshot().agentChanges[0].items[0].before, '横梁组件');
  assert.equal(workspace.getSnapshot().document.definition.name, 'Agent 名称');
  await workspace.poll();
  assert.equal(workspace.getSnapshot().agentChanges.length, 1);
  await api.apply('draft-1', 2, { type: 'definition.patch', patch: { name: '再次修改' } });
  events.push(agentChange(3, 'Agent 名称', '再次修改'));
  await workspace.poll();
  assert.equal(workspace.getSnapshot().agentChanges.length, 2);
  workspace.dismissAgentChanges();
  assert.deepEqual(workspace.getSnapshot().agentChanges, []);
  await workspace.poll();
  assert.deepEqual(workspace.getSnapshot().agentChanges, []);
  const second = await api.create();
  await workspace.select(second.draftId);
  assert.deepEqual(workspace.getSnapshot().agentChanges, []);
});

test('保存响应包含 Agent 中间修订时展示差异，并明确标记用户优先', async () => {
  const { api } = server();
  const apply = api.apply;
  api.apply = async (...args) => ({ ...await apply(...args), reconciled: true,
    changes: [agentChange(2, '横梁组件', 'Agent 名称')] });
  const workspace = new SharedDraftController(api);
  await workspace.start();
  workspace.dispatch({ type: 'definition.patch', patch: { name: '用户名称' } });
  await workspace.flush();
  assert.equal(workspace.getSnapshot().document.definition.name, '用户名称');
  assert.equal(workspace.getSnapshot().userPriority, true);
  assert.equal(workspace.getSnapshot().agentChanges.length, 1);
  assert.equal(workspace.getSnapshot().dirty, false);
});

test('其他网页修改不会冒充 Agent，结构删除冲突仍保留本地输入和差异', async () => {
  const { api } = server();
  const get = api.get;
  api.get = async (...args) => ({ ...await get(...args), changes: [{ ...agentChange(2, '横梁组件', '其他网页'), actor: 'user' }] });
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await api.apply('draft-1', 1, { type: 'definition.patch', patch: { name: '其他网页' } });
  await workspace.poll();
  assert.deepEqual(workspace.getSnapshot().agentChanges, []);
  api.apply = async () => { throw Object.assign(new Error('removed'), { code: 'EDIT_TARGET_REMOVED',
    current: { ...await get('draft-1'), changes: [agentChange(3, '其他网页', 'Agent 修改')] } }); };
  workspace.dispatch({ type: 'definition.patch', patch: { name: '用户输入保留' } });
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.equal(workspace.getSnapshot().document.definition.name, '用户输入保留');
  assert.match(workspace.getSnapshot().error, /删除/);
  assert.equal(workspace.getSnapshot().agentChanges.length, 1);
});

test('先前保存成功但 Agent 删除后续排队操作的引用时，保留完整本地投影供备份', async () => {
  const { api, documents } = server();
  const created = await api.create();
  documents.get(created.draftId).assembly.members = [{ id: 'a', name: '零部件', code: 'A', role: '横梁',
    template: { publicationId: 'v1', templateId: 'p1', version: 1, sha256: 'a'.repeat(64) },
    position: [0,0,0], rotation: [0,0,0], parameterValues: {}, interfaces: [{ id: 'face', name: '端面', type: 'plane', tags: [] }] }];
  const gate = deferred();
  let calls = 0;
  api.apply = async () => {
    if (++calls > 1) throw Object.assign(new Error('invalid reference'), { code: 'INVALID_REFERENCE' });
    await gate.promise;
    let remote = componentReducer(documents.get(created.draftId), { type: 'member.remove', id: 'a' });
    remote = componentReducer(remote, { type: 'definition.patch', patch: { name: '用户名称' } });
    documents.set(created.draftId, remote);
    return { ...envelope(created.draftId, structuredClone(remote)), reconciled: true, changes: [agentChange(2, '旧', '新')] };
  };
  const workspace = new SharedDraftController(api);
  await workspace.start(created.draftId);
  workspace.dispatch({ type: 'definition.patch', patch: { name: '用户名称' } });
  workspace.dispatch({ type: 'port.add', port: { id: 'user-port', name: '用户接口', source: { memberId: 'a', interfaceId: 'face' }, tags: [] } });
  assert.equal(workspace.getSnapshot().document.ports[0].id, 'user-port');
  gate.resolve();
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.equal(workspace.getSnapshot().dirty, true);
  assert.equal(workspace.getSnapshot().document.ports[0].id, 'user-port');
  assert.equal(workspace.getSnapshot().document.assembly.members[0].id, 'a');
  assert.equal(workspace.getSnapshot().document.definition.name, '用户名称');
  await workspace.reload();
  assert.deepEqual(workspace.getSnapshot().document.assembly.members, []);
  assert.equal(workspace.getSnapshot().dirty, false);
});


function batchServer() {
  const result = server();
  result.api.applyBatch = async (id, revision, actions) => {
    const current = result.documents.get(id);
    if (current.revision !== revision) throw Object.assign(new Error('conflict'), { code: 'REVISION_CONFLICT' });
    let next = actions.reduce(componentReducer, current);
    if (next !== current) next = { ...next, revision: current.revision + 1 };
    result.documents.set(id, next);
    return envelope(id, structuredClone(next));
  };
  return result;
}

test('批量编辑一次确认只增加一个修订，后续输入继续串行保存', async () => {
  const { api, documents } = batchServer();
  const gate = deferred();
  const applyBatch = api.applyBatch;
  api.applyBatch = async (...args) => { await gate.promise; return applyBatch(...args); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const committed = workspace.commit([
    { type: 'definition.patch', patch: { name: '批量名称' } },
    { type: 'definition.patch', patch: { owner: '负责人' } },
  ]);
  assert.equal(workspace.getSnapshot().document.revision, 2);
  workspace.dispatch({ type: 'definition.patch', patch: { description: '后续输入' } });
  gate.resolve();
  const saved = await committed;
  assert.equal(saved.document.revision, 2);
  await workspace.flush();
  assert.equal(documents.get('draft-1').revision, 3);
  assert.equal(documents.get('draft-1').definition.owner, '负责人');
  assert.equal(documents.get('draft-1').definition.description, '后续输入');
  workspace.dispose();
});

test('业务拒绝整个批次，操作调用方收到失败而后续编辑可继续保存', async () => {
  const { api, documents } = batchServer();
  api.applyBatch = async () => { throw Object.assign(new Error('rejected'), { code: 'ENDPOINT_ALREADY_CONSUMED' }); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const committed = workspace.commit([
    { type: 'definition.patch', patch: { name: '不能留下' } },
    { type: 'definition.patch', patch: { owner: '不能留下' } },
  ]);
  workspace.dispatch({ type: 'definition.patch', patch: { description: '后续编辑' } });
  await assert.rejects(committed, { code: 'ENDPOINT_ALREADY_CONSUMED' });
  await workspace.flush();
  assert.equal(documents.get('draft-1').definition.name, '横梁组件');
  assert.equal(documents.get('draft-1').definition.owner, '');
  assert.equal(documents.get('draft-1').definition.description, '后续编辑');
  workspace.dispose();
});

test('批次网络失败保留本地投影，重试成功后保存完整批次', async () => {
  const { api, documents } = batchServer();
  const applyBatch = api.applyBatch;
  api.applyBatch = async () => { throw new Error('offline'); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await assert.rejects(workspace.commit([
    { type: 'definition.patch', patch: { name: '本地名称' } },
    { type: 'definition.patch', patch: { owner: '本地负责人' } },
  ]), /offline/);
  assert.equal(workspace.getSnapshot().dirty, true);
  assert.equal(workspace.getSnapshot().document.definition.owner, '本地负责人');
  assert.equal(documents.get('draft-1').revision, 1);
  api.applyBatch = applyBatch;
  await workspace.retry();
  assert.equal(documents.get('draft-1').revision, 2);
  assert.equal(documents.get('draft-1').definition.name, '本地名称');
  workspace.dispose();
});

test('释放控制器会拒绝等待中的操作，迟到响应不能重新发布', async () => {
  const { api } = batchServer();
  const gate = deferred();
  const applyBatch = api.applyBatch;
  api.applyBatch = async (...args) => { await gate.promise; return applyBatch(...args); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const committed = workspace.commit([{ type: 'definition.patch', patch: { name: '迟到' } }]);
  workspace.dispose();
  await assert.rejects(committed, /释放/);
  const snapshot = workspace.getSnapshot();
  gate.resolve();
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot(), snapshot);
});


test('非法批次不留下部分投影，拒绝批次引用的后续操作仍可下载恢复', async () => {
  const { api } = batchServer();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await assert.rejects(workspace.commit([
    { type: 'definition.patch', patch: { name: '不可见半批次' } },
    { type: 'member.patch', id: 'missing', patch: { position: [1, 0, 0] } },
  ]));
  assert.equal(workspace.getSnapshot().document.definition.name, '横梁组件');
  assert.equal(workspace.getSnapshot().dirty, false);
  const gate = deferred();
  api.applyBatch = async () => { await gate.promise; throw Object.assign(new Error('duplicate'), { code: 'DUPLICATE_ID' }); };
  const member = { id: 'new', name: 'new', code: 'NEW', role: 'new',
    template: { publicationId: 'p', templateId: 't', version: 1, sha256: 'a'.repeat(64) },
    position: [0, 0, 0], rotation: [0, 0, 0], parameterValues: {}, interfaces: [] };
  const committed = workspace.commit([{ type: 'member.add', member }]);
  workspace.dispatch({ type: 'member.patch', id: 'new', patch: { position: [20, 0, 0] } });
  gate.resolve();
  await assert.rejects(committed, { code: 'DUPLICATE_ID' });
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.deepEqual(workspace.getSnapshot().document.assembly.members[0].position, [20, 0, 0]);
  workspace.dispose();
});


test('模型快照依赖被拒绝的前序编辑时不能重新保存该编辑', async () => {
  const { api, documents } = batchServer();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const gate = deferred();
  api.applyBatch = async () => { await gate.promise; throw Object.assign(new Error('duplicate'), { code: 'DUPLICATE_ID' }); };
  const member = { id: 'new', name: 'new', code: 'NEW', role: 'new',
    template: { publicationId: 'p', templateId: 't', version: 1, sha256: 'a'.repeat(64) },
    position: [0, 0, 0], rotation: [0, 0, 0], parameterValues: {}, interfaces: [] };
  const addition = workspace.commit([{ type: 'member.add', member }]);
  const local = workspace.getSnapshot().document;
  const model = structuredClone(Object.fromEntries(['assembly', 'ports', 'bindings', 'patterns', 'slots', 'braceGenerationRules'].map(key => [key, local[key]])));
  model.assembly.members[0].position = [20, 0, 0];
  const transform = workspace.commit([{ type: 'model.restore', model }]);
  const rejectedAddition = assert.rejects(addition);
  const rejectedTransform = assert.rejects(transform);
  gate.resolve();
  await Promise.all([rejectedAddition, rejectedTransform]);
  await assert.rejects(workspace.flush());
  assert.equal(documents.get('draft-1').assembly.members.length, 0);
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.deepEqual(workspace.getSnapshot().document.assembly.members[0].position, [20, 0, 0]);
  workspace.dispose();
});

test('网络失败的操作重试确认只调用一次持久化回调', async () => {
  const { api } = batchServer();
  const applyBatch = api.applyBatch;
  api.applyBatch = async () => { throw new Error('offline'); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const revisions = [];
  await assert.rejects(workspace.commit([{ type: 'definition.patch', patch: { name: '重试后可撤销' } }], saved => revisions.push(saved.document.revision)));
  assert.deepEqual(revisions, []);
  api.applyBatch = applyBatch;
  await workspace.retry();
  await workspace.flush();
  assert.deepEqual(revisions, [2]);
  workspace.dispose();
});


test('未携带业务错误码的网关故障仍保留批次，恢复后可以重试', async () => {
  const { api, documents } = batchServer();
  const applyBatch = api.applyBatch;
  api.applyBatch = async () => { throw Object.assign(new Error('gateway unavailable'), { status: 503, code: 'INVALID_REQUEST' }); };
  const workspace = new SharedDraftController(api);
  await workspace.start();
  await assert.rejects(workspace.commit([{ type: 'definition.patch', patch: { name: '不能丢失' } }]));
  assert.equal(workspace.getSnapshot().dirty, true);
  assert.equal(workspace.getSnapshot().document.definition.name, '不能丢失');
  api.applyBatch = applyBatch;
  await workspace.retry();
  assert.equal(documents.get('draft-1').definition.name, '不能丢失');
  workspace.dispose();
});


test('服务端 JSON 字段顺序改变不会使连续模型编辑冲突', async () => {
  const { api } = batchServer();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const gate = deferred();
  const apply = api.apply;
  api.apply = async (...args) => {
    await gate.promise;
    const saved = await apply(...args);
    saved.document.assembly = Object.fromEntries(Object.entries(saved.document.assembly).reverse());
    return saved;
  };
  workspace.dispatch({ type: 'definition.patch', patch: { name: '前序编辑' } });
  const local = workspace.getSnapshot().document;
  const model = structuredClone(Object.fromEntries(['assembly', 'ports', 'bindings', 'patterns', 'slots', 'braceGenerationRules'].map(key => [key, local[key]])));
  const committed = workspace.commit([{ type: 'model.restore', model }]);
  gate.resolve();
  await committed;
  await workspace.flush();
  assert.equal(workspace.getSnapshot().status, 'ready');
  workspace.dispose();
});


test('被拒绝的新增成员使后续槽位接口选择保留为冲突输入', async () => {
  const { api } = batchServer();
  const created = await api.create();
  const workspace = new SharedDraftController(api);
  await workspace.start(created.draftId);
  workspace.dispatch({ type: 'slot.add', slot: { id: 'slot', name: '槽位', required: false, baseInterface: null, memberId: null, interfaceId: null } });
  await workspace.flush();
  const gate = deferred();
  api.applyBatch = async () => { await gate.promise; throw Object.assign(new Error('duplicate'), { code: 'DUPLICATE_ID' }); };
  const member = { id: 'new', name: 'new', code: 'NEW', role: 'new',
    template: { publicationId: 'p', templateId: 't', version: 1, sha256: 'a'.repeat(64) },
    position: [0, 0, 0], rotation: [0, 0, 0], parameterValues: {}, interfaces: [{id:'face',name:'face',type:'plane',tags:[]}] };
  const committed = workspace.commit([{ type: 'member.add', member }]);
  workspace.dispatch({ type: 'slot.patch', id: 'slot', patch: { baseInterface: { memberId: 'new', interfaceId: 'face' } } });
  const rejection = assert.rejects(committed);
  gate.resolve();
  await rejection;
  await assert.rejects(workspace.flush());
  assert.equal(workspace.getSnapshot().status, 'conflict');
  assert.equal(workspace.getSnapshot().document.slots[0].baseInterface.memberId, 'new');
  workspace.dispose();
});


test('附件完成只合并到来源草稿的最新清单，迟到上传不写入另一草稿', async () => {
  const { api } = batchServer();
  const workspace = new SharedDraftController(api);
  await workspace.start();
  const file=id=>({id,fileName:id+'.txt',mediaType:'text/plain',size:3,sha256:'a'.repeat(64),dataUrl:null});
  assert.equal(workspace.appendEvidence('draft-1',[file('a')]),true);
  assert.equal(workspace.appendEvidence('draft-1',[file('b')]),true);
  await workspace.flush();
  assert.deepEqual(workspace.getSnapshot().document.definition.evidenceFiles.map(x=>x.id),['a','b']);
  const second=await api.create();
  await workspace.select(second.draftId);
  assert.equal(workspace.appendEvidence('draft-1',[file('late')]),false);
  assert.deepEqual(workspace.getSnapshot().document.definition.evidenceFiles,[]);
  workspace.dispose();
});
