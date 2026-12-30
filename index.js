'use strict';

const {
  Handler, PERM, PRIV, STATUS, ObjectId, PermissionError, UserNotFoundError, ValidationError,
  UserModel, ProblemModel, RecordModel, ContestModel, SystemModel,
} = require('hydrooj');
const { analyze, toText } = require('./review');
const { parseQuery, parseDiagnosis, metadata, projection } = require('./query');
const { OVERVIEW_LIMIT, range, overviewPage, toCsv } = require('./overview');
const ai = require('./diagnosis');
const config = require('./config');

// Addons load site-wide. Keep both navigation and direct requests scoped to this domain.
const problemFields = ['docId', 'domainId', 'title', 'pid', 'tag', 'hidden', 'owner', 'maintainer'];
const required = [PERM.PERM_VIEW_PROBLEM, PERM.PERM_VIEW_RECORD, PERM.PERM_READ_RECORD_CODE];
const verdicts = new Map([
  [STATUS.STATUS_ACCEPTED, 'AC'], [STATUS.STATUS_WRONG_ANSWER, 'WA'],
  [STATUS.STATUS_COMPILE_ERROR, 'CE'], [STATUS.STATUS_RUNTIME_ERROR, 'RE'],
  [STATUS.STATUS_TIME_LIMIT_EXCEEDED, 'TLE'], [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, 'MLE'],
  [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED, 'OLE'], [STATUS.STATUS_FORMAT_ERROR, 'PE'],
]);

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
    this.response.template = 'study_review.html';
    this.response.body = { ...fields, selfOnly };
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
    const view = { ...fields, uid: target._id, uname: target.uname, scope: task?.title || '普通练习', selfOnly };
    if (settings && !selfOnly) view.ai = { host: settings.host, model: settings.model, maxCode: ai.MAX_CODE, maxLines: ai.MAX_LINES };
    if (overview) {
      view.overview = overviewPage(report, entries, base, options, truncated);
      if (!c.allowExport) view.overview.csv = null;
      view.detail = base;
      this.response.body = view;
      return;
    }
    const latest = focus ? { ...base, focus, span, state, part } : base;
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
    if (role !== 'teacher' || !settings) throw new PermissionError('study_review');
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
    const result = await ai.diagnose(settings, this.user._id, target, ref, statements);
    this.response.template = 'study_review_diagnosis.html';
    this.response.body = {
      ...result, aiModelName: settings.model, pid: problem.pid || String(problem.docId), title: problem.title,
      rid: options.rid, status: target.status, compare: options.compare, compareStatus: ref?.status,
      back: options.fields,
    };
  }
}

class StudyReviewConfigHandler extends Handler {
  async get() {
    this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    const c = storedConfig();
    this.response.template = 'study_review_config.html';
    this.response.body = { form: config.toForm(c), errors: [], saved: this.args?.saved === '1', info: describe(c) };
  }

  async post() {
    this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
    const previous = storedConfig();
    const result = config.fromForm(this.request.body, previous);
    if (result.errors.length) {
      this.response.template = 'study_review_config.html';
      this.response.body = { form: result.form, errors: result.errors, saved: false, info: describe(previous) };
      return;
    }
    await SystemModel.set(config.KEY, result.value);
    this.response.redirect = this.url('manage_study_review', { query: { saved: '1' } });
  }
}

exports.apply = function apply(ctx) {
  ctx.Route('study_review', '/study-review', StudyReviewHandler, PERM.PERM_VIEW_RECORD);
  ctx.Route('manage_study_review', '/manage/study-review', StudyReviewConfigHandler);
  ctx.injectUI('ControlPanel', 'manage_study_review', { icon: 'wrench', before: 'manage_config' }, PRIV.PRIV_EDIT_SYSTEM);
  ctx.injectUI('Nav', 'study_review', { prefix: 'study_review', before: 'ranking' },
    h => navVisible(h, storedConfig()));
};
