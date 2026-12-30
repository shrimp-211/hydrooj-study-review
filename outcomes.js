'use strict';

// Input is newest first. Preserve that order between problems, but return
// each timeline oldest first so all views interpret corrections identically.
function groupAttempts(input) {
  const seen = new Set(), grouped = new Map();
  for (const [i, entry] of input.entries()) {
    const { _id, pid } = entry.record;
    const id = String(_id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (!grouped.has(pid)) grouped.set(pid, []);
    grouped.get(pid).push({ ...entry, order: input.length - i });
  }
  return Array.from(grouped.values(), rows => rows.reverse());
}

function outcome(attempts) {
  let last = -1, accepted = 0, unknown = 0, streak = 0, repeated = 0;
  let lastPass = -1, correction = -1, priorError = -1, corrections = 0;
  for (const [i, { status }] of attempts.entries()) {
    if (status === '?') {
      unknown++;
      continue;
    }
    if (status === 'AC') {
      accepted++;
      if (streak) {
        corrections++;
        correction = i;
        priorError = last;
      }
      lastPass = i;
      streak = repeated = 0;
    } else {
      streak++;
      repeated = attempts[last]?.status === status ? repeated + 1 : 1;
    }
    last = i;
  }
  const recovered = corrections > 0;
  const regressed = streak > 0 && accepted > 0;
  const state = last < 0 ? 'unknown' : streak ? 'pending' : 'passed';
  const label = last < 0 ? '暂无有效结果'
    : streak ? (regressed ? '通过后再出错' : '待复盘')
      : recovered ? '已改对' : '已通过';
  return {
    last, lastPass, priorError, correction, accepted, unknown, streak, repeated,
    recovered, corrections, regressed, outcome: state, label,
  };
}

const priority = { pending: 0, unknown: 1, passed: 2 };

function byOutcome(a, b) {
  return priority[a.outcome] - priority[b.outcome]
    || Number(b.regressed) - Number(a.regressed) || b.streak - a.streak;
}

// Only compare different problems. A correction must precede the other
// problem's very first observed row (even an earlier '?' disqualifies it).
function topicEvidence(timelines) {
  const tags = new Map();
  for (const { attempts, result } of timelines) {
    const p = attempts[0].problem;
    const ref = i => ({
      pid: p.pid || String(p.docId), id: String(attempts[i].record._id), status: attempts[i].status,
    });
    for (const name of new Set(Array.isArray(p.tag) ? p.tag : [])) {
      if (typeof name !== 'string' || !name.trim()) continue;
      if (!tags.has(name)) tags.set(name, { name, total: 0, solved: 0, pending: 0, unknown: 0, examples: [] });
      const t = tags.get(name);
      t.total++;
      if (result.outcome === 'unknown') {
        t.unknown++;
      } else if (result.outcome === 'pending') {
        t.pending++;
        if (t.examples.length < 2) t.examples.push(ref(result.last));
      } else {
        t.solved++;
        t.sample ||= ref(result.last);
        if (result.recovered) {
          const order = attempts[result.correction].order;
          if (!t.repair || t.repair.order < order) {
            t.repair = { order, error: ref(result.priorError), pass: ref(result.correction) };
          }
        } else if (attempts[0].status === 'AC' && (!t.fresh || t.fresh.order < attempts[0].order)) {
          t.fresh = { order: attempts[0].order, pass: ref(0) };
        }
      }
    }
  }
  for (const t of tags.values()) {
    if (t.pending) {
      t.label = t.pending > 1 ? '多题待复盘' : '待复盘';
      t.action = t.pending > 1 ? '分别复现两题的错误，再比较出错条件是否相同。' : '先用反例复现，改对后再尝试同标签新题。';
    } else if (t.repair) {
      t.examples.push(t.repair.error, t.repair.pass);
      if (t.fresh && t.fresh.order > t.repair.order) {
        t.examples.push(t.fresh.pass);
        t.label = '换题首交通过';
        t.action = '请学生比较两题的解法和边界条件，再用不同约束的变式复测。';
      } else {
        t.label = '改对后待验证';
        t.action = '选一道未做过的同标签题，先写自测，再独立实现。';
      }
    } else if (t.solved) {
      t.label = '有通过记录';
      t.action = '请学生解释思路和复杂度，隔一段时间再复测。';
      t.examples.push(t.sample);
    } else {
      t.label = '暂无有效结果';
      t.action = '等待有效评测后再判断。';
    }
    delete t.repair;
    delete t.fresh;
    delete t.sample;
  }
  return [...tags.values()].sort((a, b) => b.pending - a.pending || b.solved - a.solved);
}

module.exports = { groupAttempts, outcome, byOutcome, topicEvidence };
