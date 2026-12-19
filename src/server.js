const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = process.env.PORT || 8787;
const TOKEN = process.env.AGENT_QUEUE_TOKEN || 'dev-token-change-me';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data.json');

const TASK_TYPES = ['research', 'document', 'code', 'pickle_call', 'pickle_web'];
const STATUSES = ['approval_required', 'queued', 'claimed', 'running', 'review', 'done', 'failed'];
const TRANSITIONS = {
  approval_required: ['queued', 'failed'],
  queued: ['claimed', 'failed'],
  claimed: ['running', 'failed'],
  running: ['review', 'done', 'failed'],
  review: ['done', 'queued', 'failed'],
  done: [],
  failed: ['queued'],
};

function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { tasks: [] }; }
}
function save(db) { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); }
let db = load();

function send(res, code, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json',
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
  res.end(text);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}
function authed(req) { return req.headers.authorization === `Bearer ${TOKEN}`; }
function log(task, event, by) { task.log.push({ at: new Date().toISOString(), event, by: by || 'system' }); }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/' && req.method === 'GET') {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'board.html'), 'utf8'));
  }
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (!p.startsWith('/api/')) return send(res, 404, { error: 'not found' });
  if (!authed(req)) return send(res, 401, { error: 'unauthorized' });

  // 실시간 채팅: 무료 티어 모델 키가 있으면 직접 호출, 없으면 큐 접수 응답
  if (p === '/api/chat' && req.method === 'POST') {
    const b = await readBody(req);
    const key = process.env.GEMINI_API_KEY;
    if (!key) return send(res, 200, { reply: '접수했어요. 무료 티어 모델 키가 연결되면 실시간으로 답하고, 지금은 에이전트 논의 후 결과를 알려드릴게요.' });
    try {
      const call = async (prompt) => { const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=${process.env.GEMINI_API_KEY}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig:{maxOutputTokens:2048} }) }); const j = await r.json(); const text = j.candidates?.[0]?.content?.parts?.map((x) => x.text).join(''); if (text) return text; const msg = j.error?.message || ''; if (/quota|RESOURCE_EXHAUSTED/i.test(msg)) return '__QUOTA__'; return '__ERROR__'; };
      const q = ('이전 대화:\n' + (b.history||[]).map(h=>h.text).join('\n').slice(-3000) + '\n현재 요청: ' + String(b.text || '')).slice(-4000);
      // stream:true면 에이전트 턴이 끝나는 즉시 한 줄씩(NDJSON) 흘려보내
      // 클라이언트가 말풍선을 차례로 띄울 수 있게 한다.
      const stream = b.stream === true;
      if (stream) {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Cache-Control': 'no-cache' });
      }
      const emit = (agent, text) => { if (stream) res.write(JSON.stringify({ agent, text }) + '\n'); };
      // 쿼터 절약: 메시지당 모델 호출 1회로 세 역할을 모두 생성하고 마커로 분리한다.
      const all = await call('세 에이전트가 논의합니다. 아래 형식 그대로, 마커를 정확히 지켜 한국어로 간결히 답하세요.\n[실행자]\n목표에 대한 실행안\n[반론자]\n실행안의 약점과 리스크\n[판정자]\n실행안과 반론을 본 최종 결론\n\n목표: ' + q);
      if (all === '__QUOTA__' || all === '__ERROR__') { const text = all === '__QUOTA__' ? '무료 모델의 오늘 사용 한도가 소진됐어요. 한도가 초기화되는 오후 5시쯤 다시 시도해 주세요. 급한 논의는 이 채팅(Muse)에 남겨 주시면 바로 이어받을게요.' : '모델 호출에 실패했어요. 잠시 후 다시 시도해 주세요.'; emit('시스템', text); if (stream) return res.end(); return send(res, 200, { reply: text, turns: [{ agent: '시스템', text }] }); }
      const part = (name, next) => { const m = all.match(new RegExp('\\[' + name + '\\]([\\s\\S]*?)(?=\\[' + next + '\\]|$)')); return m ? m[1].trim() : ''; };
      const a = part('실행자', '반론자') || all;
      const c = part('반론자', '판정자');
      const d = part('판정자', '실행자') || a;
      emit('실행자', a);
      if (c) emit('반론자', c);
      emit('판정자', d);
      if (stream) return res.end();
      send(res, 200, { reply: d, turns: [{agent:'실행자',text:a},{agent:'반론자',text:c},{agent:'판정자',text:d}] });
    } catch {
      if (res.headersSent) { res.write(JSON.stringify({ agent: '시스템', text: '모델 호출에 실패했어요. 큐로 접수해 논의 후 알려드릴게요.' }) + '\n'); return res.end(); }
      return send(res, 200, { reply: '모델 호출에 실패했어요. 큐로 접수해 논의 후 알려드릴게요.' });
    }
  }

  // 작업 등록
  if (p === '/api/tasks' && req.method === 'POST') {
    const b = await readBody(req);
    if (!TASK_TYPES.includes(b.type)) return send(res, 400, { error: `type must be one of ${TASK_TYPES.join(', ')}` });
    if (!b.title || typeof b.title !== 'string') return send(res, 400, { error: 'title required' });
    const task = {
      id: crypto.randomUUID(),
      type: b.type,
      title: b.title.slice(0, 200),
      instructions: String(b.instructions || '').slice(0, 4000),
      assignee: b.assignee || (b.type.startsWith('pickle') ? 'pickle' : 'muse'),
      status: b.requiresApproval ? 'approval_required' : 'queued',
      result: null,
      log: [],
      createdAt: new Date().toISOString(),
    };
    log(task, 'created', b.by);
    db.tasks.push(task); save(db);
    return send(res, 201, task);
  }

  // 프로젝트 목표를 작업 카드로 분해
  if (p === '/api/projects' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b.goal) return send(res, 400, { error: 'goal required' });
    const projectId = crypto.randomUUID();
    const plan = [
      { type: 'research', title: `조사: ${b.goal}` },
      { type: 'document', title: `문서 작성: ${b.goal}` },
      { type: 'research', title: `검토: ${b.goal}` },
    ];
    const tasks = plan.map((step) => {
      const task = {
        id: crypto.randomUUID(), projectId, type: step.type,
        title: step.title.slice(0, 200), instructions: String(b.goal).slice(0, 4000),
        assignee: 'muse', status: b.requiresApproval ? 'approval_required' : 'queued',
        result: null, log: [], createdAt: new Date().toISOString(),
      };
      log(task, 'created', b.by);
      db.tasks.push(task);
      return task;
    });
    save(db);
    return send(res, 201, { projectId, tasks });
  }

  // 목록 / peek
  if (p === '/api/tasks' && req.method === 'GET') {
    const status = url.searchParams.get('status');
    const assignee = url.searchParams.get('assignee');
    let tasks = db.tasks;
    if (status) tasks = tasks.filter((t) => t.status === status);
    if (assignee) tasks = tasks.filter((t) => t.assignee === assignee);
    return send(res, 200, { tasks });
  }

  // 인수 (take): 가장 오래된 queued 작업을 claimed로
  if (p === '/api/take' && req.method === 'POST') {
    const b = await readBody(req);
    const task = db.tasks.find((t) => t.status === 'queued' && (!b.assignee || t.assignee === b.assignee));
    if (!task) return send(res, 200, { task: null });
    task.status = 'claimed';
    log(task, 'claimed', b.by || task.assignee);
    save(db);
    return send(res, 200, { task });
  }

  const m = p.match(/^\/api\/tasks\/([\w-]+)\/(approve|status|reply|comment|discuss)$/);
  if (m && req.method === 'POST') {
    const task = db.tasks.find((t) => t.id === m[1]);
    if (!task) return send(res, 404, { error: 'task not found' });
    const b = await readBody(req);
    if (m[2] === 'approve') {
      if (task.status !== 'approval_required') return send(res, 409, { error: 'not awaiting approval' });
      task.status = 'queued'; log(task, 'approved', b.by);
    } else if (m[2] === 'status') {
      if (!STATUSES.includes(b.status)) return send(res, 400, { error: 'invalid status' });
      if (!TRANSITIONS[task.status].includes(b.status)) {
        return send(res, 409, { error: `cannot move ${task.status} -> ${b.status}` });
      }
      task.status = b.status; log(task, `status:${b.status}`, b.by);
    } else if (m[2] === 'reply') {
      if (!['claimed', 'running', 'review'].includes(task.status)) {
        return send(res, 409, { error: `cannot reply in status ${task.status}` });
      }
      task.result = String(b.result || '').slice(0, 20000);
      if (b.discussion) task.discussion = String(b.discussion).slice(0, 20000);
      task.status = b.needsReview ? 'review' : 'done';
      log(task, 'reply', b.by);
    } else if (m[2] === 'comment') {
      task.comments = task.comments || [];
      task.comments.push({ by: b.by || 'user', text: String(b.text || '').slice(0, 2000), at: new Date().toISOString() });
      log(task, 'comment', b.by || 'user');
    } else if (m[2] === 'discuss') {
      task.discussion = String(b.discussion || '').slice(0, 20000);
      task.status = 'review';
      log(task, 'discussion_open', b.by);
    }
    save(db);
    return send(res, 200, task);
  }

  return send(res, 404, { error: 'not found' });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`agent-queue listening on http://localhost:${PORT}`));
}
module.exports = { server, TASK_TYPES, STATUSES, TRANSITIONS };
