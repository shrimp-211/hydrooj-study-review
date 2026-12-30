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
const PRIV = { PRIV_USER_PROFILE: 1, PRIV_EDIT_SYSTEM: 2 };
const stored = new Map();
const dbDocs = new Map();
const mockCollection = {
  find(query) {
    return {
      async toArray() {
        const ids = query && query._id && query._id.$in;
        return [...dbDocs.values()].filter(d => !ids || ids.includes(d._id)).map(d => ({ ...d }));
      },
    };
  },
  async findOne(query) { const doc = dbDocs.get(query?._id); return doc ? { ...doc } : null; },
  async updateOne(filter, update, options) {
    const id = filter._id;
    const existing = dbDocs.get(id);
    if (!existing && !options?.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    const next = existing ? { ...existing } : {};
    if (update.$setOnInsert) for (const [k, v] of Object.entries(update.$setOnInsert)) if (!(k in next)) next[k] = v;
    if (update.$set) for (const [k, v] of Object.entries(update.$set)) next[k] = v;
    dbDocs.set(id, next);
    return { acknowledged: true, matchedCount: existing ? 1 : 0, modifiedCount: 1 };
  },
  async deleteOne(filter) {
    const existed = dbDocs.delete(filter._id);
    return { acknowledged: true, deletedCount: existed ? 1 : 0 };
  },
};
const problems = {
  1: { domainId, docId: 1, pid: 'P1', title: '可见' },
  2: { domainId, docId: 2, pid: 'P2', title: '不可见', hidden: true },
  3: { domainId, docId: 3, pid: 'P3', title: '可见的另一题', tag: ['排序'] },
};
let task, records, requests, groups, permissions, privs;
const hydro = {
  ObjectId, PermissionError, ValidationError, UserNotFoundError, PRIV,
  PERM: Object.fromEntries(perms.map(p => ['PERM_' + p, p])),
  STATUS: { STATUS_ACCEPTED: 1, STATUS_WRONG_ANSWER: 2, STATUS_COMPILE_ERROR: 7 },
  SystemModel: {
    get: key => stored.get(key),
    set: async (key, value) => { stored.set(key, value); return value; },
  },
  db: { collection: () => mockCollection },
  Handler: class {
    checkPerm(p) { if (!this.user.hasPerm(p)) throw new PermissionError(p); }
    checkPriv(p) { if (!this.user.hasPriv(p)) throw new PermissionError(p); }
    url(name, kwargs = {}) {
      const query = kwargs.query ? '?' + new URLSearchParams(kwargs.query).toString() : '';
      return '/' + name + query;
    }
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
let Handler, navigation, controlPanel, handlers, parseQuery;
process.env.HYDRO_STUDY_REVIEW_DOMAIN = domainId;
try {
  handlers = {};
  require('../index').apply({
    Route(name, path, Type) { handlers[name] = Type; },
    injectUI(node, name, config, check) {
      if (node === 'Nav') navigation = check;
      if (node === 'ControlPanel') controlPanel = { name, config, check };
    },
  });
  Handler = handlers.study_review;
  ({ parseQuery } = require('../query'));
} finally {
  loader.mock.restore();
}
const config = require('../config');

function plainReport(report) {
  const clone = JSON.parse(JSON.stringify(report));
  delete clone.aiKey;
  delete clone.aiSummary;
  for (const g of clone.groups) { delete g.aiKey; delete g.aiBrief; for (const r of g.rows) { delete r.aiKey; delete r.aiBrief; } }
  for (const f of clone.focus) { delete f.aiKey; delete f.aiBrief; }
  for (const t of clone.topics) { delete t.aiKey; delete t.aiBrief; }
  return clone;
}

function record(n, extra = {}) {
  return {
    _id: new ObjectId('69569a00' + n.toString(16).padStart(16, '0')), domainId, uid: student._id,
    pid: 1, score: 100, lang: 'cpp', status: 1, code: 'int secret;', ...extra,
  };
}

function handler(args, domain = domainId, who = {}) {
  const headers = {};
  return Object.assign(new Handler(), {
    domain: { _id: domain }, args: { student: student.uname, domainId: domain, ...args },
    response: { headers, addHeader(k, v) { headers[k] = v; } },
    user: { _id: 99, uname: 'teacher', hasPerm: p => permissions.has(p), hasPriv: p => privs.has(p), own: () => false, ...who },
  });
}

async function request(args = {}, who) {
  const h = handler(Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])), domainId, who);
  await h.get();
  return h.response;
}

function configHandler(who = {}, body) {
  const headers = {};
  return Object.assign(new handlers.manage_study_review(), {
    domain: { _id: domainId }, args: {}, request: { body }, response: { headers, addHeader(k, v) { headers[k] = v; } },
    user: { _id: 99, uname: 'admin', hasPerm: p => permissions.has(p), hasPriv: p => privs.has(p), own: () => false, ...who },
  });
}

beforeEach(() => {
  requests = [];
  records = [];
  groups = [];
  stored.clear();
  dbDocs.clear();
  permissions = new Set(perms.slice(0, 5));
  privs = new Set([PRIV.PRIV_USER_PROFILE]);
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
  assert.deepEqual(plainReport((await request(last.newer)).body.report), plainReport(middle.report));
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
  assert.deepEqual(plainReport((await request(last.newer)).body.report), plainReport(first.report));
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

test('control panel registers a dedicated page protected by system privilege', async () => {
  assert.equal(controlPanel.name, 'manage_study_review');
  assert.equal(controlPanel.check, PRIV.PRIV_EDIT_SYSTEM);
  await assert.rejects(configHandler().get(), PermissionError);
  await assert.rejects(configHandler({}, {}).post(), PermissionError);
  privs.add(PRIV.PRIV_EDIT_SYSTEM);
  const page = configHandler();
  await page.get();
  assert.equal(page.response.template, 'study_review_config.html');
  assert.deepEqual(page.response.body.form, {
    domain: '', students: false, nav: true, allowExport: true, autoCompare: true,
    aiUrl: '', aiModel: '', aiUids: '', keySet: false,
  });
  assert.deepEqual(page.response.body.errors, []);
  assert.equal(page.response.body.saved, false);
  assert.equal(page.response.body.status.nav, true);
  assert.equal(page.response.body.info.domain, domainId);
  assert.equal(page.response.body.info.defaultDomain, domainId);
  assert.equal(page.response.body.info.ai, null);
  const saved = configHandler();
  saved.args = { saved: '1' };
  await saved.get();
  assert.equal(saved.response.body.saved, true);
});

test('control panel saves sanitized settings, validates input and never echoes the API key', async () => {
  privs.add(PRIV.PRIV_EDIT_SYSTEM);
  const secret = 'sk-panel-secret-1234567890abcdef';
  const h = configHandler({}, {
    domain: 'Class-Two', students: 'on', nav: 'on', allowExport: 'on',
    aiUrl: 'https://api.openai.com/v1', aiModel: 'gpt-x', aiKey: secret, aiUids: '12, 34',
  });
  await h.post();
  assert.equal(h.response.redirect, '/manage_study_review?saved=1');
  assert.deepEqual(stored.get(config.KEY), {
    domain: 'class-two', students: true, nav: true, allowExport: true, autoCompare: false,
    ai: { url: 'https://api.openai.com/v1', model: 'gpt-x', key: secret, uids: '12, 34' },
  });
  const page = configHandler();
  await page.get();
  const body = page.response.body;
  assert.equal(body.form.domain, 'class-two');
  assert.equal(body.form.keySet, true);
  assert.match(body.form.aiUrl, /api\.openai\.com/);
  assert.equal(body.info.domain, 'class-two');
  assert.equal(body.info.ai.host, 'api.openai.com');
  assert.equal(body.info.ai.model, 'gpt-x');
  assert.equal(body.info.ai.whitelist, '12, 34');
  assert.doesNotMatch(JSON.stringify(body), new RegExp(secret));

  // Blank key keeps the stored key; omitted checkboxes turn options off.
  const keep = configHandler({}, { aiKey: '', aiUrl: 'https://api.openai.com/v1', aiModel: 'gpt-x' });
  await keep.post();
  assert.equal(stored.get(config.KEY).ai.key, secret);
  assert.deepEqual(
    [stored.get(config.KEY).students, stored.get(config.KEY).nav, stored.get(config.KEY).allowExport],
    [false, false, false],
  );

  // Clearing the key removes it.
  const clear = configHandler({}, { clearKey: 'on', nav: 'on', allowExport: 'on' });
  await clear.post();
  assert.equal(stored.get(config.KEY).ai.key, '');
  assert.equal(stored.get(config.KEY).ai.url, '');

  // Invalid input renders errors and leaves stored settings untouched.
  const before = stored.get(config.KEY);
  const bad = configHandler({}, {
    domain: 'bad domain!', aiUrl: 'http://remote.example/v1', aiModel: 'm', aiKey: 'sk-fresh-key', aiUids: 'a,b',
  });
  await bad.post();
  const errors = bad.response.body.errors;
  assert.equal(errors.length, 4);
  assert.equal(bad.response.body.form.domain, 'bad domain!');
  assert.equal(bad.response.body.status.domain, '');
  assert.equal(bad.response.body.form.aiKey, undefined);
  assert.doesNotMatch(JSON.stringify(bad.response.body), /sk-fresh-key/);
  assert.equal(stored.get(config.KEY), before);
  const badKey = configHandler({}, { aiKey: 'line\nbreak' });
  await badKey.post();
  assert.deepEqual(badKey.response.body.errors, ['API Key 格式无效。']);
  assert.equal(stored.get(config.KEY), before);
  const valid = configHandler({}, { aiUids: '12,34', aiModel: 'm', students: 'on' });
  await valid.post();
  assert.equal(stored.get(config.KEY).ai.uids, '12,34');
});

test('students see the nav and page only when enabled, and then only their own records', async () => {
  const pupil = { _id: 91234, uname: 'pupil' };
  permissions = new Set(['VIEW_PROBLEM', 'VIEW_CONTEST', 'VIEW_HOMEWORK']);
  records = [record(1, { uid: 91234, status: 2 }), record(2, { uid: 99 })];
  assert.equal(navigation(handler({}, domainId, pupil)), false);
  await assert.rejects(request({ student: '' }, pupil), PermissionError);
  assert.equal(requests.length, 0);

  stored.set(config.KEY, { students: true });
  assert.equal(navigation(handler({}, domainId, pupil)), true);
  const own = (await request({ student: '' }, pupil)).body;
  assert.equal(own.selfOnly, true);
  assert.equal(own.student, '91234');
  assert.equal(own.report.total, 1);
  assert.equal(own.ai, undefined);
  assert.ok(own.download);
  await assert.rejects(request({ student: '99' }, pupil), PermissionError);
  await assert.rejects(request({ student: 'student-name' }, pupil), PermissionError);
  permissions.add('READ_RECORD_CODE');
  const detail = (await request({ student: 'pupil', pid: 'P1' }, pupil)).body;
  assert.equal(detail.report.total, 1);
  assert.equal(detail.ai, undefined);
  await assert.rejects(aiRequest().post(), PermissionError);

  privs = new Set();
  assert.equal(navigation(handler({}, domainId, { _id: 0, uname: '' })), false);
  await assert.rejects(request({ student: '91234' }, { _id: 0, uname: '' }), PermissionError);

  privs = new Set([PRIV.PRIV_USER_PROFILE]);
  stored.set(config.KEY, { students: true, allowExport: false });
  await assert.rejects(request({ student: '', format: 'txt' }, pupil), PermissionError);
  assert.equal((await request({ student: '' }, pupil)).body.download, undefined);
});

test('navigation and export toggles apply to every user immediately', async () => {
  records = [record(1, { status: 2 })];
  stored.set(config.KEY, { nav: false });
  assert.equal(navigation(handler()), false);
  assert.equal((await request()).body.report.total, 1);
  stored.set(config.KEY, { nav: true, allowExport: false });
  assert.equal(navigation(handler()), true);
  assert.equal((await request()).body.download, undefined);
  await assert.rejects(request({ format: 'txt' }), PermissionError);
  assert.equal((await request({ view: 'overview' })).body.overview.csv, null);
  await assert.rejects(request({ view: 'overview', format: 'csv' }), PermissionError);
  stored.set(config.KEY, { allowExport: true });
  assert.ok((await request()).body.download);
});

test('panel domain setting overrides the environment domain', () => {
  stored.set(config.KEY, { domain: 'other-class' });
  assert.equal(navigation(handler()), false);
  assert.equal(navigation(handler({ domainId: 'other-class' }, 'other-class')), true);
  stored.delete(config.KEY);
  assert.equal(navigation(handler()), true);
});

test('control panel AI settings override environment and apply without reload', async t => {
  const names = ['HYDRO_STUDY_REVIEW_AI_URL', 'HYDRO_STUDY_REVIEW_AI_MODEL', 'HYDRO_STUDY_REVIEW_AI_KEY', 'HYDRO_STUDY_REVIEW_AI_UIDS'];
  const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const name of names) delete process.env[name];
  const spy = t.mock.method(global, 'fetch', async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ summary: '确认端点', issues: [] }) } }],
  })));
  privs.add(PRIV.PRIV_EDIT_SYSTEM);
  records = [record(1, { status: 2 }), record(2)];
  const panelKey = 'panel-secret-key';
  await configHandler({}, {
    nav: 'on', allowExport: 'on', aiUrl: 'https://panel.invalid/v1', aiModel: 'panel-model', aiKey: panelKey, aiUids: '99',
  }).post();
  assert.equal(spy.mock.callCount(), 0);
  const h = aiRequest();
  await h.post();
  assert.equal(spy.mock.callCount(), 1);
  const [url, req] = spy.mock.calls[0].arguments;
  assert.equal(url, 'https://panel.invalid/v1/chat/completions');
  assert.equal(req.headers.Authorization, 'Bearer ' + panelKey);
  const body = JSON.parse(req.body);
  assert.equal(body.model, 'panel-model');
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(h.response.template, 'study_review_diagnosis.html');
  assert.doesNotMatch(JSON.stringify(h.response), new RegExp(panelKey));

  await configHandler({}, { nav: 'on', allowExport: 'on', aiUids: '98', aiUrl: 'https://panel.invalid/v1', aiModel: 'panel-model' }).post();
  await assert.rejects(aiRequest().post(), PermissionError);
  assert.equal(spy.mock.callCount(), 1);
});

function withModelEnv(t) {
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
}

function briefReply(body) {
  const data = JSON.parse(JSON.parse(body).messages[1].content);
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
    items: data.items.map(i => ({ id: i.id, finding: '判断 ' + i.id, advice: '建议 ' + i.id })),
  }) } }] }));
}

function aiItemHandler(body, query, who = {}) {
  const headers = {};
  const referer = 'https://oj.test/study-review?' + query;
  return Object.assign(new handlers.study_review_ai(), {
    domain: { _id: domainId }, args: { domainId },
    request: { host: 'oj.test', headers: { origin: 'https://oj.test', referer }, body },
    response: { headers, addHeader(k, v) { headers[k] = v; } },
    limitRate: async (...args) => { assert.deepEqual(args, ['study_review_ai', 60, 5, '{{user}}']); },
    user: { _id: 99, uname: 'teacher', hasPerm: p => permissions.has(p), hasPriv: p => privs.has(p), own: () => false, ...who },
  });
}

const AI_ENV = ['HYDRO_STUDY_REVIEW_AI_URL', 'HYDRO_STUDY_REVIEW_AI_MODEL', 'HYDRO_STUDY_REVIEW_AI_KEY', 'HYDRO_STUDY_REVIEW_AI_UIDS'];

test('detail AI items are generated only after clicking view, kept permanently, and can be regenerated or deleted', async t => {
  withModelEnv(t);
  const spy = t.mock.method(global, 'fetch', async (url, req) => briefReply(req.body));
  records = [
    record(1, { pid: 3, status: 2, code: 'int main(){ return 0; } // pupil@example.org' }),
    record(2, { pid: 3, status: 2, code: 'int main(){ return 1; }' }),
    record(3, { pid: 3, status: 1, code: 'int main(){ return 2; }' }),
  ];
  const before = (await request({ pid: 'P3' })).body;
  assert.equal(spy.mock.callCount(), 0);
  const group = before.report.groups[0];
  assert.equal(before.report.aiSummary, null);
  assert.ok(before.report.aiKey.startsWith('s:'));
  assert.equal(group.rows[1].aiBrief, null);
  assert.equal(group.rows[1].aiKey, 'r:' + group.rows[1].id);
  assert.equal(group.rows[2].aiKey, undefined);
  assert.ok(group.rows[1].direction);
  assert.ok(before.report.focus[0].aiKey.startsWith('f:'));
  assert.ok(before.report.topics[0].aiKey.startsWith('t:'));

  const query = 'student=student-name&pid=P3';
  const key = group.rows[1].aiKey;
  const h = aiItemHandler({ key, op: 'view' }, query);
  await h.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(h.response.redirect, 'https://oj.test/study-review?' + query);
  const doc = dbDocs.get(key);
  assert.equal(doc.domainId, domainId);
  assert.equal(doc.kind, 'submission');
  assert.deepEqual(doc.content, { finding: '判断 item', advice: '建议 item' });
  assert.equal(doc.model, 'example-model');
  const raw = spy.mock.calls[0].arguments[1].body;
  assert.doesNotMatch(raw, /student-name|91234|test-class|pupil@example|fixture-key/);
  const sent = JSON.parse(JSON.parse(raw).messages[1].content).items[0];
  assert.equal(sent.source, 'int main(){ return 1; }');
  assert.equal(sent.verdict, 'WA');

  const after = (await request({ pid: 'P3' })).body;
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(after.report.groups[0].rows[1].aiBrief.finding, '判断 item');
  assert.equal(after.report.groups[0].aiBrief.advice, '建议 item');
  // Viewing again uses the stored result instead of calling the model.
  const view = aiItemHandler({ key, op: 'view' }, query);
  await view.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(view.response.redirect, 'https://oj.test/study-review?' + query);
  // Regenerate always calls the model and keeps the item.
  const regen = aiItemHandler({ key, op: 'regenerate' }, query);
  await regen.post();
  assert.equal(spy.mock.callCount(), 2);
  assert.ok(dbDocs.has(key));
  // Delete removes the stored item; the page falls back to local text.
  const del = aiItemHandler({ key, op: 'delete' }, query);
  await del.post();
  assert.equal(spy.mock.callCount(), 2);
  assert.equal(dbDocs.has(key), false);
  const local = (await request({ pid: 'P3' })).body;
  assert.equal(local.report.groups[0].rows[1].aiBrief, null);
  assert.ok(local.report.groups[0].rows[1].direction);

  // Group, focus, topic and summary items can be generated too.
  for (const itemKey of [group.aiKey, before.report.focus[0].aiKey, before.report.topics[0].aiKey, before.report.aiKey]) {
    const req = aiItemHandler({ key: itemKey, op: 'view' }, query);
    await req.post();
    assert.ok(dbDocs.has(itemKey));
  }
  const full = (await request({ pid: 'P3' })).body;
  assert.equal(spy.mock.callCount(), 6);
  assert.equal(full.report.groups[0].aiBrief.finding, '判断 item');
  assert.equal(full.report.focus[0].aiBrief.finding, '判断 item');
  assert.equal(full.report.topics[0].aiBrief.finding, '判断 item');
  assert.equal(full.report.aiSummary.finding, '判断 item');

  // Stored items stay readable and deletable after AI configuration is removed.
  for (const name of AI_ENV) delete process.env[name];
  const readOnly = (await request({ pid: 'P3' })).body;
  assert.equal(readOnly.report.aiSummary.finding, '判断 item');
  const off = aiItemHandler({ key: before.report.aiKey, op: 'delete' }, query);
  await off.post();
  assert.equal(dbDocs.has(before.report.aiKey), false);
});

test('overview shares stored AI items with detail, and students never trigger AI', async t => {
  withModelEnv(t);
  const spy = t.mock.method(global, 'fetch', async (url, req) => briefReply(req.body));
  records = [record(1, { status: 2, code: 'int broken;' })];
  const detail = (await request()).body;
  assert.equal(spy.mock.callCount(), 0);
  const key = 'r:' + detail.report.groups[0].rows[0].id;
  assert.equal(detail.report.groups[0].rows[0].aiKey, key);
  const gen = aiItemHandler({ key, op: 'view' }, 'student=student-name');
  await gen.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(dbDocs.get(key).kind, 'submission');

  const overview = (await request({ view: 'overview' })).body;
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(overview.overview.rows[0].aiBrief.finding, '判断 item');
  assert.equal(overview.overview.rows[0].aiKey, key);
  const again = aiItemHandler({ key, op: 'view' }, 'student=student-name&view=overview');
  await again.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(again.response.redirect, 'https://oj.test/study-review?student=student-name&view=overview');

  // Overview referers can generate their own page summary and regenerate submissions.
  const overviewQuery = 'student=student-name&view=overview';
  const summaryKey = overview.overview.summary.aiKey;
  const sum = aiItemHandler({ key: summaryKey, op: 'view' }, overviewQuery);
  await sum.post();
  assert.equal(spy.mock.callCount(), 2);
  assert.equal(dbDocs.get(summaryKey).kind, 'summary');
  assert.equal((await request({ view: 'overview' })).body.overview.summary.aiSummary.finding, '判断 item');
  const regen = aiItemHandler({ key, op: 'regenerate' }, overviewQuery);
  await regen.post();
  assert.equal(spy.mock.callCount(), 3);
  assert.ok(dbDocs.has(key));
  const overviewRaw = spy.mock.calls[2].arguments[1].body;
  assert.match(overviewRaw, /int broken;/);
  assert.doesNotMatch(overviewRaw, /student-name|91234|test-class/);

  // Students never see stored AI content and cannot invoke the AI endpoint.
  stored.set(config.KEY, { students: true });
  permissions = new Set(['VIEW_PROBLEM', 'VIEW_CONTEST', 'VIEW_HOMEWORK']);
  const pupil = { _id: 91234, uname: 'pupil' };
  const own = (await request({ view: 'overview', student: '' }, pupil)).body;
  assert.equal(own.overview.rows[0].aiBrief, undefined);
  assert.equal(own.overview.rows[0].aiKey, undefined);
  assert.equal(own.overview.summary.aiSummary, undefined);
  const denied = aiItemHandler({ key, op: 'delete' }, 'student=student-name&view=overview');
  await assert.rejects(denied.post(), PermissionError);
  assert.ok(dbDocs.has(key));
  assert.equal(spy.mock.callCount(), 3);
});

test('deep diagnosis results are stored per target and comparison, reusable until deleted or regenerated', async t => {
  withModelEnv(t);
  const spy = t.mock.method(global, 'fetch', async () => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ summary: '原因', issues: [] }) } }],
  })));
  records = [record(1, { status: 2 }), record(2)];
  const first = aiRequest();
  await first.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(first.response.template, 'study_review_diagnosis.html');
  assert.equal(first.response.body.answer.summary, '原因');
  const deepKey = 'd:' + String(records[0]._id) + ':-';
  assert.equal(dbDocs.get(deepKey).content.answer.summary, '原因');
  assert.equal(dbDocs.get(deepKey).kind, 'deep');

  const second = aiRequest();
  await second.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(second.response.body.answer.summary, '原因');

  const regen = aiRequest({ aiAction: 'regenerate' });
  await regen.post();
  assert.equal(spy.mock.callCount(), 2);
  assert.ok(dbDocs.has(deepKey));

  const del = aiRequest({ aiAction: 'delete' });
  await del.post();
  assert.equal(spy.mock.callCount(), 2);
  assert.equal(dbDocs.has(deepKey), false);
  assert.match(del.response.redirect, /study_review\?student=91234/);

  // Delete still works after AI configuration is removed.
  await aiRequest().post();
  assert.equal(spy.mock.callCount(), 3);
  assert.ok(dbDocs.has(deepKey));
  for (const name of AI_ENV) delete process.env[name];
  const cleanup = aiRequest({ aiAction: 'delete' });
  await cleanup.post();
  assert.equal(dbDocs.has(deepKey), false);
  assert.match(cleanup.response.redirect, /study_review\?student=91234/);
});

test('AI item actions reject bad keys and show friendly errors on failure or missing configuration', async t => {
  withModelEnv(t);
  const spy = t.mock.method(global, 'fetch', async () => new Response('unavailable', { status: 503 }));
  records = [record(1, { status: 2, code: 'int x;' })];
  const query = 'student=student-name';
  const page = (await request()).body;
  const key = page.report.groups[0].rows[0].aiKey;
  await assert.rejects(aiItemHandler({ key: 'd:abc:-', op: 'view' }, query).post(), ValidationError);
  await assert.rejects(aiItemHandler({ key: 'x', op: 'view' }, query).post(), ValidationError);
  const fail = aiItemHandler({ key, op: 'view' }, query);
  await fail.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(fail.response.redirect, '/study-review?student=student-name&ai_error=fail');
  assert.equal(dbDocs.has(key), false);
  const missing = aiItemHandler({ key: 'r:' + 'f'.repeat(24), op: 'view' }, query);
  await missing.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(missing.response.redirect, '/study-review?student=student-name&ai_error=missing');
  for (const name of AI_ENV) delete process.env[name];
  const noai = aiItemHandler({ key, op: 'view' }, query);
  await noai.post();
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(noai.response.redirect, '/study-review?student=student-name&ai_error=noai');
  assert.match((await request({ ai_error: 'fail' })).body.aiError, /生成失败/);
  assert.match((await request({ ai_error: 'noai' })).body.aiError, /未配置/);
  assert.equal((await request({ ai_error: 'unknown' })).body.aiError, '');
  const clean = aiItemHandler({ key, op: 'delete' }, 'student=student-name&ai_error=fail');
  await clean.post();
  assert.equal(clean.response.redirect, '/study-review?student=student-name');
});
