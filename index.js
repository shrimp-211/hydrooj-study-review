'use strict';

const {
  Handler, PERM, STATUS, ObjectId, PermissionError, UserNotFoundError,
  UserModel, ProblemModel, RecordModel, ContestModel,
} = require('hydrooj');
const { analyze, toText } = require('./review');
const { parseQuery, projection } = require('./query');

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

// Fetch a bounded page of IDs first. Only load source and diagnostics for
// visible problems, never for the extra pagination row or an inaccessible PID.
async function page(handler, target, task, options) {
  const domainId = handler.domain._id;
  const { fields: { tid, pid, size }, bounds, before, after } = options;
  const query = { uid: target._id, contest: task ? task.docId : null, hackTarget: { $exists: false } };
  if (Object.keys(bounds).length) query._id = bounds;
  const canRead = p => p?.domainId === domainId && ProblemModel.canViewBy(p, handler.user);
  let problems;
  if (pid) {
    const problem = await ProblemModel.get(domainId, pid, problemFields);
    if (!canRead(problem)) return { entries: [] };
    query.pid = problem.docId;
    problems = { [problem.docId]: problem };
  }

  const rows = await RecordModel.getMulti(domainId, query, { maxTimeMS: 5000 })
    .sort('_id', after ? 1 : -1).limit(+size + 1).project({ _id: 1, pid: 1 }).toArray();
  const more = rows.length > +size;
  if (more) rows.pop();
  if (after) rows.reverse();
  const result = { entries: [] };
  if (!rows.length) return result;
  if (after || more) result.older = String(rows.at(-1)._id);
  if (before || (after && more)) result.newer = String(rows[0]._id);

  if (!problems) {
    problems = await ProblemModel.getList(domainId, [...new Set(rows.map(r => r.pid))],
      handler.user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || handler.user._id, false, problemFields, true);
  }
  const allowed = rows.filter(r => canRead(problems[r.pid]));
  if (!allowed.length) return result;
  const details = { ...query, _id: { $in: allowed.map(r => r._id) } };
  const records = await RecordModel.getMulti(domainId, details, { maxTimeMS: 5000 })
    .sort('_id', -1).limit(+size).project(projection).toArray();
  for (let record of records) {
    const problem = problems[record.pid];
    if (record.uid !== target._id || record.domainId !== domainId || String(record.contest ?? '') !== tid) continue;
    if (!canRead(problem)) continue;
    if (task) record = ContestModel.applyProjection(task, record, handler.user);
    result.entries.push({ record, problem, status: verdicts.get(record.status) || '?' });
  }
  return result;
}

class StudyReviewHandler extends Handler {
  async get() {
    const domainId = this.domain._id;
    if (!enabled(this)) throw new PermissionError('study_review');
    // Hydro hasPerm(a, b) means OR. Enforce each permission separately.
    for (const permission of required) this.checkPerm(permission);
    this.response.addHeader('Cache-Control', 'private, no-store');
    this.response.addHeader('Referrer-Policy', 'no-referrer');
    const options = parseQuery(this.args);
    const { fields, format } = options;
    const { student, tid } = fields;
    this.response.template = 'study_review.html';
    this.response.body = fields;
    if (!student) return;

    const task = await activity(this, domainId, tid);
    const target = /^\d+$/.test(student) ? await UserModel.getById(domainId, +student) : await UserModel.getByUname(domainId, student);
    if (!target || target._id < 1) throw new UserNotFoundError(student);
    const { entries, older, newer } = await page(this, target, task, options);
    const report = analyze(entries);
    if (format === 'txt') {
      this.response.template = undefined;
      this.response.type = 'text/plain; charset=utf-8';
      this.response.disposition = 'attachment; filename="study-review.txt"';
      this.response.body = '\ufeff' + toText(report);
      return;
    }

    const latest = { ...fields, student: target._id };
    const view = { ...fields, report, uid: target._id, uname: target.uname, scope: task?.title || '普通练习', latest };
    if (older) view.older = { ...latest, before: older };
    if (newer) view.newer = { ...latest, after: newer };
    if (options.before || options.after) view.paged = true;
    if (entries.length) {
      // Pin both ends to visible records so new submissions don't shift an export.
      const span = [entries.at(-1).record._id, entries[0].record._id].join('-');
      view.download = { ...latest, format: 'txt', span };
    }
    this.response.body = view;
  }
}

exports.apply = function apply(ctx) {
  ctx.Route('study_review', '/study-review', StudyReviewHandler, PERM.PERM_VIEW_RECORD);
  ctx.injectUI('Nav', 'study_review', { prefix: 'study_review', before: 'ranking' },
    h => enabled(h) && required.every(permission => h.user.hasPerm(permission)));
};
