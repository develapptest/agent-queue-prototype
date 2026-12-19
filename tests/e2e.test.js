const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const dataFile = path.join(os.tmpdir(), `aq-e2e-${Date.now()}.json`);
const env = { ...process.env, PORT: '8799', AGENT_QUEUE_TOKEN: 'e2e-token', DATA_FILE: dataFile, QUEUE_URL: 'http://localhost:8799' };
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer e2e-token' };

async function main() {
  const server = spawn('node', ['src/server.js'], { env, cwd: path.join(__dirname, '..') });
  try {
    await new Promise((r) => setTimeout(r, 600));

    // 보드 화면 응답
    const board = await fetch('http://localhost:8799/');
    assert.equal(board.status, 200);
    assert.ok((await board.text()).includes('멀티 에이전트 작업 보드'));

    // 프로젝트 분해: 목표 1개 -> 작업 3개
    const proj = await fetch('http://localhost:8799/api/projects', {
      method: 'POST', headers: H, body: JSON.stringify({ goal: '경쟁사 조사 보고서', by: 'user' }),
    }).then((r) => r.json());
    assert.equal(proj.tasks.length, 3);
    assert.ok(proj.tasks.every((t) => t.status === 'queued' && t.assignee === 'muse'));

    // 피클 승인 작업 추가
    const pickle = await fetch('http://localhost:8799/api/tasks', {
      method: 'POST', headers: H,
      body: JSON.stringify({ type: 'pickle_call', title: '식당 예약 전화', requiresApproval: true }),
    }).then((r) => r.json());
    assert.equal(pickle.status, 'approval_required');

    // 워커 실행: 뮤즈 작업 3개 처리, 피클 작업은 승인 전이라 건드리지 않음
    const worker = spawn('node', ['src/worker.js'], { env, cwd: path.join(__dirname, '..') });
    const out = await new Promise((resolve) => {
      let s = '';
      worker.stdout.on('data', (d) => { s += d; });
      worker.on('close', () => resolve(s));
    });
    assert.ok(out.includes('worker finished: 3 tasks'), out);

    // 최종 상태 검증
    const { tasks } = await fetch('http://localhost:8799/api/tasks', { headers: H }).then((r) => r.json());
    const museTasks = tasks.filter((t) => t.assignee === 'muse');
    assert.ok(museTasks.every((t) => t.status === 'done' && t.result));
    assert.equal(tasks.find((t) => t.id === pickle.id).status, 'approval_required');

    console.log('e2e passed: project decomposed, 3 tasks executed+reviewed, approval gate held');
  } finally {
    server.kill();
    fs.rmSync(dataFile, { force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
