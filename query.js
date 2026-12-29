'use strict';

const { ObjectId, STATUS, ValidationError } = require('hydrooj');
const { MAX_SOURCE, UTC_OFFSET_MS } = require('./review');
const { OVERVIEW_LIMIT, filters } = require('./overview');

const ID = /^[a-f\d]{24}$/i;
const DAY = 86400000;

function arg(value, field, max) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max) throw new ValidationError(field);
  return value.trim();
}

function midnight(date, field) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1970-01-01' || date > '2105-12-31') {
    throw new ValidationError(field);
  }
  const time = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new ValidationError(field);
  }
  return time - UTC_OFFSET_MS;
}

function parseQuery(args) {
  const student = arg(args.student, 'student', 80);
  const tid = arg(args.tid, 'tid', 24).toLowerCase();
  const pid = arg(args.pid, 'pid', 80);
  const size = arg(args.size, 'size', 3) || '25';
  const from = arg(args.from, 'from', 10);
  const to = arg(args.to, 'to', 10);
  const before = arg(args.before, 'before', 24);
  const after = arg(args.after, 'after', 24);
  const format = arg(args.format, 'format', 3);
  const span = arg(args.span, 'span', 49).toLowerCase();
  const view = arg(args.view, 'view', 8) || 'detail';
  const state = arg(args.state, 'state', 10);
  const part = arg(args.part, 'part', 2);
  const focus = arg(args.focus, 'focus', 16);
  const overview = view === 'overview';
  if (/^\d+$/.test(student) && (!Number.isSafeInteger(+student) || +student < 1)) throw new ValidationError('student');
  if (tid && (!ID.test(tid) || /^0{23}/.test(tid))) throw new ValidationError('tid');
  if (!['25', '50', '100'].includes(size)) throw new ValidationError('size');
  if (!['detail', 'overview'].includes(view)) throw new ValidationError('view');
  if (format && format !== (overview ? 'csv' : 'txt')) throw new ValidationError('format');
  if (overview && (before || after)) throw new ValidationError('view');
  if (focus && (overview || !span || format || !/^[1-9]\d*$/.test(focus) || !Number.isSafeInteger(+focus))) {
    throw new ValidationError('focus');
  }
  if (state && ((!overview && !focus) || !Object.hasOwn(filters, state))) throw new ValidationError('state');
  if (part && ((!overview && !focus) || format || !/^[1-9]\d*$/.test(part) || +part > Math.ceil(OVERVIEW_LIMIT / +size))) {
    throw new ValidationError('part');
  }
  if (before && !ID.test(before)) throw new ValidationError('before');
  if (after && (before || !ID.test(after))) throw new ValidationError('after');

  // ObjectIds sort by seconds, then by their remaining bytes. Keep full cursor
  // precision inside the half-open calendar interval, even for same-second rows.
  const bounds = {};
  if (from) bounds.$gte = ObjectId.createFromTime(Math.max(0, midnight(from, 'from') / 1000));
  if (to) bounds.$lt = ObjectId.createFromTime((midnight(to, 'to') + DAY) / 1000);
  if (from && to && from > to) throw new ValidationError('to');
  if (before && (!bounds.$lt || before.toLowerCase() < String(bounds.$lt))) bounds.$lt = new ObjectId(before);
  if (after) bounds.$gt = new ObjectId(after);
  if (span) {
    const [lo, hi] = span.split('-');
    if ((!overview && !focus && (format !== 'txt' || before || after)) || !ID.test(lo) || !ID.test(hi) || lo > hi) {
      throw new ValidationError('span');
    }
    if (!bounds.$gte || lo > String(bounds.$gte)) bounds.$gte = new ObjectId(lo);
    bounds.$lte = new ObjectId(hi);
  }
  return {
    fields: { student, tid, pid, size, from, to }, bounds, before, after, format,
    overview, state, part: +part || 1, focus, span,
  };
}

// Only identifiers come from the form. Reload authorized records rather than
// accepting a client-provided prompt, code, model or destination.
function parseDiagnosis(body) {
  if (body?.consent !== 'send') throw new ValidationError('consent');
  const { student, tid, pid, from, to } = body;
  const options = parseQuery({ student, tid, pid, from, to });
  if (!/^\d+$/.test(options.fields.student)) throw new ValidationError('student');
  if (!/^[1-9]\d*$/.test(options.fields.pid) || !Number.isSafeInteger(+pid)) throw new ValidationError('pid');
  const rid = arg(body.rid, 'rid', 24).toLowerCase();
  const compare = arg(body.compare, 'compare', 24).toLowerCase();
  if (!ID.test(rid) || (compare && (!ID.test(compare) || rid === compare))) throw new ValidationError('rid');
  options.bounds.$in = [rid, compare].filter(Boolean).map(id => new ObjectId(id));
  return { ...options, rid, compare };
}

// Limit data on the database side. Never transfer test case payloads or an
// unbounded compiler log to the web process, including on malformed old records.
const arrayOrEmpty = field => ({ $cond: [{ $isArray: field }, field, []] });
const textPrefix = (field, max) => ({
  $cond: [{ $eq: [{ $type: field }, 'string'] }, { $substrCP: [field, 0, max] }, ''],
});

const metadata = { _id: 1, domainId: 1, uid: 1, contest: 1, pid: 1, status: 1 };
const projection = {
  ...metadata, score: 1, lang: 1,
  testTotal: { $size: arrayOrEmpty('$testCases') },
  testPassed: { $size: { $filter: {
    input: arrayOrEmpty('$testCases'), as: 'tc', cond: { $eq: ['$$tc.status', STATUS.STATUS_ACCEPTED] },
  } } },
  compilerTexts: { $cond: [
    { $eq: ['$status', STATUS.STATUS_COMPILE_ERROR] },
    { $map: { input: { $slice: [arrayOrEmpty('$compilerTexts'), 4] }, as: 'log', in: textPrefix('$$log', 8192) } },
    [],
  ] },
  code: textPrefix('$code', MAX_SOURCE + 1),
};

module.exports = { parseQuery, parseDiagnosis, metadata, projection };
