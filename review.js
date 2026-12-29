'use strict';

const { groupAttempts, outcome, byOutcome, topicEvidence } = require('./outcomes');
const { practice } = require('./practice');

const MAX_SOURCE = 32768;
const UTC_OFFSET_MS = 8 * 3600000;

function localTime(id) {
  return new Date(id.getTimestamp().getTime() + UTC_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

const guidance = {
  boundary: ['临界值与循环边界', '分别手推小于、等于和大于边界的输入，解释循环最后一次访问的位置。', '换一道区间统计题，先说清端点是否包含，再提交并解释反例。'],
  width: ['整数范围与中间结果', '计算结果上界和每次乘法的上界，检查是否在运算前就需要提升类型。', '做一道大数累加变式，写出最大合法输入及预期输出。'],
  logic: ['逻辑条件', '列出两个子条件的四种真假组合，逐一核对分支。', '构造仅一个子条件为真的输入，解释与、或的差别。'],
  equality: ['赋值与判等', '检查条件表达式是否改写了变量，跟踪分支前后的值。', '分别用相等和不相等的输入验证，解释赋值与判等的结果。'],
  header: ['头文件与依赖', '检查首条报错中的头文件名、路径和评测语言。', '在相同语言标准下用最少依赖完成编译。'],
  declaration: ['声明与作用域', '在编译器指出的位置查找变量声明、拼写和作用域。', '重写含嵌套分支的统计程序，能说明每个变量的作用范围。'],
  syntax: ['语句结构', '根据第一条编译错误回看前一行，配对括号并核对分号。', '独立完成两段控制流代码，提交前先在本地编译。'],
  types: ['类型与函数参数', '列出实参、形参、表达式与返回值的类型。', '完成一道混合运算题并解释类型转换对结果的影响。'],
  CE: ['编译与定位报错', '从首条编译错误开始，一次只改一个问题。', '独立解释一条编译错误并复现修复过程。'],
  WA: ['结果核对与反例', '核对输入输出格式，手算最小输入、临界值和重复值，找出最先偏离预期的状态。', '换一道同类新题，先写三组自测及预期输出，再提交。'],
  RE: ['运行安全', '检查下标、除零、递归终止条件，用最小输入复现。', '画出下标或调用轨迹，再用两组极端输入验证。'],
  TLE: ['循环终止与复杂度', '确认每轮都接近退出条件，再按最大输入估算运算次数。', '在更大规模的同类题中比较两种算法的运算量。'],
  MLE: ['空间预算', '估算数组字节数，检查重复分配、递归深度。', '在新题先估算峰值内存，再对照评测结果。'],
  OLE: ['输出量', '检查调试输出和输出循环的结束条件。', '预测两组不同规模输入下的输出行数并核对。'],
  PE: ['输出规范', '核对分隔符、换行、精度及多余输出。', '用两组多行样例逐字符对照预期输出。'],
};

function compilerKey(texts) {
  const first = (Array.isArray(texts) ? texts.slice(0, 4) : [])
    .filter(x => typeof x === 'string').map(x => x.slice(0, 8192)).join('\n').slice(0, 8192)
    .split('\n').find(line => /error:|错误[:：]/i.test(line)) || '';
  if (/no such file or directory|file not found|找不到.*文件/i.test(first)) return 'header';
  if (/not declared|undeclared|not defined|未声明/i.test(first)) return 'declaration';
  if (/cannot convert|no matching function|invalid operands|类型不匹配/i.test(first)) return 'types';
  if (/expected|syntaxerror|缺少/i.test(first)) return 'syntax';
  return 'CE';
}

function source(r) {
  return typeof r.code === 'string' && r.code.length <= MAX_SOURCE ? r.code : '';
}

function features(code) {
  // Lexical indicators only; remove comments and quoted literals before counting.
  const s = code.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, ' ');
  return [
    ['循环', /\b(?:for|while)\s*\(/], ['下标或数组声明', /\w\s*\[/],
    ['排序函数', /\b(?:stable_)?sort\s*\(/], ['二分库函数', /\b(?:lower_bound|upper_bound|binary_search)\s*\(/],
    ['集合容器', /\b(?:unordered_)?(?:multi)?set\s*</], ['双端队列', /\bdeque\s*</],
    ['最大公约数函数', /\b(?:__)?gcd\s*\(/], ['累加函数', /\b(?:accumulate|partial_sum)\s*\(/],
    ['队列', /\b(?:priority_)?queue\s*</], ['栈', /\bstack\s*</], ['映射容器', /\b(?:unordered_)?map\s*</],
  ].filter(([, regex]) => regex.test(s)).map(([label]) => label);
}

function singleEdit(oldCode, newCode) {
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\blong\s+long\b|\w+|<<|>>|&&|\|\||[!<>=]=|\S/g;
  const a = oldCode.match(tokens) || [], b = newCode.match(tokens) || [];
  if (a.length !== b.length) return null;
  const i = a.findIndex((v, j) => v !== b[j]);
  if (i < 0 || a.some((v, j) => j !== i && v !== b[j])) return null;
  if (a[i] === '=' && b[i] === '==') return { key: 'equality', label: '= → ==' };
  if (['&&', '||'].includes(a[i]) && ['&&', '||'].includes(b[i])) {
    return { key: 'logic', label: a[i] + ' → ' + b[i] };
  }
  const ops = ['<', '>', '<=', '>=', '==', '!='];
  if (ops.includes(a[i]) && ops.includes(b[i])) return { key: 'boundary', label: `${a[i]} → ${b[i]}` };
  if (a[i] === 'int' && /^long\s+long$/.test(b[i])) return { key: 'width', label: 'int → long long' };
  return null;
}

function change(prev, r) {
  if (!source(r)) return '源码不可用或超过分析上限';
  if (!prev) return '本页最早一次';
  if (!source(prev) || prev.lang !== r.lang) return '缺少可比版本';
  if (prev.code === r.code) return '源码未变化';
  const a = prev.code.split('\n'), b = r.code.split('\n');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return `首处变化：第 ${i + 1} 行`;
}

function validTests(r, status) {
  return !['?', 'CE'].includes(status) && Number.isSafeInteger(r.testTotal) && r.testTotal > 0
    && Number.isSafeInteger(r.testPassed) && r.testPassed >= 0 && r.testPassed <= r.testTotal;
}

function feedback(prev, current) {
  if (!prev || prev.record.lang !== current.record.lang) return '';
  const a = prev.record, b = current.record;
  if (['?', 'CE'].includes(prev.status) || ['?', 'CE'].includes(current.status)) return '';
  if (source(a) && a.code === b.code && current.status === prev.status && current.status !== 'AC') {
    return '相邻两次源码和错误状态均相同，先用本地用例复现。';
  }
  if (!validTests(a, prev.status) || !validTests(b, current.status) || a.testTotal !== b.testTotal) return '';
  const delta = b.testPassed - a.testPassed;
  if (!delta) return '';
  return '比上一版' + (delta > 0 ? '多' : '少') + '通过 ' + Math.abs(delta) + ' 个测试点。';
}

function describe(attempts, result) {
  const { last, lastPass, priorError, correction, streak, repeated, regressed, corrections } = result;
  const current = attempts[last];
  const p = attempts[0].problem;
  const g = {
    docId: p.docId, pid: p.pid || String(p.docId), title: p.title,
    outcome: result.outcome, label: result.label, regressed, streak, repeated, corrections,
    total: attempts.length, accepted: result.accepted, unknown: result.unknown,
    latest: current?.status || '?', date: current ? localTime(current.record._id) : '',
    preview: (attempts.length > 6 ? '… → ' : '') + attempts.slice(-6).map(a => a.status).join(' → '),
  };
  if (!current) {
    g.reason = '没有可用的评测结论';
    g.action = '等评测完成或核对系统状态。';
    return g;
  }
  g.example = String(current.record._id);
  const exercise = practice(p.tag);
  if (streak) {
    g.reason = (regressed ? '曾通过，' : '') + '连续 ' + streak + ' 次未通过';
    if (repeated > 1) g.reason += '，最近 ' + repeated + ' 次均为 ' + current.status;
    if (regressed) g.baseline = String(attempts[lastPass].record._id);
    const prompt = exercise && current.status === 'WA'
      ? '用「' + exercise.tag + '」小练习复测。' + exercise.question
      : guidance[current.status][1];
    g.action = (regressed ? '对照上次 AC 的版本。' : '') + prompt;
  } else if (corrections) {
    g.reason = '有 ' + corrections + ' 次从错误改到通过';
    g.baseline = String(attempts[priorError].record._id);
    g.example = String(attempts[correction].record._id);
    g.action = exercise ? exercise.question : guidance[attempts[priorError].status][2];
  } else {
    g.reason = '样本中有效提交均通过';
    g.action = exercise?.question || '请学生解释解法、边界条件与复杂度。';
  }
  return g;
}

function count(map, key, ac) {
  if (!map.has(key)) map.set(key, { name: key, total: 0, passed: 0 });
  const item = map.get(key);
  item.total++;
  if (ac) item.passed++;
}

// Input is ordered newest first; each distinct problem contributes at most once per signal.
function analyze(input, { overview = false } = {}) {
  const issues = new Map(), tags = new Map(), signals = new Map();
  const report = {
    total: 0, passed: 0, recovered: 0, pending: 0, regressed: 0, unjudged: 0,
    unknown: 0, readable: 0, groups: [],
  };
  if (input.length) {
    report.start = localTime(input.at(-1).record._id);
    report.end = localTime(input[0].record._id);
  }
  const timelines = groupAttempts(input).map(attempts => ({ attempts, result: outcome(attempts) }));
  report.topics = topicEvidence(timelines);
  for (const t of report.topics) {
    if (t.pending || t.solved) t.exercise = practice([t.name]);
  }
  for (const { attempts, result } of timelines) {
    const { last, accepted, recovered, regressed } = result;
    report.total += attempts.length;
    report.unknown += result.unknown;
    if (accepted) report.passed++;
    if (recovered) report.recovered++;
    if (regressed) report.regressed++;
    if (result.outcome === 'pending') report.pending++;
    if (last < 0) report.unjudged++;
    const g = describe(attempts, result);
    report.groups.push(g);
    if (overview) continue;

    g.rows = [];
    const p = attempts[0].problem;
    const used = new Map(), failed = new Set();
    for (const [i, { record: r, status }] of attempts.entries()) {
      const next = attempts[i + 1];
      const code = source(r);
      const cpp = /^(?:cpp|cc|c\+\+|c(?:\d+)?$|g\+\+)/i.test(r.lang);
      const clues = code && cpp ? features(code) : [];
      if (code) report.readable++;
      for (const name of clues) used.set(name, used.get(name) || status === 'AC');
      const row = {
        id: String(r._id), date: localTime(r._id),
        status, lang: r.lang, score: status !== '?' && Number.isFinite(r.score) ? r.score : '—',
        tests: validTests(r, status) ? `${r.testPassed}/${r.testTotal}` : '—',
        change: change(attempts[i - 1]?.record, r), features: clues.join('、'),
        feedback: feedback(attempts[i - 1], attempts[i]),
      };
      if (guidance[status]) {
        let key = status === 'CE' ? compilerKey(r.compilerTexts) : status;
        if (cpp && code && ['WA', 'RE', 'TLE'].includes(status) && next?.status === 'AC'
            && next.record.lang === r.lang && source(next.record)) {
          const edit = singleEdit(code, next.record.code);
          if (edit) {
            key = edit.key;
            row.clue = `下一版通过，词法对比仅发现 ${edit.label}，请核对原因。`;
          }
        }
        const [name, tip, check] = guidance[key];
        row.direction = name;
        if (i === last && status === 'CE') g.action = (regressed ? '对照上次 AC 的版本。' : '') + tip;
        if (i === result.priorError && !result.streak && (row.clue || status === 'CE')) g.action = check;
        if (!issues.has(key)) issues.set(key, { name, tip, check, count: 0, problems: 0, pending: 0, example: row.id });
        const item = issues.get(key);
        item.count++;
        if (!failed.has(key)) item.problems++;
        failed.add(key);
        if (i === last) {
          if (!item.pending) item.example = row.id;
          item.pending++;
        }
      }
      g.rows.push(row);
    }
    for (const name of new Set(Array.isArray(p.tag) ? p.tag : [])) count(tags, name, accepted > 0);
    for (const [name, ac] of used) count(signals, name, ac);
    g.sequence = g.rows.map(x => x.status).join(' → ');
  }
  report.solved = report.passed - report.regressed;
  // Ties keep the newest problem first.
  report.groups.sort(byOutcome);
  report.focus = [...issues.values()].sort((a, b) => b.pending - a.pending || b.problems - a.problems);
  report.tags = [...tags.values()];
  report.signals = [...signals.values()];
  report.summary = `${report.total} 次提交，涉及 ${report.groups.length} 题。${report.passed} 题有通过记录，其中 ${report.recovered} 题先错后通过。${report.pending} 题最近一次有效评测仍有错误。`;
  report.next = report.pending ? '先重现最近仍有错误的题目，核对反例后再提交。'
    : report.recovered ? '样本中出现过的错误都已有后续通过记录，可换一道同类题验证。'
    : report.passed ? '换一道同类新题，要求先解释边界和复杂度，独立实现后隔周复测。' : '有效证据不足，请核对范围或等待评测完成。';
  return report;
}

function toText(r) {
  const lines = ['学情复盘 · 当前样本（不代表完整历史或独立掌握程度）', r.summary,
    `最近有效结果为通过 ${r.solved} 题，通过后再出错 ${r.regressed} 题，暂无有效结果 ${r.unjudged} 题。`,
    `可分析源码 ${r.readable} 条，未计成败 ${r.unknown} 条。`, r.next];
  for (const f of r.focus) lines.push('', `${f.name}：${f.problems} 题 / ${f.count} 次，待复盘 ${f.pending} 题`, `练习：${f.tip}`, `验收：${f.check}`);
  lines.push('', '题目标签（有通过记录的题数 / 涉及题数）');
  for (const t of r.tags) lines.push(`${t.name}：${t.passed}/${t.total}`);
  lines.push('', '按标签复核（仅依据样本内的先后顺序）');
  for (const t of r.topics) {
    const evidence = t.examples.map(e => e.pid + ' ' + e.status).join(t.pending ? '、' : ' → ');
    lines.push(t.name + '：' + t.label + '，待复盘 ' + t.pending + ' 题。' + t.action, evidence);
    if (t.exercise) lines.push('复测：' + t.exercise.question, '验收：' + t.exercise.check);
  }
  lines.push('', 'C/C++ 代码线索（含该线索的通过题数 / 涉及题数）');
  for (const t of r.signals) lines.push(`${t.name}：${t.passed}/${t.total}`);
  lines.push('', '按题复盘（旧 → 新，? 不计成败）');
  for (const g of r.groups) lines.push(`${g.pid}（${g.label}）：${g.sequence}`, `${g.reason}。${g.action}`);
  return lines.join('\r\n');
}

module.exports = { analyze, toText, localTime, MAX_SOURCE, UTC_OFFSET_MS };
