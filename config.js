'use strict';

const ai = require('./diagnosis');

const KEY = 'hydrooj-study-review';
const DOMAIN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UIDS = /^\d+(\s*,\s*\d+)*$/;

const DEFAULTS = Object.freeze({
  domain: '',
  students: false,
  nav: true,
  allowExport: true,
  autoCompare: true,
  ai: Object.freeze({ url: '', model: '', key: '', uids: '' }),
});

function text(value, max) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max) : '';
}

const checked = value => value === true || value === 'on' || value === '1' || value === 'true';

function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const a = src.ai && typeof src.ai === 'object' ? src.ai : {};
  return {
    domain: text(src.domain, 64).toLowerCase(),
    students: src.students === true,
    nav: src.nav !== false,
    allowExport: src.allowExport !== false,
    autoCompare: src.autoCompare !== false,
    ai: {
      url: text(a.url, 500),
      model: text(a.model, 120),
      key: text(a.key, 500),
      uids: text(a.uids, 500),
    },
  };
}

function toForm(raw) {
  const c = normalize(raw);
  return {
    domain: c.domain, students: c.students, nav: c.nav, allowExport: c.allowExport, autoCompare: c.autoCompare,
    aiUrl: c.ai.url, aiModel: c.ai.model, aiUids: c.ai.uids, keySet: !!c.ai.key,
  };
}

// Returns sanitized settings for storage plus a form model that never carries the API key.
function fromForm(body, previous) {
  const prev = normalize(previous);
  const src = body && typeof body === 'object' ? body : {};
  const errors = [];
  const form = {
    domain: text(src.domain, 64).toLowerCase(),
    students: checked(src.students),
    nav: checked(src.nav),
    allowExport: checked(src.allowExport),
    autoCompare: checked(src.autoCompare),
  };
  const aiUrl = text(src.aiUrl, 500);
  const aiModel = text(src.aiModel, 120);
  const aiUids = text(src.aiUids, 500);
  if (form.domain && !DOMAIN.test(form.domain)) errors.push('生效域 ID 只能包含字母、数字、下划线和连字符，以字母或数字开头，最长 64 个字符。');
  if (aiUrl && !ai.resolve({}, { url: aiUrl, model: 'check' })) {
    errors.push('AI 服务地址须为 https 地址（或指向本机的 http 地址），不能包含账号、密码、查询参数或片段。');
  }
  if (aiUids && !UIDS.test(aiUids)) errors.push('教师 UID 白名单只能是用英文逗号分隔的数字。');
  const rawKey = typeof src.aiKey === 'string' ? src.aiKey.trim() : '';
  const badKey = /[\r\n]/.test(rawKey) || rawKey.length > 500;
  if (badKey) errors.push('API Key 格式无效。');
  const entered = badKey ? '' : rawKey;
  let key = prev.ai.key;
  if (checked(src.clearKey)) key = '';
  else if (entered) key = entered;
  if (errors.length && entered) errors.push('出于安全考虑，API Key 不会回显，请修正以上问题后重新填写。');
  const value = { ...form, ai: { url: aiUrl, model: aiModel, key, uids: aiUids } };
  return { value, errors, form: { ...form, aiUrl, aiModel, aiUids, keySet: !!prev.ai.key } };
}

module.exports = { KEY, DEFAULTS, normalize, toForm, fromForm };
