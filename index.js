'use strict';

const {
  Handler, PERM, PRIV, STATUS, ObjectId, PermissionError, UserNotFoundError, ValidationError,
  UserModel, ProblemModel, RecordModel, ContestModel, SystemModel,
} = require('hydrooj');
const { createHash } = require('node:crypto');
const { analyze, toText } = require('./review');
const { parseQuery, parseDiagnosis, metadata, projection } = require('./query');
const { OVERVIEW_LIMIT, range, overviewPage, toCsv } = require('./overview');
const ai = require('./diagnosis');
const config = require('./config');
const store = require('./store');

// Addons load site-wide. Keep both navigation and direct requests scoped to this domain.
const problemFields = ['docId', 'domainId', 'title', 'pid', 'tag', 'hidden', 'owner', 'maintainer'];
const required = [PERM.PERM_VIEW_PROBLEM, PERM.PERM_VIEW_RECORD, PERM.PERM_READ_RECORD_CODE];
const verdicts = new Map([
  [STATUS.STATUS_ACCEPTED, 'AC'], [STATUS.STATUS_WRONG_ANSWER, 'WA'],
  [STATUS.STATUS_COMPILE_ERROR, 'CE'], [STATUS.STATUS_RUNTIME_ERROR, 'RE'],
  [STATUS.STATUS_TIME_LIMIT_EXCEEDED, 'TLE'], [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, 'MLE'],
  [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED, 'OLE'], [STATUS.STATUS_FORMAT_ERROR, 'PE'],
]);
const AI_ERRORS = {
  noai: '未配置 AI 服务，无法生成 AI 诊断。',
  fail: 'AI 生成失败或返回格式无效，请稍后重试。',
  missing: '该条目的源码不可用或已变化，无法生成 AI 诊断。',
};
const STORE_KINDS = { r: 'submission', s: 'summary', f: 'focus', t: 'topic' };

function storedConfig() {
  return config.normalize(SystemModel.get(config.KEY));
}

function defaultDomain() {
  return (process.env.HYDRO_STUDY_REVIEW_DOMAIN || 'demo').trim().toLowerCase();
}

function activeDomain(c) {
  return c.domain || defaultDomain();
}

function enabled(handler, c) {
  const id = handler.domain?._id;
  const domain = activeDomain(c);
  return !!domain && id?.toLowerCase() === domain && handler.args?.domainId === id;
}

// Teachers hold all three permissions. With students enabled, signed-in users who
// can view problems get a restricted view of their own records only.
function roleOf(handler, c) {
  if (!enabled(handler, c)) return '';
  if (required.every(permission => handler.user.hasPerm(permission))) return 'teacher';
  if (c.students && handler.user._id > 0
      && handler.user.hasPriv(PRIV.PRIV_USER_PROFILE)
      && handler.user.hasPerm(PERM.PERM_VIEW_PROBLEM)) return 'student';
  return '';
}

function navVisible(handler, c) {
  return !!c.nav && !!roleOf(handler, c);
}

function describe(c) {
  const effective = ai.resolve(process.env, c.ai);
  return {
    domain: activeDomain(c),
    defaultDomain: defaultDomain(),
    ai: effective ? {
      host: effective.host, model: effective.model,
      whitelist: effective.users === undefined ? '不限制' : (effective.users.trim() || '空（无人可用）'),
    } : null,
  };
}

function testSummary(record, status) {
  return !['?', 'CE'].includes(status)
    && Number.isSafeInteger(record.testTotal) && record.testTotal > 0
    && Number.isSafeInteger(record.testPassed) && record.testPassed >= 0 && record.testPassed <= record.testTotal
    ? { passed: record.testPassed, total: record.testTotal } : undefined;
}

function submissionItem(entry, extra = {}) {
  const { record, status, problem } = entry;
  return {
    id: 'item', kind: 'submission',
    title: problem?.title, tags: Array.isArray(problem?.tag) ? problem.tag : [],
    verdict: status,
    score: status !== '?' && status !== 'CE' && Number.isFinite(record.score) ? record.score : undefined,
    tests: testSummary(record, status),
    source: typeof record.code === 'string' ? record.code : '',
    firstError: status === 'CE' ? ai.compilerExcerpt(record) : undefined,
    sequence: extra.sequence || '',
  };
}

function summaryItem(report) {
  const pending = report.groups.filter(g => g.outcome === 'pending').slice(0, 5)
    .map(g => (g.pid + ' ' + g.preview).slice(0, 100));
  return {
    id: 'item', kind: 'summary', pending: report.pending, count: report.groups.length,
    context: pending.length ? '待复盘：' + pending.join('；') : report.next,
  };
}

function focusItem(f) {
  return { id: 'item', kind: 'focus', name: f.name, pending: f.pending, problems: f.problems, count: f.count };
}

function topicItem(t) {
  return {
    id: 'item', kind: 'topic', name: t.name, status: t.label,
    pending: t.pending, total: t.total, solved: t.solved,
    examples: t.examples.slice(0, 3).map(e => e.pid + ' ' + e.status).join('、'),
  };
}

function usableSource(record) {
  return typeof record.code === 'string' && !!record.code.trim();
}

// Stored AI items are keyed by content, not by teacher: submissions by record
// id, page-level items by the normalized view scope.
function scopeKeyFor(handler, options, target) {
  const f = options.fields;
  const scope = {
    d: handler.domain._id, u: target._id, t: f.tid, p: f.pid || options.focus || '',
    f: f.from, to: f.to, v: options.overview ? 'o' : 'd',
    sp: options.span, b: options.before, a: options.after,
  };
  return createHash('sha1').update(JSON.stringify(scope)).digest('hex').slice(0, 16);
}

function storedBrief(docs, key) {
  const content = key ? docs.get(key)?.content : null;
  return content && (content.finding || content.advice)
    ? { finding: content.finding || '', advice: content.advice || '' } : null;
}

function detailAiItems(report, entries, scopeKey) {
  const items = new Map();
  report.aiKey = 's:' + scopeKey;
  items.set(report.aiKey, summaryItem(report));
  const byId = new Map(entries.map(e => [String(e.record._id), e]));
  for (const g of report.groups) {
    for (const row of g.rows) {
      if (['AC', '?'].includes(row.status)) continue;
      const entry = byId.get(row.id);
      if (!entry || !usableSource(entry.record)) continue;
      const key = 'r:' + row.id;
      if (!items.has(key)) items.set(key, submissionItem(entry, { sequence: g.preview }));
      row.aiKey = key;
    }
    const lastFailed = [...g.rows].reverse().find(r => r.aiKey);
    if (lastFailed) g.aiKey = lastFailed.aiKey;
  }
  for (const f of report.focus) {
    f.aiKey = 'f:' + scopeKey + ':' + f.name;
    items.set(f.aiKey, focusItem(f));
  }
  for (const t of report.topics) {
    t.aiKey = 't:' + scopeKey + ':' + t.name;
    items.set(t.aiKey, topicItem(t));
  }
  return items;
}

function overviewKeys(view, scopeKey) {
  const o = view.overview;
  o.summary.aiKey = 's:' + scopeKey;
  const keys = [o.summary.aiKey];
  for (const row of o.rows) {
    if (row.outcome !== 'pending' || !row.example) continue;
    row.aiKey = 'r:' + row.example;
    keys.push(row.aiKey);
  }
  for (const t of o.summary.topics || []) {
    t.aiKey = 't:' + scopeKey + ':' + t.name;
    keys.push(t.aiKey);
  }
  return keys;
}

// Rebuild the evidence for one overview item on demand; only a clicked
// submission loads source.
async function overviewItemFor(handler, entries, report, view, scopeKey, key) {
  const keys = overviewKeys(view, scopeKey);
  if (!keys.includes(key)) return null;
  const o = view.overview;
  if (key === o.summary.aiKey) return summaryItem(report);
  if (key.startsWith('t:')) {
    const t = (o.summary.topics || []).find(x => x.aiKey === key);
    return t ? topicItem(t) : null;
  }
  const row = o.rows.find(r => r.aiKey === key);
  if (!row) return null;
  const problems = new Map(entries.map(e => [String(e.problem.docId), e.problem]));
  const records = await RecordModel.getMulti(handler.domain._id,
    { _id: { $in: [new ObjectId(row.example)] } }, { maxTimeMS: 5000 })
    .sort('_id', -1).limit(1).project(projection).toArray();
  const record = records[0];
  if (!record || !usableSource(record)) return null;
  return submissionItem({ record, problem: problems.get(String(row.docId)), status: row.latest },
    { sequence: row.preview });
}

async function activity(handler, domainId, tid) {
  if (!tid) return null;
  const doc = await ContestModel.get(domainId, new ObjectId(tid));
  const deny = () => { throw new PermissionError('study_review'); };
  if (!doc || !ContestModel.isDone(doc) || ContestModel.isLocked(doc) || doc.allowTeam) deny();
  const homework = doc.rule === 'homework';
  handler.checkPerm(homework ? PERM.PERM_VIEW_HOMEWORK : PERM.PERM_VIEW_CONTEST);
  const hidden = homework ? PERM.PERM_VIEW_HIDDEN_HOMEWORK : PERM.PERM_VIEW_HIDDEN_CONTEST;
  if (doc.assign?.length && !handler.user.own(doc) && !handler.user.hasPerm(hidden)) {
    const groups = await UserModel.listGroup(domainId, handler.user._id);
    if (!groups.some(g => doc.assign.includes(g.name))) deny();
  }
  if (!ContestModel.canShowScoreboard.call(handler, doc, true) || !ContestModel.canShowRecord.call(handler, doc, true)) deny();
  return doc;
}

// The overview works from verdicts alone. In detail mode fetch IDs first,
// then load bounded source and diagnostics only for visible problems.
async function page(handler, target, task, options) {
  const domainId = handler.domain._id;
  const { fields: { tid, pid, size }, bounds, before, after, overview, focus } = options;
  const limit = overview ? OVERVIEW_LIMIT : +size;
  const query = { uid: target._id, contest: task ? task.docId : null, hackTarget: { $exists: false } };
  if (Object.keys(bounds).length) query._id = bounds;
  const canRead = p => p?.domainId === domainId && ProblemModel.canViewBy(p, handler.user);
  let problems;
  if (pid || focus) {
    const fields = options.rid ? [...problemFields, 'content', 'html'] : problemFields;
    const problem = await ProblemModel.get(domainId, pid || focus, fields);
    if (!canRead(problem) || (focus && +focus !== problem.docId)) return { entries: [] };
    query.pid = problem.docId;
    problems = { [problem.docId]: problem };
  }

  const rows = await RecordModel.getMulti(domainId, query, { maxTimeMS: 5000 })
    .sort('_id', after ? 1 : -1).limit(limit + 1).project(overview ? metadata : { _id: 1, pid: 1 }).toArray();
  const more = rows.length > limit;
  if (more) rows.pop();
  if (after) rows.reverse();
  const result = { entries: [], truncated: overview && more };
  if (!rows.length) return result;
  if (!overview && (after || more)) result.older = String(rows.at(-1)._id);
  if (before || (after && more)) result.newer = String(rows[0]._id);

  if (!problems) {
    problems = await ProblemModel.getList(domainId, [...new Set(rows.map(r => r.pid))],
      handler.user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || handler.user._id, false, problemFields, true);
  }
  const allowed = rows.filter(r => canRead(problems[r.pid]));
  if (!allowed.length) return result;
  let records = allowed;
  if (!overview) {
    const details = { ...query, _id: { $in: allowed.map(r => r._id) } };
    records = await RecordModel.getMulti(domainId, details, { maxTimeMS: 5000 })
      .sort('_id', -1).limit(limit).project(projection).toArray();
  }
  for (let record of records) {
    const problem = problems[record.pid];
    if (record.uid !== target._id || record.domainId !== domainId || String(record.contest ?? '') !== tid) continue;
    if (!canRead(problem) || problem.docId !== record.pid) continue;
    if (task) record = ContestModel.applyProjection(task, record, handler.user);
    const status = record.status == null ? '?' : verdicts.get(record.status) || '?';
    result.entries.push({ record, problem, status });
  }
  return result;
}

function authorize(handler, c) {
  const role = roleOf(handler, c);
  if (!role) throw new PermissionError('study_review');
  handler.response.addHeader('Cache-Control', 'private, no-store');
  const settings = role === 'teacher' ? ai.settings(handler.user._id, process.env, c.ai) : null;
  handler.response.addHeader('Referrer-Policy', settings ? 'same-origin' : 'no-referrer');
  return { role, ai: settings };
}

async function selection(handler, options) {
  const domainId = handler.domain._id;
  const { student, tid } = options.fields;
  const task = await activity(handler, domainId, tid);
  const target = /^\d+$/.test(student) ? await UserModel.getById(domainId, +student) : await UserModel.getByUname(domainId, student);
  if (!target || target._id < 1) throw new UserNotFoundError(student);
  return { target, task, ...await page(handler, target, task, options) };
}

class StudyReviewHandler extends Handler {
  async get() {
    const c = storedConfig();
    const { role, ai: settings } = authorize(this, c);
    const selfOnly = role === 'student';
    const options = parseQuery(this.args);
    const { fields, format, overview, focus, state, part, span } = options;
    if (selfOnly) {
      // Students may only request their own records; the student field is pinned to their UID.
      const asked = fields.student.toLowerCase();
      if (asked && asked !== String(this.user._id) && asked !== String(this.user.uname || '').toLowerCase()) {
        throw new PermissionError('study_review');
      }
      fields.student = String(this.user._id);
    }
    if (format && !c.allowExport) throw new PermissionError('study_review');
    const aiError = AI_ERRORS[this.args?.ai_error] || '';
    this.response.template = 'study_review.html';
    this.response.body = { ...fields, selfOnly, aiError };
    if (!fields.student) return;
    const { target, task, entries, older, newer, truncated } = await selection(this, options);
    const report = analyze(entries, { overview });
    if (format) {
      this.response.template = undefined;
      this.response.type = overview ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8';
      this.response.disposition = 'attachment; filename="study-review.' + format + '"';
      this.response.body = '\ufeff' + (overview ? toCsv(report.groups, state) : toText(report));
      return;
    }

    const base = { ...fields, student: target._id };
    const view = { ...fields, uid: target._id, uname: target.uname, scope: task?.title || '普通练习', selfOnly, aiError };
    if (settings && !selfOnly) {
      view.ai = { host: settings.host, model: settings.model, maxCode: ai.MAX_CODE, maxLines: ai.MAX_LINES };
      view.autoCompare = c.autoCompare;
    }
    if (overview) {
      view.overview = overviewPage(report, entries, base, options, truncated);
      if (!c.allowExport) view.overview.csv = null;
      view.detail = base;
      if (!selfOnly) {
        const o = view.overview;
        const keys = overviewKeys(view, scopeKeyFor(this, options, target));
        const docs = await store.getMany(keys);
        o.summary.aiSummary = storedBrief(docs, o.summary.aiKey);
        for (const row of o.rows) if (row.aiKey) row.aiBrief = storedBrief(docs, row.aiKey);
        for (const t of o.summary.topics || []) if (t.aiKey) t.aiBrief = storedBrief(docs, t.aiKey);
      }
      this.response.body = view;
      return;
    }
    const latest = focus ? { ...base, focus, span, state, part } : base;
    if (!selfOnly) {
      const items = detailAiItems(report, entries, scopeKeyFor(this, options, target));
      const docs = await store.getMany([...items.keys()]);
      report.aiSummary = storedBrief(docs, report.aiKey);
      for (const g of report.groups) {
        for (const row of g.rows) row.aiBrief = storedBrief(docs, row.aiKey);
        const lastFailed = [...g.rows].reverse().find(r => r.aiKey);
        if (lastFailed) g.aiBrief = lastFailed.aiBrief;
      }
      for (const f of report.focus) f.aiBrief = storedBrief(docs, f.aiKey);
      for (const t of report.topics) t.aiBrief = storedBrief(docs, t.aiKey);
    }
    if (settings && !selfOnly) ai.offerComparisons(report, entries);
    view.report = report;
    view.latest = latest;
    view.summaryLink = { ...base, view: 'overview' };
    if (focus) {
      view.pid = fields.pid || focus;
      view.fromOverview = true;
      Object.assign(view.summaryLink, { span, state, part });
    }
    if (older) view.older = { ...latest, before: older };
    if (newer) view.newer = { ...latest, after: newer };
    if (options.before || options.after) view.paged = true;
    if (entries.length && c.allowExport) {
      // Pin both ends to visible records so new submissions don't shift an export.
      view.download = { ...base, pid: view.pid, format: 'txt', span: range(entries) };
    }
    this.response.body = view;
  }

  async post() {
    const c = storedConfig();
    const { role, ai: settings } = authorize(this, c);
    if (role !== 'teacher') throw new PermissionError('study_review');
    const body = this.request.body && typeof this.request.body === 'object' ? this.request.body : {};
    const action = body.aiAction === 'delete' ? 'delete' : body.aiAction === 'regenerate' ? 'regenerate' : 'view';
    if (action !== 'delete' && !settings) throw new PermissionError('study_review');
    const { origin, referer } = this.request.headers;
    if (!URL.canParse(origin || referer) || new URL(origin || referer).host !== this.request.host) {
      throw new PermissionError('study_review');
    }
    const options = parseDiagnosis(body);
    if (action !== 'delete') await this.limitRate('study_review_ai', 60, 5, '{{user}}');
    const { entries } = await selection(this, options);
    const find = id => entries.find(e => String(e.record._id) === id);
    const target = find(options.rid);
    const ref = options.compare ? find(options.compare) : null;
    if (!ai.eligible(target) || target.status === 'AC'
        || (options.compare && (!ai.eligible(ref) || ref.record.lang !== target.record.lang))) {
      throw new ValidationError('rid');
    }
    const { problem } = target;
    const deepKey = 'd:' + options.rid + ':' + (options.compare || '-');
    if (action === 'delete') {
      await store.remove(deepKey);
      this.response.redirect = this.url('study_review', { query: options.fields });
      return;
    }
    const facts = {
      pid: problem.pid || String(problem.docId), title: problem.title, rid: options.rid,
      status: target.status, compare: options.compare, compareStatus: ref?.status, back: options.fields,
    };
    const stored = action === 'view' ? await store.get(deepKey) : null;
    if (stored?.content && stored.domainId === this.domain._id) {
      this.response.template = 'study_review_diagnosis.html';
      this.response.body = { ...stored.content, aiModelName: stored.model, ...facts };
      return;
    }
    // Don't resolve references across domains or read attachments.
    const statements = await ProblemModel.getStatements(problem, false);
    const result = await ai.diagnose(settings, this.user._id, target, ref, statements);
    if (!result.error) {
      await store.put({
        _id: deepKey, kind: 'deep', domainId: this.domain._id, content: result,
        model: settings.model, host: settings.host, uid: this.user._id,
      });
    }
    this.response.template = 'study_review_diagnosis.html';
    this.response.body = { ...result, aiModelName: settings.model, ...facts };
  }
}

class StudyReviewAiHandler extends Handler {
  finish(referer, code) {
    const url = new URL(referer);
    if (code) {
      url.searchParams.set('ai_error', code);
      this.response.redirect = url.pathname + url.search;
      return;
    }
    if (url.searchParams.has('ai_error')) {
      url.searchParams.delete('ai_error');
      this.response.redirect = url.pathname + url.search;
      return;
    }
    this.response.redirect = referer;
  }

  async post() {
    const c = storedConfig();
    const { role, ai: settings } = authorize(this, c);
    if (role !== 'teacher') throw new PermissionError('study_review');
    const { origin, referer } = this.request.headers;
    const ref = referer || origin;
    if (!URL.canParse(ref) || new URL(ref).host !== this.request.host) throw new PermissionError('study_review');
    const body = this.request.body && typeof this.request.body === 'object' ? this.request.body : {};
    const key = typeof body.key === 'string' ? body.key : '';
    if (!/^[rsft]:/.test(key) || key.length > 400) throw new ValidationError('key');
    const op = body.op === 'delete' ? 'delete' : body.op === 'regenerate' ? 'regenerate' : 'view';
    if (op === 'delete') {
      const doc = await store.get(key);
      if (doc && doc.domainId === this.domain._id) await store.remove(key);
      this.finish(ref);
      return;
    }
    const options = parseQuery(Object.fromEntries(new URL(ref).searchParams));
    if (options.format) throw new ValidationError('format');
    if (op === 'view') {
      const stored = await store.get(key);
      if (stored?.domainId === this.domain._id && stored.content) {
        this.finish(ref);
        return;
      }
    }
    if (!settings) {
      this.finish(ref, 'noai');
      return;
    }
    const { target, entries, truncated } = await selection(this, options);
    const report = analyze(entries, { overview: options.overview });
    const scope = scopeKeyFor(this, options, target);
    let item;
    if (options.overview) {
      const base = { ...options.fields, student: target._id };
      const view = { overview: overviewPage(report, entries, base, options, truncated) };
      item = await overviewItemFor(this, entries, report, view, scope, key);
    } else {
      item = detailAiItems(report, entries, scope).get(key) || null;
    }
    if (!item) {
      this.finish(ref, 'missing');
      return;
    }
    await this.limitRate('study_review_ai', 60, 5, '{{user}}');
    const found = await ai.briefs(settings, this.user._id, [item]);
    const content = found.item;
    if (!content) {
      this.finish(ref, 'fail');
      return;
    }
    await store.put({
      _id: key, kind: STORE_KINDS[key[0]], domainId: this.domain._id,
      content: { finding: content.finding || '', advice: content.advice || '' },
      model: settings.model, host: settings.host, uid: this.user._id,
    });
    this.finish(ref);
  }
}

class StudyReviewConfigHandler extends Handler {
  async get() {
    this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    const c = storedConfig();
    this.response.template = 'study_review_config.html';
    this.response.body = {
      form: config.toForm(c), status: config.toForm(c), errors: [], saved: this.args?.saved === '1', info: describe(c),
    };
  }

  async post() {
    this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    const previous = storedConfig();
    const result = config.fromForm(this.request.body, previous);
    if (result.errors.length) {
      this.response.template = 'study_review_config.html';
      this.response.body = {
        form: result.form, status: config.toForm(previous), errors: result.errors, saved: false, info: describe(previous),
      };
      return;
    }
    await SystemModel.set(config.KEY, result.value);
    this.response.redirect = this.url('manage_study_review', { query: { saved: '1' } });
  }
}

exports.apply = function apply(ctx) {
  ctx.Route('study_review', '/study-review', StudyReviewHandler, PERM.PERM_VIEW_RECORD);
  ctx.Route('study_review_ai', '/study-review/ai', StudyReviewAiHandler, PERM.PERM_VIEW_RECORD);
  ctx.Route('manage_study_review', '/manage/study-review', StudyReviewConfigHandler);
  ctx.injectUI('ControlPanel', 'manage_study_review', { icon: 'wrench', before: 'manage_config' }, PRIV.PRIV_EDIT_SYSTEM);
  ctx.injectUI('Nav', 'study_review', { prefix: 'study_review', before: 'ranking' },
    h => navVisible(h, storedConfig()));
};
