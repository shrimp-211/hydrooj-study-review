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
            if (b.$in && !b.$in.includes(r._id)) return false;
            if (b.$lt && r._id >= b.$lt) return false;
            if (b.$lte && r._id > b.$lte) return false;
            if (b.$gt && r._id <= b.$gt) return false;
            return !b.$gte || r._id >= b.$gte;
          });
          return (request.dir === 1 ? rows : rows.reverse()).slice(0, request.limit);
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
