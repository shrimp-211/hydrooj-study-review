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

test('track repetitions, distinct corrections and regressions without counting pending judgements', () => {
  const statuses = ['WA', '?', 'WA', 'AC', 'AC', 'RE', '?', 'AC', 'RE', 'WA', '?', 'WA', '?'];
  const input = statuses.map((s, i) => entry(i + 1, 1, s)).reverse();
  for (const overview of [true, false]) {
    const r = analyze(input, { overview });
    const g = r.groups[0];
    assert.deepEqual([g.corrections, g.streak, g.repeated, g.accepted, g.unknown], [2, 3, 2, 3, 4]);
    assert.deepEqual([g.latest, g.baseline, g.example, g.regressed], ['WA', '8', '12', true]);
    assert.match(g.reason, /最近 2 次均为 WA/);
    assert.equal(r.recovered, 1);
    assert.equal(r.regressed, 1);
    assert.equal(r.topics[0].pending, 1);
  }
  const g = analyze([entry(14, 1, 'AC'), ...input]).groups[0];
  assert.deepEqual([g.corrections, g.streak, g.repeated, g.baseline, g.example], [3, 0, 0, '12', '14']);
});

test('tag evidence requires an observed correction followed by a fresh distinct problem', () => {
  const fixed = [entry(5, 1, 'AC'), entry(4, 1, '?'), entry(3, 1, 'WA')];
  const transfer = analyze([entry(12, 2, 'AC'), entry(10, 2, 'AC'), ...fixed]);
  const t = transfer.topics[0];
  assert.equal(t.label, '换题首交通过');
  assert.equal(t.total, 2);
  assert.deepEqual(t.examples.map(e => e.id), ['3', '5', '10']);
  assert.match(toText(transfer), /P1 WA → P1 AC → P2 AC/);
  for (const attempts of [
    [entry(8, 1, 'AC'), ...fixed],
    [entry(8, 2, 'AC'), ...fixed, entry(1, 2, 'AC')],
    [entry(8, 2, 'AC'), entry(7, 2, '?'), ...fixed],
    [entry(8, 2, 'AC'), entry(7, 2, 'CE'), ...fixed],
    [entry(8, 1, 'AC'), entry(7, 1, 'CE'), entry(6, 2, 'AC'), ...fixed],
  ]) assert.equal(analyze(attempts).topics[0].label, '改对后待验证');
  const different = entry(8, 3, 'AC');
  different.problem.tag = ['搜索'];
  assert.ok(analyze([different, ...fixed]).topics.every(x => x.label !== '换题首交通过'));
});

test('pending problems take precedence over earlier successes and topic counts are per problem', () => {
  const r = analyze([entry(9, 4, '?'), entry(8, 2, 'TLE'), entry(7, 1, 'WA'), entry(6, 2, 'AC'),
    entry(5, 3, 'AC'), entry(4, 3, 'CE'), entry(3, 1, 'WA'), entry(2, 1, 'RE')]);
  const t = r.topics[0];
  assert.deepEqual([t.total, t.pending, t.solved, t.unknown, t.label], [4, 2, 1, 1, '多题待复盘']);
  assert.deepEqual(t.examples.map(e => e.id), ['8', '7']);
  assert.deepEqual(r.groups.map(g => g.pid), ['P2', 'P1', 'P4', 'P3']);
});

test('test-case changes require consecutive comparable verdicts and equal valid totals', () => {
  const attempt = (n, passed, extra, status = 'WA') => entry(n, 1, status, { testTotal: 10, testPassed: passed, ...extra });
  const r = analyze([attempt(8, 1, { lang: 'c' }), attempt(7, 2), attempt(6, 8, {}, '?'),
    attempt(5, 1, { testTotal: 2 }), attempt(4, 11), attempt(3, 2), attempt(2, 7), attempt(1, 0)]);
  assert.deepEqual(r.groups[0].rows.map(row => row.feedback), [
    '', '比上一版多通过 7 个测试点。', '比上一版少通过 5 个测试点。', '', '', '', '', '',
  ]);
  const repeat = analyze([attempt(2, 0, { code: 'secret' }), attempt(1, 0, { code: 'secret' })]);
  assert.match(repeat.groups[0].rows[1].feedback, /源码和错误状态均相同/);
  assert.doesNotMatch(JSON.stringify(repeat), /secret/);
});

test('specific language hints require one supported edit or a recognized compiler message', () => {
  const r = analyze([
    entry(7, 4, 'CE', { compilerTexts: ['fatal error: secret: No such file or directory'] }),
    entry(6, 3, 'AC', { code: 'if(a==b || c)' }), entry(5, 3, 'WA', { code: 'if(a=b && c)' }),
    entry(4, 2, 'AC', { code: 'if(a || b)' }), entry(3, 2, 'WA', { code: 'if(a && b)' }),
    entry(2, 1, 'AC', { code: 'if(a==b)' }), entry(1, 1, 'WA', { code: 'if(a=b)' }),
  ]);
  assert.deepEqual(r.groups.map(g => g.rows[0].direction),
    ['头文件与依赖', '结果核对与反例', '逻辑条件', '赋值与判等']);
  assert.match(r.groups[2].action, /与、或/);
  assert.doesNotMatch(JSON.stringify(r) + toText(r), /secret/);
});

test('both modes agree on all verdict sequences up to length five', () => {
  function check(sequence) {
    const input = sequence.map((status, i) => entry(i + 1, 1, status)).reverse();
    const valid = sequence.filter(s => s !== '?');
    const last = valid.at(-1);
    const expected = !last ? 'unknown' : last === 'AC' ? 'passed' : 'pending';
    const streak = valid.length - valid.lastIndexOf('AC') - 1;
    const detail = analyze(input);
    const overview = analyze(input, { overview: true });
    for (const r of [detail, overview]) {
      assert.equal(r.solved + r.pending + r.unjudged, 1);
      assert.equal(r.groups[0].outcome, expected);
      assert.equal(r.groups[0].streak, streak);
      assert.equal(r.groups[0].regressed, !!streak && valid.includes('AC'));
      assert.equal(r.groups[0].corrections, valid.filter((s, i) => s === 'AC' && i && valid[i - 1] !== 'AC').length);
    }
    assert.deepEqual(detail.topics, overview.topics);
    assert.equal(overview.groups[0].rows, undefined);
    if (sequence.length < 5) for (const s of ['AC', 'WA', 'CE', '?']) check([...sequence, s]);
  }
  for (const s of ['AC', 'WA', 'CE', '?']) check([s]);
});

test('practice uses explicit topics, respects compiler hints and keeps unknown cases undecided', () => {
  const input = entry(1, 1, 'WA');
  input.problem.tag = ['模拟', '未学习二分', ' ＤＰ ', '前缀和'];
  const r = analyze([input]);
  assert.match(r.groups[0].action, /空前缀/);
  assert.match(r.topics.find(t => t.name === ' ＤＰ ').exercise.question, /状态/);
  assert.equal(r.topics.find(t => t.name === '未学习二分').exercise, undefined);
  assert.match(toText(r), /三个结果应为 3、2、5/);
  input.status = 'CE';
  input.record.compilerTexts = ['error: expected expression'];
  assert.match(analyze([input]).groups[0].action, /括号/);
  input.status = '?';
  const onlyUnknown = analyze([input]);
  assert.ok(onlyUnknown.topics.every(t => !t.exercise));
  assert.doesNotMatch(onlyUnknown.groups[0].action, /前缀和/);
});
