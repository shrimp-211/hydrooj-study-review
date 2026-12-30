'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  settings, resolve, diagnose, briefs, clearBriefCache, offerComparisons, eligible, MAX_CODE, MAX_LINES, BRIEF_SOURCE,
} = require('../diagnosis');
const { analyze } = require('../review');

const env = {
  HYDRO_STUDY_REVIEW_AI_URL: 'https://model.example.org/v1/chat/completions',
  HYDRO_STUDY_REVIEW_AI_MODEL: 'test-model', HYDRO_STUDY_REVIEW_AI_KEY: 'not-a-real-key',
};
const config = settings(41, env);
const statements = [{ lang: 'zh', name: 'zh.md', content: '计算 1 到 n 的整数和。<!--hidden-comment-->' }];
const make = (id, status, extra = {}) => ({
  status, problem: { domainId: 'd', docId: 1, pid: 'P1', title: '求和', tag: ['模拟'] },
  record: {
    _id: { toString: () => String(id), getTimestamp: () => new Date(2026, 5, 1) },
    pid: 1, lang: 'cpp', uid: 12345678, domainId: 'classroom', testCases: [{ message: 'judge-secret' }],
    testPassed: 3, testTotal: 10, code: 'int sum = 0;\nfor(int i=1;i<n;i++) sum+=i;\n// pupil@example.org',
    compilerTexts: ['debug-secret'], ...extra,
  },
});
const target = make(2, 'WA');
const ac = make(3, 'AC', { code: 'for(int i=1;i<=n;i++) sum+=i;' });
const answer = {
  summary: '检查右端点', issues: [{ kind: '漏项', line: 99, anchor: 'i<n', why: '没有累加 n。', check: '手推最小样例。' }],
  comparison: '后一版计入 n。', example: { input: '1', expected: '1', reason: '只有一项。' },
  hint: '从 1 开始时循环几次？', question: '如何取到最后一项？', extra: 'private-extra',
};
function reply(content = JSON.stringify(answer)) {
  return new Response(JSON.stringify({ choices: [{ message: { content, reasoning_content: 'private-thinking' } }] }));
}

test('AI needs server configuration, supported transport and optional teacher membership', () => {
  assert.equal(settings(41, {}), null);
  assert.equal(settings(0, env), null);
  assert.equal(settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_UIDS: '' }), null);
  assert.equal(settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_UIDS: '4, 42' }), null);
  assert.equal(settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_UIDS: '4, 41' }).model, 'test-model');
  for (const url of ['foo', 'file:///local', 'http://remote.example', 'https://user:pass@remote.example', 'https://x.test/?key=1']) {
    assert.equal(settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_URL: url }), null);
  }
  assert.ok(settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_URL: 'http://127.0.0.1:11434/v1/chat/completions' }));
  const endpoint = url => settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_URL: url }).url;
  assert.equal(endpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(endpoint('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(endpoint('https://api.openai.com'), 'https://api.openai.com/chat/completions');
  assert.equal(endpoint('https://api.openai.com/v1/chat/completions/'), 'https://api.openai.com/v1/chat/completions');
});

test('control panel overrides replace environment fields and keep validation on the merged result', () => {
  const override = { url: 'https://panel.example.org/v1', model: 'panel-model', key: 'panel-key', uids: '7, 8' };
  const c = settings(7, {}, override);
  assert.deepEqual(c, { url: 'https://panel.example.org/v1/chat/completions', host: 'panel.example.org', model: 'panel-model', key: 'panel-key' });
  assert.equal(settings(9, {}, override), null);
  assert.equal(resolve({}, override).users, '7, 8');
  const mixed = settings(41, env, { model: 'ui-model' });
  assert.equal(mixed.url, config.url);
  assert.equal(mixed.model, 'ui-model');
  assert.equal(mixed.key, 'not-a-real-key');
  assert.equal(settings(41, env, { url: 'http://remote.example/v1' }), null);
  assert.equal(settings(41, { ...env, HYDRO_STUDY_REVIEW_AI_UIDS: '' }, { uids: '41' }).model, 'test-model');
  assert.deepEqual(settings(41, env, { uids: '' }), config);
});

test('only a readable failed version gets an offer, with a comparable AC preferred', () => {
  const entries = [make(7, 'AC', { lang: 'py' }), make(6, 'AC'), make(5, 'WA', { code: '' }),
    make(4, '?'), ac, target, make(1, 'WA')];
  const report = analyze(entries);
  offerComparisons(report, entries);
  const rows = report.groups[0].rows;
  assert.deepEqual(rows.filter(x => x.diagnosable).map(x => x.id), ['1', '2']);
  assert.equal(rows[1].comparison.id, '3');
  assert.equal(eligible(make(1, 'WA', { code: 'a'.repeat(MAX_CODE + 1) })), false);
  assert.equal(eligible(make(1, 'WA', { code: 'a\n'.repeat(MAX_LINES) })), false);
  assert.doesNotMatch(JSON.stringify(report), /pupil@|sum\+=|judge-secret|debug-secret/);
});

test('outbound allowlist, exact line matching and safe field selection', async () => {
  const send = async (url, req) => {
    assert.equal(url, config.url);
    assert.equal(req.redirect, 'error');
    assert.equal(req.headers.Authorization, 'Bearer not-a-real-key');
    const body = JSON.parse(req.body);
    assert.equal(body.model, 'test-model');
    assert.equal(body.stream, false);
    assert.equal(body.max_completion_tokens, 4096);
    assert.equal(body.max_tokens, undefined);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.match(body.messages[0].content, /JSON/);
    const payload = JSON.parse(body.messages[1].content);
    assert.equal(payload.comparison.when, 'later');
    assert.match(payload.target.source, /2\| for/);
    assert.deepEqual(payload.target.tests, { passed: 3, total: 10 });
    assert.doesNotMatch(req.body, /12345678|classroom|debug-secret|judge-secret|hidden-comment|pupil@example|not-a-real-key/);
    return reply('\x60\x60\x60json\n' + JSON.stringify(answer) + '\n\x60\x60\x60');
  };
  const result = await diagnose(config, 41, target, ac, statements, send);
  assert.equal(result.answer.issues[0].line, 2);
  assert.deepEqual(result.answer.example, answer.example);
  assert.equal(result.answer.comparison, answer.comparison);
  assert.doesNotMatch(JSON.stringify(result), /anchor|i<n|private-extra|private-thinking|sum\+=/);
});

test('ambiguous or invented line evidence is suppressed and missing statements disable counterexamples', async () => {
  const issue = answer.issues[0];
  const fake = { ...answer, issues: [issue, { ...issue, anchor: 'made-up' }, { ...issue, line: 1 }, issue] };
  const input = make(1, 'WA', { code: 'i<n;\ni<n;' });
  const send = async () => reply(JSON.stringify(fake));
  const result = await diagnose(config, 42, input, null, [], send);
  assert.deepEqual(result.answer.issues.map(x => x.line), [null, null, 1]);
  assert.equal(result.answer.comparison, '');
  assert.equal(result.answer.example, undefined);
  const large = [{ ...statements[0], content: '题'.repeat(6100) }];
  const cut = await diagnose(config, 42, input, null, large, send);
  assert.equal(cut.truncated, true);
  assert.equal(cut.answer.example, undefined);
});

test('CE sends a single diagnostic instead of logs, scores or test data', async () => {
  const ce = make(1, 'CE', { compilerTexts: ['notes\nerror: expected declaration\nmore private details'] });
  const result = await diagnose(config, 43, ce, null, statements, async (_, req) => {
    const payload = JSON.parse(JSON.parse(req.body).messages[1].content);
    assert.equal(payload.target.firstError, 'error: expected declaration');
    assert.equal(payload.target.tests, undefined);
    assert.equal(payload.comparison, undefined);
    assert.doesNotMatch(req.body, /more private details|notes/);
    return reply();
  });
  assert.equal(result.answer.example, undefined);
});

test('malformed, oversized, failed or concurrent requests do not reveal provider output or block future work', async () => {
  for (const send of [
    async () => reply('secret'), async () => reply('{}'), async () => reply('x'.repeat(200000)),
    async () => new Response('secret', { status: 429 }), async () => { throw Error('secret'); },
  ]) {
    const result = await diagnose(config, 44, target, null, statements, send);
    assert.ok(result.error);
    assert.doesNotMatch(result.error, /secret/);
  }
  let release;
  const pending = diagnose(config, 44, target, null, statements, () => new Promise(resolve => { release = resolve; }));
  const busy = await diagnose(config, 44, target, null, statements, async () => reply());
  assert.match(busy.error, /正在处理/);
  release(reply());
  assert.ok((await pending).answer);
  assert.ok((await diagnose(config, 44, target, null, statements, async () => reply())).answer);
});

test('pair comparison exposes bounded factual line ranges, including insertion and identical sources', async () => {
  const current = make(2, 'WA', { code: 'same\r\nmissing\r\nend' });
  const before = make(1, 'AC', { code: 'same\nend' });
  const changed = await diagnose(config, 45, current, before, statements, async () => reply());
  assert.deepEqual(changed.changes, { target: [2, 2], comparison: null, identical: false });
  assert.equal(changed.earlier, true);
  assert.deepEqual(changed.targetFacts, { language: 'cpp', verdict: 'WA', tests: { passed: 3, total: 10 } });
  const equal = await diagnose(config, 45, current, make(3, 'AC', { code: 'same\nmissing\nend' }),
    statements, async () => reply());
  assert.equal(equal.changes.identical, true);
  assert.equal(equal.answer.comparison, '');
  assert.equal(equal.earlier, false);
});

test('batched briefs truncate evidence, filter echoed code and cache by content', async () => {
  clearBriefCache();
  const calls = [];
  const send = async (url, req) => {
    assert.equal(url, config.url);
    assert.equal(req.headers.Authorization, 'Bearer not-a-real-key');
    const body = JSON.parse(req.body);
    calls.push(body);
    const data = JSON.parse(body.messages[1].content);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items: data.items.map(i => ({
      id: i.id,
      finding: i.id === 'r1' ? 'int main(){return 0;}' : '判断 ' + i.id,
      advice: '建议 ' + i.id,
      extra: 'ignored',
    })) }) } }] }));
  };
  const long = 'int main(){\n' + 'a'.repeat(BRIEF_SOURCE + 50) + ' // pupil@example.org\n}';
  const items = [
    { id: 'r1', kind: 'submission', title: '求和', tags: ['模拟'], verdict: 'WA', tests: { passed: 1, total: 3 }, source: 'int main(){return 0;}' },
    { id: 'r2', kind: 'submission', title: '排序', verdict: 'CE', source: long, firstError: 'error: expected ;' },
    { id: 'summary', kind: 'summary', pending: 1, context: '待复盘：P1 WA' },
  ];
  const first = await briefs(config, 41, items, { send });
  assert.equal(calls.length, 1);
  const payload = calls[0];
  assert.equal(payload.stream, false);
  assert.equal(payload.max_completion_tokens, 1024);
  assert.deepEqual(payload.response_format, { type: 'json_object' });
  assert.match(payload.messages[0].content, /JSON/);
  const sent = JSON.parse(payload.messages[1].content).items;
  assert.equal(sent.length, 3);
  assert.equal(sent[1].source.length, BRIEF_SOURCE);
  assert.equal(sent[1].sourceTruncated, true);
  assert.equal(sent[1].firstError, 'error: expected ;');
  assert.doesNotMatch(payload.messages[1].content, /pupil@example/);
  assert.deepEqual(first.r1, { finding: '', advice: '建议 r1' });
  assert.deepEqual(first.r2, { finding: '判断 r2', advice: '建议 r2' });
  assert.deepEqual(first.summary, { finding: '判断 summary', advice: '建议 summary' });

  // Repeated content is served from cache; only new items are sent.
  const again = await briefs(config, 41, items, { send });
  assert.equal(calls.length, 1);
  assert.deepEqual(again.r2, first.r2);
  const extra = await briefs(config, 41, [...items, { id: 't0', kind: 'topic', name: '排序', pending: 1 }], { send });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].messages[1].content).items.length, 1);
  assert.equal(extra.t0.finding, '判断 t0');

  // Cache can be disabled; failures and empty input fall back quietly.
  await briefs(config, 41, items, { cacheMinutes: 0, send });
  assert.equal(calls.length, 3);
  const failing = await briefs(config, 42, [{ id: 'x', kind: 'topic', name: '新' }], { send: async () => new Response('bad', { status: 500 }) });
  assert.deepEqual(failing, {});
  assert.deepEqual(await briefs(config, 43, 'not-an-array', { send }), {});
  clearBriefCache();
});

test('deep diagnosis reuses cached results for identical evidence and can be disabled', async () => {
  clearBriefCache();
  const calls = [];
  const send = async (url, req) => {
    calls.push(req.body);
    return reply();
  };
  const first = await diagnose(config, 46, target, ac, statements, send);
  assert.equal(calls.length, 1);
  const second = await diagnose(config, 46, target, ac, statements, send);
  assert.equal(calls.length, 1);
  assert.deepEqual(second, first);
  await diagnose(config, 46, target, null, statements, send);
  assert.equal(calls.length, 2);
  await diagnose(config, 47, target, ac, statements, send, { cacheMinutes: 0 });
  assert.equal(calls.length, 3);
  clearBriefCache();
});
