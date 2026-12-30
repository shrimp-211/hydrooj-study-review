'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, toText, MAX_SOURCE } = require('../review');

function entry(n, pid, status, extra = {}) {
  return {
    record: {
      _id: { toString: () => String(n), getTimestamp: () => new Date(Date.UTC(2026, 0, 1, 16, 0, n)) },
      pid, lang: 'cpp.g++17', ...extra,
    },
    problem: { docId: pid, pid: 'P' + pid, title: '原题标题', tag: ['模拟', '模拟'] },
    status,
  };
}

test('unjudged rows preserve the latest usable verdict without bridging code comparisons', () => {
  const r = analyze([
    entry(6, 3, '?'), entry(5, 2, 'AC', { code: 'if(x<=y)' }), entry(4, 2, '?'),
    entry(3, 2, 'WA', { code: 'if(x<y)' }), entry(2, 1, '?', { score: 0 }), entry(1, 1, 'WA'),
  ]);
  assert.deepEqual([r.solved, r.pending, r.unjudged, r.unknown, r.recovered], [1, 1, 1, 3, 1]);
  assert.deepEqual(r.groups.map(g => g.sequence), ['WA → ?', '?', 'WA → ? → AC']);
  assert.equal(r.groups[0].rows[1].score, '—');
  assert.equal(r.groups[2].rows[0].clue, undefined);
  assert.equal(r.focus[0].pending, 1);
  assert.equal(r.focus[0].example, '1');
  assert.equal(r.start, '2026-01-02 00:00:01');
});

test('AC followed by an error counts once as pending, while retaining historical AC', () => {
  const r = analyze([entry(4, 1, '?'), entry(3, 1, 'TLE'), entry(2, 1, 'AC'), entry(1, 1, 'CE')]);
  assert.deepEqual([r.passed, r.recovered, r.regressed, r.solved, r.pending], [1, 1, 1, 0, 1]);
  assert.equal(r.focus[0].name, '循环终止与复杂度');
  assert.match(toText(r), /通过后再出错/);
});

test('duplicates do not inflate submissions, problem tags or feature counts', () => {
  const a = entry(2, 1, 'WA', { code: 'sort(a,b);' });
  const r = analyze([entry(4, 2, 'AC', { code: 'sort(b,c);' }), entry(3, 1, 'AC'), a, a, entry(1, 1, 'WA')]);
  assert.equal(r.total, 4);
  assert.deepEqual(r.tags, [{ name: '模拟', total: 2, passed: 2 }]);
  assert.deepEqual(r.signals, [{ name: '排序函数', total: 2, passed: 1 }]);
  assert.deepEqual([r.focus[0].problems, r.focus[0].count, r.focus[0].pending], [1, 2, 0]);
});

test('compiler and adjacent C++ edits yield hints without exposing code or diagnostics', () => {
  const r = analyze([
    entry(5, 2, 'AC', { code: 'long   long sum;' }), entry(4, 2, 'RE', { code: 'int sum;' }),
    entry(3, 1, 'AC', { code: 'int secret;\nif(x<=y)', testTotal: 8, testPassed: 8 }),
    entry(2, 1, 'WA', { code: 'int secret;\nif(x<y)' }),
    entry(1, 1, 'CE', { compilerTexts: [null, 'error: undeclared confidential'] }),
  ]);
  const rows = r.groups[1].rows;
  assert.equal(rows[0].direction, '声明与作用域');
  assert.match(rows[1].clue, /< → <=/);
  assert.equal(rows[2].change, '首处变化：第 2 行');
  assert.equal(rows[2].tests, '8/8');
  assert.match(r.groups[0].rows[0].clue, /int → long long/);
  assert.doesNotMatch(JSON.stringify(r) + toText(r), /secret|confidential/);
  assert.doesNotMatch(toText(r), /原题标题/);
});

test('comments, literals, other languages and large sources cannot introduce false evidence', () => {
  const r = analyze([
    entry(4, 1, 'AC', { lang: 'python3', code: 'sort(a)' }),
    entry(3, 1, 'WA', { code: '/*sort(a)*/ "while("; // b[0]\n /* incomplete for (' }),
    entry(2, 1, 'CE', { compilerTexts: 'bad data', code: 'sort(a)' + ' '.repeat(MAX_SOURCE) }),
    entry(1, 1, 'WA', { code: null }),
  ]);
  assert.equal(r.readable, 2);
  assert.deepEqual(r.signals, []);
  assert.equal(r.groups[0].rows[1].direction, '编译与定位报错');
});

test('empty and unjudged-only pages never recommend correcting a failure', () => {
  for (const r of [analyze([]), analyze([entry(1, 2, '?')])]) {
    assert.deepEqual(r.focus, []);
    assert.equal(r.pending, 0);
    assert.match(r.next, /证据不足/);
  }
});
