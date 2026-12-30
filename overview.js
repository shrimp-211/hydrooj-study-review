'use strict';

const OVERVIEW_LIMIT = 1000;
const filters = {
  '': ['全部', () => true],
  pending: ['待复盘', g => g.outcome === 'pending'],
  regressed: ['通过后再出错', g => g.regressed],
  repeated: ['连续同类错误', g => g.repeated >= 2],
  passed: ['已通过', g => g.outcome === 'passed'],
  unknown: ['暂无有效结果', g => g.outcome === 'unknown'],
};

// Keep the same visible endpoints across filter changes, problem pages and
// exports. Each request still checks access and resolves current verdicts.
function range(entries) {
  return entries.length ? [entries.at(-1).record._id, entries[0].record._id].join('-') : '';
}

function overviewPage(report, entries, latest, options, truncated) {
  const { state, part } = options;
  const span = options.span || range(entries);
  const base = { ...latest, view: 'overview', span };
  const selected = report.groups.filter(filters[state][1]);
  const size = +latest.size;
  const pages = Math.max(1, Math.ceil(selected.length / size));
  const current = Math.min(part, pages);
  const start = (current - 1) * size;
  const tabs = Object.entries(filters).map(([key, [name, match]]) => ({
    name, count: report.groups.filter(match).length, active: key === state, query: { ...base, state: key },
  }));
  const rows = selected.slice(start, start + size).map(g => ({
    ...g, detail: { ...latest, focus: g.docId, span, state, part: current },
  }));
  const { groups, ...summary } = report;
  return {
    summary, rows, tabs, current, pages, truncated, limit: OVERVIEW_LIMIT, pinned: !!options.span,
    matched: selected.length, stateLabel: filters[state][0], totalProblems: groups.length,
    refresh: { ...latest, view: 'overview' },
    previous: current > 1 ? { ...base, state, part: current - 1 } : null,
    next: current < pages ? { ...base, state, part: current + 1 } : null,
    csv: selected.length ? { ...base, state, format: 'csv' } : null,
  };
}

function cell(value) {
  let s = String(value).replace(/[\x00-\x1f\x7f]/g, ' ');
  if (/^[\s\u200b-\u200f]*[=+\-@＝＋－＠]/u.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

function toCsv(groups, state) {
  const rows = [['题号', '状态', '总提交', 'AC 次数', '未计成败', '最新有效结果', '最新有效提交（北京时间）',
    '连续未通过', '末尾连续同类错误', '改对次数', '下一步']];
  for (const g of groups.filter(filters[state][1])) {
    rows.push([g.pid, g.label, g.total, g.accepted, g.unknown, g.latest, g.date,
      g.streak, g.repeated, g.corrections, g.action]);
  }
  return rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

module.exports = { OVERVIEW_LIMIT, filters, range, overviewPage, toCsv };
