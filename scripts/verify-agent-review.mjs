// Isolated end-to-end check: real MCP, REST, SQLite and production GUI.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';

const folder = await mkdtemp(join(tmpdir(), 'component-agent-review-'));
const listener = net.createServer();
await new Promise(r => listener.listen(0, '127.0.0.1', r));
const port = listener.address().port;
await new Promise(r => listener.close(r));
const base = `http://127.0.0.1:${port}`;
let output = '';
const service = spawn(resolve('.venv/Scripts/python.exe'), ['-m', 'uvicorn', 'backend.app.main:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'error'], {
  cwd: process.cwd(), windowsHide: true,
  env: { ...process.env, COMPONENT_DRAFT_DB: join(folder, 'drafts.sqlite3'), COMPONENT_MCP_TOKEN: '', COMPONENT_PUBLIC_BASE_URL: base,
    RUIWARE_PUBLIC_API_KEY: '', RUIWARE_MINIO_ENDPOINT: '', RUIWARE_MINIO_ACCESS_KEY: '', RUIWARE_MINIO_SECRET_KEY: '' },
});
service.stderr.on('data', data => { output = (output + data).slice(-5000); });
service.stdout.on('data', () => {});
let browser;
const read = async id => (await fetch(`${base}/api/component-drafts/${id}`)).json();
const call = async (name, args) => {
  const response = await fetch(base+'/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.ok(!payload.result.isError, JSON.stringify(payload));
  return payload.result.structuredContent;
};
try {
  let ready = false;
  for (let i=0; i<100; i++) {
    try { if ((await fetch(base+'/api/health')).ok) { ready = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(ready, output);
  const draft = await call('component_create_draft', { name: '审阅测试原名称' });
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true, args: ['--use-angle=swiftshader', '--enable-webgl', '--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/?draft=${draft.draftId}`);
  const name = page.getByLabel('组件名称', { exact: true });
  await name.waitFor();
  assert.equal(await name.inputValue(), '审阅测试原名称');
  const suggestion = await call('component_update_definition', { draftId: draft.draftId, expectedRevision: 1, patch: { name: 'Agent 建议名称' } });
  assert.equal(suggestion.document.revision, 1);
  const panel = page.getByRole('region', { name: 'Agent 修改差异' });
  await panel.getByRole('button', { name: '接受建议' }).waitFor();
  assert.equal(await name.inputValue(), '审阅测试原名称');
  assert.ok((await panel.textContent()).includes('Agent 建议名称'));
  await panel.getByRole('button', { name: '接受建议' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('label')].some(l => l.textContent === '组件名称' && l.querySelector('input')?.value === 'Agent 建议名称'));
  const description = page.getByLabel('项目负责人', { exact: true });
  const userSaved = page.waitForResponse(response => response.url().endsWith('/actions') && response.request().method() === 'POST' && response.status() === 200);
  await description.fill('用户后续负责人');
  assert.equal((await (await userSaved).json()).document.revision, 3);
  await panel.getByRole('button', { name: '撤销这次修改' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('label')].some(l => l.textContent === '组件名称' && l.querySelector('input')?.value === '审阅测试原名称'));
  assert.equal(await description.inputValue(), '用户后续负责人');
  let saved = await read(draft.draftId);
  assert.equal(saved.document.revision, 4);
  assert.equal(saved.agentHistory[0].undoneRevision, 4);
  await call('component_update_definition', { draftId: draft.draftId, expectedRevision: 4, patch: { name: '应拒绝的建议' } });
  await panel.getByRole('button', { name: '拒绝建议' }).waitFor();
  await panel.getByRole('button', { name: '拒绝建议' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].some(b => b.textContent === '拒绝建议'));
  saved = await read(draft.draftId);
  assert.equal(saved.document.revision, 4);
  assert.equal(saved.document.definition.name, '审阅测试原名称');
  await call('component_update_definition', { draftId: draft.draftId, expectedRevision: 4, patch: { name: '发生冲突的建议' } });
  await panel.getByRole('button', { name: '接受建议' }).waitFor();
  const nameSaved = page.waitForResponse(response => response.url().endsWith('/actions') && response.request().method() === 'POST' && response.status() === 200);
  await name.fill('用户最终名称');
  assert.equal((await (await nameSaved).json()).document.revision, 5);
  await panel.getByRole('button', { name: '接受建议' }).click();
  await panel.getByRole('alert').waitFor();
  assert.ok((await panel.getByRole('alert').textContent()).includes('名称'));
  assert.equal(await name.inputValue(), '用户最终名称');
  await page.reload();
  await panel.getByRole('button', { name: '拒绝建议' }).waitFor();
  assert.equal(await name.inputValue(), '用户最终名称');
  await page.screenshot({ path: '.runtime/agent-review-verified.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: GUI accepts/rejects MCP suggestions, selective undo preserves later edits, overlapping edits conflict, pending reviews survive reload; no page errors.');
} catch (error) {
  if (browser) for (const context of browser.contexts()) for (const page of context.pages()) {
    await page.screenshot({ path: '.runtime/agent-review-failure.png', fullPage: true });
    console.error((await page.locator('body').innerText()).slice(-3500));
  }
  console.error(output);
  throw error;
} finally {
  await browser?.close();
  service.kill();
  if (service.exitCode === null) await new Promise(r => service.on('close', r));
  // The folder was created by this test below the OS temporary directory.
  await rm(folder, { recursive: true, force: true });
}
