// 폴링 워커: 큐에서 작업을 인수해 실행하고 검토까지 마친다.
// 실제 운영에서는 뮤즈 예약 작업이 이 역할을 맡고, 이 파일은 동작 검증용 실행기다.
const BASE = process.env.QUEUE_URL || 'http://localhost:8787';
const TOKEN = process.env.AGENT_QUEUE_TOKEN || 'dev-token-change-me';
const ASSIGNEE = process.env.ASSIGNEE || 'muse';

async function api(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}

function execute(task) {
  // 검증용 실행기: 실제 에이전트 대신 구조화된 산출물을 만든다.
  return `[${task.type}] ${task.title}\n지시: ${task.instructions}\n결과: 작업이 실행되어 산출물이 생성되었습니다.`;
}
function review(task, result) {
  return result.includes('산출물') && result.length > 20;
}

async function runOnce() {
  const { task } = await api('/api/take', { assignee: ASSIGNEE, by: ASSIGNEE });
  if (!task) return null;
  await api(`/api/tasks/${task.id}/status`, { status: 'running', by: ASSIGNEE });
  const result = execute(task);
  await api(`/api/tasks/${task.id}/reply`, { result, needsReview: true, by: ASSIGNEE });
  const ok = review(task, result);
  await api(`/api/tasks/${task.id}/status`, { status: ok ? 'done' : 'queued', by: 'reviewer' });
  return { id: task.id, title: task.title, ok };
}

if (require.main === module) {
  (async () => {
    let done = 0;
    for (;;) {
      const r = await runOnce();
      if (!r) break;
      console.log('processed', r.title, r.ok ? 'done' : 'requeued');
      done += 1;
    }
    console.log(`worker finished: ${done} tasks`);
  })();
}
module.exports = { runOnce, execute, review };
