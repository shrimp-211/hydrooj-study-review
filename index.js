'use strict';

const {
  Handler, PERM, STATUS, ObjectId, PermissionError, UserNotFoundError, ValidationError,
  UserModel, ProblemModel, RecordModel, ContestModel,
} = require('hydrooj');
const { analyze, toText } = require('./review');
const { parseQuery, parseDiagnosis, metadata, projection } = require('./query');
const { OVERVIEW_LIMIT, range, overviewPage, toCsv } = require('./overview');
const ai = require('./diagnosis');

// Addons load site-wide. Keep both navigation and direct requests scoped to this domain.
const DOMAIN = (process.env.HYDRO_STUDY_REVIEW_DOMAIN ?? 'yuanyi__contestForPrimary').trim().toLowerCase();
const problemFields = ['docId', 'domainId', 'title', 'pid', 'tag', 'hidden', 'owner', 'maintainer'];
const required = [PERM.PERM_VIEW_PROBLEM, PERM.PERM_VIEW_RECORD, PERM.PERM_READ_RECORD_CODE];
const verdicts = new Map([
  [STATUS.STATUS_ACCEPTED, 'AC'], [STATUS.STATUS_WRONG_ANSWER, 'WA'],
  [STATUS.STATUS_COMPILE_ERROR, 'CE'], [STATUS.STATUS_RUNTIME_ERROR, 'RE'],
  [STATUS.STATUS_TIME_LIMIT_EXCEEDED, 'TLE'], [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, 'MLE'],
  [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED, 'OLE'], [STATUS.STATUS_FORMAT_ERROR, 'PE'],
]);

function enabled(handler) {
  const id = handler.domain?._id;
  return !!DOMAIN && id?.toLowerCase() === DOMAIN && handler.args?.domainId === id;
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

function authorize(handler) {
  if (!enabled(handler)) throw new PermissionError('study_review');
  // Hydro hasPerm(a, b) means OR. Enforce each permission separately.
  for (const permission of required) handler.checkPerm(permission);
  handler.response.addHeader('Cache-Control', 'private, no-store');
  const config = ai.settings(handler.user._id);
  handler.response.addHeader('Referrer-Policy', config ? 'same-origin' : 'no-referrer');
  return config;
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
    const config = authorize(this);
    const options = parseQuery(this.args);
    const { fields, format, overview, focus, state, part, span } = options;
    this.response.template = 'study_review.html';
    this.response.body = fields;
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
    const view = { ...fields, uid: target._id, uname: target.uname, scope: task?.title || '普通练习' };
    if (config) view.ai = { host: config.host, model: config.model, maxCode: ai.MAX_CODE, maxLines: ai.MAX_LINES };
    if (overview) {
      view.overview = overviewPage(report, entries, base, options, truncated);
      view.detail = base;
      this.response.body = view;
      return;
    }
    const latest = focus ? { ...base, focus, span, state, part } : base;
    if (config) ai.offerComparisons(report, entries);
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
    if (entries.length) {
      // Pin both ends to visible records so new submissions don't shift an export.
      view.download = { ...base, pid: view.pid, format: 'txt', span: range(entries) };
    }
    this.response.body = view;
  }

  async post() {
    const config = authorize(this);
    if (!config) throw new PermissionError('study_review');
    const { origin, referer } = this.request.headers;
    if (!URL.canParse(origin || referer) || new URL(origin || referer).host !== this.request.host) {
      throw new PermissionError('study_review');
    }
    const options = parseDiagnosis(this.request.body);
    await this.limitRate('study_review_ai', 60, 5, '{{user}}');
    const { entries } = await selection(this, options);
    const find = id => entries.find(e => String(e.record._id) === id);
    const target = find(options.rid);
    const ref = options.compare ? find(options.compare) : null;
    if (!ai.eligible(target) || target.status === 'AC'
        || (options.compare && (!ai.eligible(ref) || ref.record.lang !== target.record.lang))) {
      throw new ValidationError('rid');
    }
    const { problem } = target;
    // Don't resolve references across domains or read attachments.
    const statements = await ProblemModel.getStatements(problem, false);
    const result = await ai.diagnose(config, this.user._id, target, ref, statements);
    this.response.template = 'study_review_diagnosis.html';
    this.response.body = {
      ...result, aiModelName: config.model, pid: problem.pid || String(problem.docId), title: problem.title,
      rid: options.rid, status: target.status, compare: options.compare, compareStatus: ref?.status,
      back: options.fields,
    };
  }
}

exports.apply = function apply(ctx) {
  ctx.Route('study_review', '/study-review', StudyReviewHandler, PERM.PERM_VIEW_RECORD);
  ctx.injectUI('Nav', 'study_review', { prefix: 'study_review', before: 'ranking' },
    h => enabled(h) && required.every(permission => h.user.hasPerm(permission)));
};
