'use strict';

const MAX_SOURCE = 32768;
const guidance = {
  boundary: ['临界值与循环边界', '分别手推小于、等于和大于边界的输入，解释循环最后一次访问的位置。', '换一道区间统计题，先说清端点是否包含，再提交并解释反例。'],
  width: ['整数范围与中间结果', '计算结果上界和每次乘法的上界，检查是否在运算前就需要提升类型。', '做一道大数累加变式，写出最大合法输入及预期输出。'],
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
  const first = (texts || []).filter(x => typeof x === 'string').join('\n').slice(0, 8192)
    .split('\n').find(line => /error:|错误[:：]/i.test(line)) || '';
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
  const s = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, ' ');
  return [
    ['循环', /\b(?:for|while)\s*\(/], ['下标或数组声明', /\w\s*\[/],
    ['排序函数', /\b(?:stable_)?sort\s*\(/], ['二分库函数', /\b(?:lower_bound|upper_bound|binary_search)\s*\(/],
    ['队列', /\b(?:priority_)?queue\s*</], ['栈', /\bstack\s*</], ['映射容器', /\b(?:unordered_)?map\s*</],
  ].filter(([, regex]) => regex.test(s)).map(([label]) => label);
}

function singleEdit(oldCode, newCode) {
  const tokens = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\blong\s+long\b|\w+|<<|>>|[!<>=]=|\S/g;
  const a = oldCode.match(tokens) || [], b = newCode.match(tokens) || [];
  if (a.length !== b.length) return null;
  const i = a.findIndex((v, j) => v !== b[j]);
  if (i < 0 || a.some((v, j) => j !== i && v !== b[j])) return null;
  const ops = ['<', '>', '<=', '>=', '==', '!='];
  if (ops.includes(a[i]) && ops.includes(b[i])) return { key: 'boundary', label: `${a[i]} → ${b[i]}` };
  if (a[i] === 'int' && b[i] === 'long long') return { key: 'width', label: 'int → long long' };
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

function count(map, key, ac) {
  if (!map.has(key)) map.set(key, { name: key, total: 0, passed: 0 });
  const item = map.get(key);
  item.total++;
  if (ac) item.passed++;
}

// Input is ordered newest first; each distinct problem contributes at most once per signal.
function analyze(input) {
  const grouped = new Map(), issues = new Map(), tags = new Map(), signals = new Map(), seen = new Set();
  for (const entry of input) {
    const { record: r } = entry;
    if (seen.has(String(r._id))) continue;
    seen.add(String(r._id));
    if (!grouped.has(r.pid)) grouped.set(r.pid, []);
    grouped.get(r.pid).unshift(entry);
  }
  const report = { total: seen.size, passed: 0, recovered: 0, pending: 0, unknown: 0, readable: 0, groups: [] };
  for (const attempts of grouped.values()) {
    const p = attempts[0].problem;
    const g = { pid: p.pid || String(p.docId), title: p.title, rows: [] };
    const used = new Map(), failed = new Set();
    let passed = false, recovered = false;
    for (const [i, { record: r, status, accepted }] of attempts.entries()) {
      const next = attempts[i + 1];
      const code = source(r);
      const cpp = /^(?:cpp|cc|c\+\+|c(?:\d+)?$|g\+\+)/i.test(r.lang);
      const clues = code && cpp ? features(code) : [];
      if (code) report.readable++;
      for (const name of clues) used.set(name, used.get(name) || status === 'AC');
      const tests = r.testCases || [];
      const row = {
        id: String(r._id), date: r._id.getTimestamp().toISOString().slice(0, 19).replace('T', ' '),
        status, lang: r.lang, score: Number.isFinite(r.score) ? r.score : '—',
        tests: tests.length ? `${tests.filter(t => t.status === accepted).length}/${tests.length}` : '—',
        change: change(attempts[i - 1]?.record, r), features: clues.join('、'),
      };
      if (status === '?') report.unknown++;
      if (status === 'AC') {
        passed = true;
        if (failed.size) recovered = true;
      } else if (guidance[status]) {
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
        if (!issues.has(key)) issues.set(key, { name, tip, check, count: 0, problems: 0, pending: 0, example: row.id });
        const item = issues.get(key);
        item.count++;
        if (!failed.has(key)) item.problems++;
        failed.add(key);
        if (!next) {
          item.pending++;
          item.example = row.id;
          report.pending++;
        }
      }
      g.rows.push(row);
    }
    if (passed) report.passed++;
    if (recovered) report.recovered++;
    for (const name of new Set(p.tag || [])) count(tags, name, passed);
    for (const [name, ac] of used) count(signals, name, ac);
    g.sequence = g.rows.map(x => x.status).join(' → ');
    report.groups.push(g);
  }
  report.focus = [...issues.values()].sort((a, b) => b.pending - a.pending || b.problems - a.problems);
  report.tags = [...tags.values()];
  report.signals = [...signals.values()];
  report.summary = `${report.total} 次提交，涉及 ${report.groups.length} 题。${report.passed} 题有通过记录，其中 ${report.recovered} 题先错后通过。${report.pending} 题本页最后一次仍有错误。`;
  report.next = report.focus.length ? '先复盘以下问题，再用不同背景的新题验证。'
    : report.passed ? '换一道同类新题，要求先解释边界和复杂度，独立实现后隔周复测。' : '有效证据不足，请核对范围或等待评测完成。';
  return report;
}

function toText(r) {
  const lines = ['学情复盘 · 当前样本（不代表完整历史或独立掌握程度）', r.summary,
    `可分析源码 ${r.readable} 条，未计成败 ${r.unknown} 条。`, r.next];
  for (const f of r.focus) lines.push('', `${f.name}：${f.problems} 题 / ${f.count} 次`, `练习：${f.tip}`, `验收：${f.check}`);
  lines.push('', '题目标签（有通过记录的题数 / 涉及题数）');
  for (const t of r.tags) lines.push(`${t.name}：${t.passed}/${t.total}`);
  lines.push('', '按题复盘（旧 → 新）');
  for (const g of r.groups) lines.push(`${g.pid}：${g.sequence}`);
  return lines.join('\r\n');
}

module.exports = { analyze, toText, MAX_SOURCE };
