'use strict';

const {
  Handler, PERM, STATUS, ObjectId, PermissionError, ValidationError, UserNotFoundError,
  UserModel, ProblemModel, RecordModel, ContestModel,
} = require('hydrooj');
const { analyze, toText, MAX_SOURCE } = require('./review');

// Addons load site-wide. Keep both navigation and direct requests scoped to this domain.
const DOMAIN = 'yuanyi__contestForPrimary';
const required = [PERM.PERM_VIEW_PROBLEM, PERM.PERM_VIEW_RECORD, PERM.PERM_READ_RECORD_CODE];
const verdicts = new Map([
  [STATUS.STATUS_ACCEPTED, 'AC'], [STATUS.STATUS_WRONG_ANSWER, 'WA'],
  [STATUS.STATUS_COMPILE_ERROR, 'CE'], [STATUS.STATUS_RUNTIME_ERROR, 'RE'],
  [STATUS.STATUS_TIME_LIMIT_EXCEEDED, 'TLE'], [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, 'MLE'],
  [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED, 'OLE'], [STATUS.STATUS_FORMAT_ERROR, 'PE'],
]);

function arg(value, field, max) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max) throw new ValidationError(field);
  return value.trim();
}

async function activity(handler, domainId, tid) {
  if (!tid) return null;
  if (!/^[a-f\d]{24}$/i.test(tid) || /^0{23}/.test(tid)) throw new ValidationError('tid');
  const doc = await ContestModel.get(domainId, new ObjectId(tid));
  const deny = () => { throw new PermissionError('study_review'); };
  if (!doc || !ContestModel.isDone(doc) || ContestModel.isLocked(doc) || doc.allowTeam) deny();
  handler.checkPerm(doc.rule === 'homework' ? PERM.PERM_VIEW_HOMEWORK : PERM.PERM_VIEW_CONTEST);
  if (doc.assign?.length && !handler.user.own(doc) && !handler.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)) {
    const groups = await UserModel.listGroup(domainId, handler.user._id);
    if (!groups.some(g => doc.assign.includes(g.name))) deny();
  }
  if (!ContestModel.canShowScoreboard.call(handler, doc, true) || !ContestModel.canShowRecord.call(handler, doc, true)) deny();
  return doc;
}

class StudyReviewHandler extends Handler {
  async get() {
    const domainId = this.domain._id;
    if (domainId.toLowerCase() !== DOMAIN.toLowerCase()) throw new PermissionError('study_review');
    // Hydro hasPerm(a, b) means OR, not AND. Enforce each permission separately.
    for (const permission of required) this.checkPerm(permission);
    this.response.addHeader('Cache-Control', 'private, no-store');
    const student = arg(this.args.student, 'student', 80);
    const tid = arg(this.args.tid, 'tid', 24);
    const before = arg(this.args.before, 'before', 24);
    const size = arg(this.args.size, 'size', 3) || '25';
    if (!['25', '50', '100'].includes(size)) throw new ValidationError('size');
    if (before && !/^[a-f\d]{24}$/i.test(before)) throw new ValidationError('before');
    const view = { student, tid, size, before };
    this.response.template = 'study_review.html';
    this.response.body = view;
    if (!student) return;

    const task = await activity(this, domainId, tid);
    const numeric = /^\d+$/.test(student);
    if (numeric && (!Number.isSafeInteger(+student) || +student < 1)) throw new ValidationError('student');
    const target = numeric ? await UserModel.getById(domainId, +student) : await UserModel.getByUname(domainId, student);
    if (!target || target._id < 1) throw new UserNotFoundError(student);
    const query = { uid: target._id, contest: task ? task.docId : null, hackTarget: { $exists: false } };
    if (before) query._id = { $lt: new ObjectId(before) };
    // Mongo's null equality also matches absent contest fields. Never mix ordinary
    // problems, special pretests, homework and contest submissions in one timeline.
    const records = await RecordModel.getMulti(domainId, query).sort('_id', -1).limit(+size + 1).project({
      _id: 1, domainId: 1, uid: 1, contest: 1, pid: 1, status: 1, score: 1, lang: 1,
      'testCases.status': 1, compilerTexts: { $slice: 4 },
      code: { $substrCP: [{ $ifNull: ['$code', ''] }, 0, MAX_SOURCE + 1] },
    }).toArray();
    if (records.length > +size) {
      records.pop();
      view.next = String(records.at(-1)._id);
    }
    const problems = await ProblemModel.getList(domainId, [...new Set(records.map(r => r.pid))],
      this.user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || this.user._id, false,
      ['docId', 'domainId', 'title', 'pid', 'tag', 'hidden', 'owner', 'maintainer'], true);
    const visible = [];
    for (let record of records) {
      const problem = problems[record.pid];
      if (record.uid !== target._id || record.domainId !== domainId || String(record.contest ?? '') !== tid.toLowerCase()) continue;
      if (!problem || !ProblemModel.canViewBy(problem, this.user)) continue;
      if (task) record = ContestModel.applyProjection(task, record, this.user);
      visible.push({ record, problem, status: verdicts.get(record.status) || '?', accepted: STATUS.STATUS_ACCEPTED });
    }
    const report = analyze(visible);
    if (this.args.format === 'txt') {
      this.response.template = undefined;
      this.response.type = 'text/plain; charset=utf-8';
      this.response.disposition = 'attachment; filename="study-review.txt"';
      this.response.body = '\ufeff' + toText(report);
      return;
    }
    // Only the explicitly constructed view model is exposed, including for JSON requests.
    Object.assign(view, { report, uid: target._id, uname: target.uname, scope: task?.title || '普通练习' });
  }
}

exports.apply = function apply(ctx) {
  ctx.Route('study_review', '/study-review', StudyReviewHandler, PERM.PERM_VIEW_RECORD);
  ctx.injectUI('Nav', 'study_review', { prefix: 'study_review', before: 'ranking' },
    h => h.domain?._id?.toLowerCase() === DOMAIN.toLowerCase() && required.every(permission => h.user.hasPerm(permission)));
};
