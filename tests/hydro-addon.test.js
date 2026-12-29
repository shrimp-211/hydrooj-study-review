'use strict';

const { test, mock, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class ObjectId {
  constructor(hex) { this.hex = hex.toLowerCase(); }
  static createFromTime(t) { return new ObjectId(t.toString(16).padStart(8, '0') + '0'.repeat(16)); }
  getTimestamp() { return new Date(parseInt(this.hex.slice(0, 8), 16) * 1000); }
  toString() { return this.hex; }
}
class ValidationError extends Error {}
class PermissionError extends Error {}
class UserNotFoundError extends Error {}
const domainId = 'test-class';
const student = { _id: 91234, uname: 'student-name' };
const tid = 'abcdef123456789012345678';
const perms = ['VIEW_PROBLEM', 'VIEW_RECORD', 'READ_RECORD_CODE', 'VIEW_CONTEST', 'VIEW_HOMEWORK',
  'VIEW_HIDDEN_HOMEWORK', 'VIEW_HIDDEN_CONTEST', 'VIEW_PROBLEM_HIDDEN'];
const problems = {
  1: { domainId, docId: 1, pid: 'P1', title: '可见' },
  2: { domainId, docId: 2, pid: 'P2', title: '不可见', hidden: true },
  3: { domainId, docId: 3, pid: 'P3', title: '可见的另一题', tag: ['排序'] },
};
let task, records, requests, groups, permissions;
const hydro = {
  ObjectId, PermissionError, ValidationError, UserNotFoundError,
  PERM: Object.fromEntries(perms.map(p => ['PERM_' + p, p])),
  STATUS: { STATUS_ACCEPTED: 1, STATUS_WRONG_ANSWER: 2, STATUS_COMPILE_ERROR: 7 },
  Handler: class {
    checkPerm(p) { if (!this.user.hasPerm(p)) throw new PermissionError(p); }
  },
  ContestModel: {
    get: async () => task, isDone: t => t.done, isLocked: t => t.locked,
    canShowScoreboard: t => !t.hiddenBoard, canShowRecord: t => !t.hiddenRecords,
    applyProjection: (t, r) => ({ ...r, score: undefined }),
  },
  UserModel: {
    getById: async (d, id) => id === student._id ? student : null,
    getByUname: async (d, name) => name === student.uname ? student : null,
    listGroup: async () => groups,
  },
  ProblemModel: {
    canViewBy: p => !p.hidden, getList: async () => problems,
    getStatements: async (p, follow) => {
      assert.equal(follow, false);
      return [{ lang: 'zh', name: 'zh.md', content: '输出从 1 到 n 的和。' }];
    },
    get: async (d, id) => Object.values(problems).find(p => p.pid === id || String(p.docId) === id),
  },
  RecordModel: {
    getMulti(domain, query, options) {
      const request = { domain, query, options };
      requests.push(request);
      return {
        sort(key, dir) { request.dir = dir; return this; },
        limit(n) { request.limit = n; return this; },
        project(fields) { request.fields = fields; return this; },
        async toArray() {
          const b = query._id || {};
          const rows = records.filter(r => {
            if (query.pid && query.pid !== r.pid) return false;
            if (b.$in && !b.$in.some(id => String(id) === String(r._id))) return false;
            if (b.$lt && r._id >= b.$lt) return false;
            if (b.$lte && r._id > b.$lte) return false;
            if (b.$gt && r._id <= b.$gt) return false;
            return !b.$gte || r._id >= b.$gte;
          });
          const page = (request.dir === 1 ? rows : rows.reverse()).slice(0, request.limit);
          return page.map(r => Object.fromEntries(Object.keys(request.fields).map(k => [k, r[k]])));
        },
      };
    },
  },
};

// Load the actual addon without installing a second copy of Hydro.
const original = Module._load;
const loader = mock.method(Module, '_load', function (id, ...args) {
  return id === 'hydrooj' ? hydro : original.call(this, id, ...args);
});
let Handler, navigation, parseQuery;
process.env.HYDRO_STUDY_REVIEW_DOMAIN = domainId;
try {
  require('../index').apply({
    Route(name, path, Type) { Handler = Type; },
    injectUI(node, name, config, check) { navigation = check; },
  });
  ({ parseQuery } = require('../query'));
} finally {
  loader.mock.restore();
}

function record(n, extra = {}) {
  return {
    _id: new ObjectId('69569a00' + n.toString(16).padStart(16, '0')), domainId, uid: student._id,
    pid: 1, score: 100, lang: 'cpp', status: 1, code: 'int secret;', ...extra,
  };
}

function handler(args, domain = domainId) {
  const headers = {};
  return Object.assign(new Handler(), {
    domain: { _id: domain }, args: { student: student.uname, domainId: domain, ...args },
    response: { headers, addHeader(k, v) { headers[k] = v; } },
    user: { _id: 99, hasPerm: p => permissions.has(p), own: () => false },
  });
}

async function request(args = {}) {
  const h = handler(Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])));
  await h.get();
  return h.response;
}

beforeEach(() => {
  requests = [];
  records = [];
  groups = [];
  permissions = new Set(perms.slice(0, 5));
  task = { rule: 'acm', done: true, docId: new ObjectId(tid), title: '比赛' };
});

test('navigation, HTML and exports require a matching domain and all three permissions', async () => {
  assert.equal(navigation(handler()), true);
  for (const h of [handler({}, 'other'), handler({ domainId: 'other' })]) {
    assert.equal(navigation(h), false);
    await assert.rejects(h.get(), PermissionError);
  }
  for (const p of perms.slice(0, 3)) {
    permissions.delete(p);
    assert.equal(navigation(handler()), false);
    await assert.rejects(request(), PermissionError);
    await assert.rejects(request({ format: 'txt' }), PermissionError);
    permissions.add(p);
  }
  assert.equal(requests.length, 0);
});

test('rejected scopes cannot reach record lookups', async () => {
  for (const patch of [{ locked: true }, { done: false }, { allowTeam: true }, { hiddenBoard: true }, { hiddenRecords: true }]) {
    const saved = task;
    task = { ...task, ...patch };
    await assert.rejects(request({ tid }), PermissionError);
    task = saved;
  }
  permissions.delete('VIEW_CONTEST');
  await assert.rejects(request({ tid }), PermissionError);
  assert.equal(requests.length, 0);
});

test('contest and homework group overrides are independent and assigned teachers can read', async () => {
  task.assign = ['group'];
  permissions.add('VIEW_HIDDEN_HOMEWORK');
  await assert.rejects(request({ tid }), PermissionError);
  task.rule = 'homework';
  records = [record(1, { contest: task.docId })];
  const { body } = await request({ tid: tid.toUpperCase() });
  assert.equal(body.report.groups[0].rows[0].score, '—');
  assert.equal(String(requests[0].query.contest), tid);
  permissions.delete('VIEW_HIDDEN_HOMEWORK');
  permissions.add('VIEW_HIDDEN_CONTEST');
  await assert.rejects(request({ tid, format: 'txt' }), PermissionError);
  groups = [{ name: 'group' }];
  assert.equal((await request({ tid })).body.report.total, 1);
});

test('invalid dates, cursors, pseudo-contests, mixed parameters and unsafe UIDs fail early', () => {
  for (const args of [
    { from: '2026-02-29' }, { to: '2026-13-01' }, { from: '2026-03-01', to: '2026-02-28' },
    { before: 'not an id' }, { before: tid, after: tid }, { tid: '0'.repeat(23) + '1' },
    { student: '0' }, { student: '999999999999999999' }, { student: ['1', '2'] }, { pid: {} },
    { size: '101' }, { span: tid + '-' + tid }, { format: 'txt', span: tid + '-x' }, { format: 'csv' },
  ]) assert.throws(() => parseQuery(args), ValidationError);
});

test('calendar days use UTC+8 with inclusive start and exclusive next midnight', () => {
  const { bounds } = parseQuery({ from: '2024-02-29', to: '2024-02-29' });
  assert.equal(bounds.$gte.getTimestamp().toISOString(), '2024-02-28T16:00:00.000Z');
  assert.equal(bounds.$lt.getTimestamp().toISOString(), '2024-02-29T16:00:00.000Z');
  const high = 'f'.repeat(24);
  assert.equal(String(parseQuery({ to: '2024-02-29', before: high }).bounds.$lt), String(bounds.$lt));
});

test('hidden problems never have source requested, and unrelated records are excluded', async () => {
  records = [record(1, { pid: 2 }), record(2, { domainId: 'other' }), record(3, { uid: 99 }),
    record(4, { contest: task.docId }), record(5)];
  const { body, headers } = await request();
  assert.equal(body.report.total, 1);
  assert.match(headers['Cache-Control'], /no-store/);
  assert.deepEqual(requests[0].fields, { _id: 1, pid: 1 });
  assert.equal(requests[1].query._id.$in.includes(records[0]._id), false);
  for (const { domain, query } of requests) {
    assert.equal(domain, domainId);
    assert.equal(query.uid, student._id);
    assert.equal(query.contest, null);
    assert.deepEqual(query.hackTarget, { $exists: false });
  }
  assert.doesNotMatch(JSON.stringify(body), /secret|不可见/);
  assert.equal((await request({ pid: 'P2' })).body.report.total, 0);
  assert.equal(requests.length, 2);
});

test('same-second pagination round trips and exported pages resist new submissions', async () => {
  records = Array.from({ length: 55 }, (_, i) => record(i));
  const first = (await request({ pid: 'P1', from: '2026-01-02', to: '2026-01-02' })).body;
  assert.equal(requests[0].limit, 26);
  assert.equal(requests[1].query._id.$in.length, 25);
  const middle = (await request(first.older)).body;
  const last = (await request(middle.older)).body;
  assert.deepEqual([first, middle, last].map(p => p.report.total), [25, 25, 5]);
  assert.equal(last.older, undefined);
  assert.deepEqual((await request(last.newer)).body.report, middle.report);
  assert.equal(middle.download.pid, 'P1');
  const ids = [first, middle, last].flatMap(p => p.report.groups[0].rows.map(r => r.id));
  assert.equal(new Set(ids).size, 55);
  const original = await request(first.download);
  records.push(record(56, { status: 2 }));
  const txt = await request(first.download);
  assert.equal(txt.body, original.body);
  assert.match(txt.body, /^\ufeff学情复盘/);
  assert.doesNotMatch(txt.body, /student-name|91234|secret|WA/);
  assert.match(txt.type, /text\/plain/);
});

test('an entirely hidden page still offers the next cursor, with no detail query', async () => {
  records = Array.from({ length: 26 }, (_, i) => record(i, { pid: i ? 2 : 1 }));
  const { body } = await request();
  assert.equal(body.report.total, 0);
  assert.equal(body.download, undefined);
  assert.equal(requests.length, 1);
  assert.equal((await request(body.older)).body.report.total, 1);
});

test('overview groups across pages, ignores hidden rows and uses no source or test data', async () => {
  records = [record(0, { status: 2 }), ...Array.from({ length: 28 }, (_, i) => record(i + 1, { pid: 3 })),
    record(29), record(30, { pid: 2 }), record(31, { domainId: 'other' }),
    record(32, { uid: 7 }), record(33, { contest: task.docId })];
  const old = (await request({ before: String(records[5]._id) })).body;
  assert.equal(old.report.pending, 1);
  requests = [];
  const { body: { overview: o }, headers } = await request({ view: 'overview' });
  assert.deepEqual([o.summary.total, o.totalProblems, o.summary.pending, o.summary.recovered], [30, 2, 0, 1]);
  assert.equal(o.rows[0].preview, 'WA → AC');
  assert.equal(o.rows[0].detail.span, [records[0]._id, records[29]._id].join('-'));
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].fields, { _id: 1, domainId: 1, uid: 1, contest: 1, pid: 1, status: 1 });
  assert.equal(requests[0].options.maxTimeMS, 5000);
  assert.doesNotMatch(JSON.stringify(o), /secret|不可见|compilerTexts|testCases/);
  assert.match(headers['Cache-Control'], /no-store/);
});

test('overview and CSV repeat all authorization checks including contest projection', async () => {
  const opts = { view: 'overview', tid };
  records = [record(1, { contest: task.docId })];
  for (const format of ['', 'csv']) {
    for (const perm of perms.slice(0, 4)) {
      permissions.delete(perm);
      await assert.rejects(request({ ...opts, format }), PermissionError);
      permissions.add(perm);
    }
    task.assign = ['someone else'];
    await assert.rejects(request({ ...opts, format }), PermissionError);
    task.assign = [];
    task.locked = true;
    await assert.rejects(request({ ...opts, format }), PermissionError);
    task.locked = false;
  }
  assert.equal(requests.length, 0);
  const orig = hydro.ContestModel.applyProjection;
  try {
    hydro.ContestModel.applyProjection = (t, r) => ({ ...r, status: undefined });
    const o = (await request(opts)).body.overview;
    assert.equal(o.summary.unjudged, 1);
    assert.equal(o.rows[0].example, undefined);
    assert.equal((await request(o.csv)).body.includes('暂无有效结果'), true);
  } finally {
    hydro.ContestModel.applyProjection = orig;
  }
});

test('bounded sampling drops the extra row, shows truncation and pins filtered exports', async () => {
  records = [record(0, { pid: 3 }), ...Array.from({ length: 1000 }, (_, i) => record(i + 1, { status: 2 }))];
  const o = (await request({ view: 'overview' })).body.overview;
  assert.equal(requests[0].limit, 1001);
  assert.equal(o.truncated, true);
  assert.equal(o.summary.total, 1000);
  assert.equal(o.totalProblems, 1);
  assert.equal(o.rows[0].streak, 1000);
  const repeated = o.tabs.find(t => t.query.state === 'repeated');
  records.push(record(1001));
  const fixed = (await request(repeated.query)).body.overview;
  assert.equal(fixed.pinned, true);
  assert.equal(fixed.matched, 1);
  const csv = await request(fixed.csv);
  assert.match(csv.body, /^\ufeff"题号",/);
  assert.match(csv.body, /"P1","待复盘","1000"/);
  assert.doesNotMatch(csv.body, /P3|secret|student-name|91234|可见|69569a00/);
  assert.match(csv.type, /text\/csv/);
  assert.match(csv.disposition, /study-review\.csv/);
  assert.ok(requests.every(r => !r.fields.code));
  const refreshed = (await request(fixed.refresh)).body.overview;
  assert.equal(refreshed.summary.solved, 1);
});

test('drill-down respects original scope, paginates and returns to a fixed filtered list', async () => {
  records = [record(0), ...Array.from({ length: 30 }, (_, i) => record(i + 1, { status: 2 }))];
  const o = (await request({ view: 'overview', state: 'regressed', pid: 'P1', from: '2026-01-02' })).body.overview;
  records.push(record(31), record(32, { pid: 3 }));
  const first = (await request(o.rows[0].detail)).body;
  assert.equal(first.report.total, 25);
  assert.equal(first.report.passed, 0);
  assert.equal(first.pid, 'P1');
  const last = (await request(first.older)).body;
  assert.equal(last.report.total, 6);
  assert.equal(last.report.regressed, 1);
  assert.deepEqual((await request(last.newer)).body.report, first.report);
  assert.equal(last.summaryLink.state, 'regressed');
  assert.equal(last.summaryLink.from, '2026-01-02');
  assert.equal((await request(last.summaryLink)).body.overview.rows[0].total, 31);
  assert.match((await request(last.download)).body, /6 次提交/);
  assert.equal((await request({ ...o.rows[0].detail, focus: '3' })).body.report.total, 0);
  assert.equal((await request({ ...o.rows[0].detail, pid: '', focus: '2' })).body.report.total, 0);
});

test('problem pagination operates after filtering and CSV covers all matching problems', async () => {
  for (let i = 10; i < 66; i++) {
    problems[i] = { domainId, docId: i, title: '题目', pid: 'P' + i };
    records.push(record(i, { pid: i, status: i % 2 ? 1 : 2 }));
  }
  const first = (await request({ view: 'overview', state: 'pending' })).body.overview;
  assert.deepEqual([first.rows.length, first.matched, first.totalProblems, first.pages], [25, 28, 56, 2]);
  const last = (await request(first.next)).body.overview;
  assert.equal(last.rows.length, 3);
  assert.deepEqual((await request(last.previous)).body.overview.rows, first.rows);
  const drill = (await request(last.rows[0].detail)).body;
  assert.equal(drill.summaryLink.part, 2);
  assert.equal(drill.summaryLink.pid, '');
  assert.equal((await request(drill.summaryLink)).body.overview.current, 2);
  const csv = await request(last.csv);
  assert.equal(csv.body.trim().split('\r\n').length, 29);
  assert.match(csv.body, /"P10"/);
  assert.doesNotMatch(csv.body, /"P11"/);
  const empty = (await request(first.tabs.find(t => t.query.state === 'unknown').query)).body.overview;
  assert.equal(empty.csv, null);
  assert.equal(empty.rows.length, 0);
  for (let i = 10; i < 66; i++) delete problems[i];
});

test('overview rejects incompatible filters, pagination, mode and export arguments', () => {
  const base = { view: 'overview' };
  for (const args of [
    { view: 'other' }, { ...base, state: 'toString' }, { ...base, state: 'all' }, { ...base, before: tid },
    { ...base, after: tid }, { ...base, format: 'txt' }, { ...base, part: '41' }, { ...base, part: '0' },
    { ...base, part: '2', format: 'csv' }, { ...base, size: '100', part: '11' },
    { ...base, span: 'f'.repeat(24) + '-' + tid }, { ...base, focus: '1' }, { focus: '1' },
    { focus: '-1', span: tid + '-' + tid }, { state: 'pending' }, { part: '1' }, { view: ['overview'] },
  ]) assert.throws(() => parseQuery(args), ValidationError);
});

test('CSV quotes untrusted problem numbers and omits private fields and line controls', async () => {
  problems[4] = { domainId, docId: 4, pid: '\t=SUM(1,2)"\nnext', title: 'private title' };
  records = [record(1, { pid: 4, compilerTexts: ['private diagnostic'] })];
  const csv = await request({ view: 'overview', format: 'csv' });
  assert.equal(csv.body.trim().split('\r\n').length, 2);
  assert.match(csv.body, /"' =SUM\(1,2\)"" next"/);
  assert.doesNotMatch(csv.body, /private|secret|91234|student-name/);
  delete problems[4];
});

function aiRequest(patch = {}) {
  const h = handler();
  const body = { consent: 'send', student: String(student._id), pid: '1', rid: String(records[0]._id), ...patch };
  h.request = { host: 'oj.test', headers: { origin: 'https://oj.test' }, body };
  h.limitRate = async (...args) => { assert.deepEqual(args, ['study_review_ai', 60, 5, '{{user}}']); };
  return h;
}

function configureModel(t) {
  const vars = {
    HYDRO_STUDY_REVIEW_AI_URL: 'https://inference.invalid/chat/completions',
    HYDRO_STUDY_REVIEW_AI_MODEL: 'example-model',
    HYDRO_STUDY_REVIEW_AI_KEY: 'fixture-key',
    HYDRO_STUDY_REVIEW_AI_UIDS: '99',
  };
  for (const [name, value] of Object.entries(vars)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
  }
  return t.mock.method(global, 'fetch', async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({
      summary: '确认端点', issues: [{ line: 1, anchor: 'secret', kind: '边界', why: '少算一项', check: '检查 n 为 1 的情况' }],
    }) } }],
  })));
}

test('AI uses teacher consent and same-origin POST, never GET, exports or unauthorized lookups', async t => {
  const spy = configureModel(t);
  records = [record(1, { status: 2 }), record(2)];
  const { body } = await request();
  assert.equal(body.ai.host, 'inference.invalid');
  assert.equal(body.report.groups[0].rows[0].comparison.id, String(records[1]._id));
  assert.doesNotMatch(JSON.stringify(body), /fixture-key|secret/);
  await request(body.download);
  await request({ view: 'overview', format: 'csv' });
  requests = [];
  for (const perm of perms.slice(0, 3)) {
    permissions.delete(perm);
    await assert.rejects(aiRequest().post(), PermissionError);
    permissions.add(perm);
  }
  const cross = aiRequest();
  cross.request.headers.origin = 'https://elsewhere.test';
  await assert.rejects(cross.post(), PermissionError);
  const wrongDomain = aiRequest();
  wrongDomain.args.domainId = 'wrong';
  await assert.rejects(wrongDomain.post(), PermissionError);
  task.locked = true;
  await assert.rejects(aiRequest({ tid }).post(), PermissionError);
  await assert.rejects(aiRequest({ consent: undefined }).post(), ValidationError);
  await assert.rejects(aiRequest({ rid: 'invalid' }).post(), ValidationError);
  await assert.rejects(aiRequest({ compare: String(records[0]._id) }).post(), ValidationError);
  process.env.HYDRO_STUDY_REVIEW_AI_UIDS = '123';
  await assert.rejects(aiRequest().post(), PermissionError);
  delete process.env.HYDRO_STUDY_REVIEW_AI_URL;
  await assert.rejects(aiRequest().post(), PermissionError);
  assert.equal(spy.mock.callCount(), 0);
  assert.equal(requests.length, 0);
});

test('AI revalidates target and comparison ownership, verdict, language, problem and source', async t => {
  const spy = configureModel(t);
  records = [record(1, { status: 2 }), record(2, { pid: 2 }), record(3, { uid: 99 }), record(4, { lang: 'py' }),
    record(5, { domainId: 'other' }), record(6, { status: 0 }), record(7, { contest: task.docId }),
    record(8, { code: 'x'.repeat(16001) }), record(9)];
  for (const r of records.slice(1, -1)) {
    await assert.rejects(aiRequest({ compare: String(r._id) }).post(), ValidationError);
  }
  await assert.rejects(aiRequest({ pid: '2', rid: String(records[1]._id) }).post(), ValidationError);
  await assert.rejects(aiRequest({ rid: String(records[8]._id) }).post(), ValidationError);
  await assert.rejects(aiRequest({ from: '2030-01-01' }).post(), ValidationError);
  assert.equal(spy.mock.callCount(), 0);
  const h = aiRequest({ compare: String(records[8]._id), url: 'https://other.invalid', code: 'supplied text' });
  await h.post();
  assert.equal(spy.mock.callCount(), 1);
  const [url, req] = spy.mock.calls[0].arguments;
  assert.equal(url, 'https://inference.invalid/chat/completions');
  const data = JSON.parse(JSON.parse(req.body).messages[1].content);
  assert.equal(data.comparison.verdict, 'AC');
  assert.equal(data.target.verdict, 'WA');
  assert.doesNotMatch(req.body, /supplied text|student-name|91234|other.invalid/);
  assert.equal(h.response.template, 'study_review_diagnosis.html');
  assert.equal(h.response.body.answer.issues[0].line, 1);
  assert.match(h.response.headers['Cache-Control'], /no-store/);
  assert.doesNotMatch(JSON.stringify(h.response), /fixture-key|secret|"model":/);
});
