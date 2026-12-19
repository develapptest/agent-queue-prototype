const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_FILE = path.join(os.tmpdir(), `aq-test-${Date.now()}.json`);
process.env.AGENT_QUEUE_TOKEN = 'test-token';
const { server } = require('../src/server');

async function main() {
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' };
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: H, body: JSON.stringify(body) });
    return { code: r.status, body: await r.json() };
  };

  // 인증 실패
  const noAuth = await fetch(base + '/api/tasks');
  assert.equal(noAuth.status, 401);

  // 허용되지 않은 작업 종류 거부
  const bad = await post('/api/tasks', { type: 'shell', title: 'x' });
  assert.equal(bad.code, 400);

  // 승인 필요 작업은 approval_required로 시작하고 take 대상이 아님
  const a = await post('/api/tasks', { type: 'pickle_call', title: '식당 예약 전화', requiresApproval: true });
  assert.equal(a.body.status, 'approval_required');
  assert.equal(a.body.assignee, 'pickle');
  const t0 = await post('/api/take', { assignee: 'pickle' });
  assert.equal(t0.body.task, null);

  // 승인 후 take 가능
  const ap = await post(`/api/tasks/${a.body.id}/approve`, { by: 'user' });
  assert.equal(ap.body.status, 'queued');
  const t1 = await post('/api/take', { assignee: 'pickle' });
  assert.equal(t1.body.task.id, a.body.id);
  assert.equal(t1.body.task.status, 'claimed');

  // 결과 제출 -> 검토 -> 완료
  const rep = await post(`/api/tasks/${a.body.id}/reply`, { result: '예약 완료', needsReview: true, by: 'pickle' });
  assert.equal(rep.body.status, 'review');
  const done = await post(`/api/tasks/${a.body.id}/status`, { status: 'done', by: 'muse' });
  assert.equal(done.body.status, 'done');

  // 잘못된 전이 거부
  const badMove = await post(`/api/tasks/${a.body.id}/status`, { status: 'queued' });
  assert.equal(badMove.code, 409);

  // 뮤즈 작업 기본 담당
  const r = await post('/api/tasks', { type: 'research', title: '경쟁사 조사' });
  assert.equal(r.body.assignee, 'muse');

  server.close();
  fs.rmSync(process.env.DATA_FILE, { force: true });
  console.log('all smoke tests passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
