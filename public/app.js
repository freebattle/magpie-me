import { advanceScan, cacheAnomaly, cacheHit, inputTokens } from './cache.mjs';

const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const periods = { today: '今天', '7d': '最近 7 天', '30d': '最近 30 天' };
const pages = {
  overview: ['用量总览', '查看请求量、Token 消耗和缓存表现。'],
  requests: ['请求明细', '逐笔查看模型、Token、费用和响应耗时。'],
  quotas: ['余额与额度', '查看密钥预算和可见账号的剩余额度。'],
  models: ['模型列表', '查找此密钥可用的模型，复制 ID 到你的客户端。'],
};
const brands = {
  claude: ['Claude Code', 'claudecode-color'], codex: ['ChatGPT', 'codex-color'], chatgpt: ['ChatGPT', 'codex-color'],
  openai: ['OpenAI', 'openai'], kimi: ['Kimi Code', 'kimi'], moonshot: ['Moonshot', 'kimi'],
  kiro: ['Kiro', 'kiro-color'], kirors: ['kiro-rs', 'kiro-color'], 'kiro-rs': ['kiro-rs', 'kiro-color'],
  ollama: ['Ollama', 'ollama'], 'ollama-cloud': ['Ollama Cloud', 'ollama'], mistral: ['Mistral', 'mistral-color'],
  deepseek: ['DeepSeek', 'deepseek-color'], gemini: ['Gemini', 'gemini-color'], 'gemini-cli': ['Gemini CLI', 'gemini-color'],
  openrouter: ['OpenRouter', 'openrouter'], qwen: ['Qwen', 'qwen-color'], dashscope: ['DashScope', 'qwen-color'],
  zai: ['Z.ai', 'zai'], minimax: ['MiniMax', 'minimax-color'], pi: ['Pi', 'pi'],
  group: ['路由组', ''], auto: ['自动路由', ''],
};
const messages = {
  invalid_key: '密钥无效、已关闭或已过期，请重新输入。',
  forbidden: '网关拒绝了本次访问。',
  try_later: '网关当前繁忙，请稍后重试。',
  gateway_unavailable: '暂时无法连接 Magpie，请稍后重试。',
  invalid_gateway_response: 'Magpie 返回的数据暂时无法读取。',
  unscoped_requests: '请求明细需要为这把 Key 设置预算、模型或账号范围。',
};
const state = { profile: null, tab: 'overview', selectedPeriods: {}, ledger: null, anomalyScan: null, requestChoices: null, requestTotal: null, quotas: null, modelContexts: null, offset: 0 };
const requestSelects = { agent: ['request-agent', 'agents', '全部客户端'], provider: ['request-provider', 'providers', '全部供应商'], model: ['request-model', 'models', '全部模型'] };
const activePeriod = () => state.selectedPeriods[state.tab] ?? 'today';
const pageSize = 20;
let requestTask;
let quotaTask;
let modelTask;
let toastTimer;
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const number = new Intl.NumberFormat('zh-CN');
const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dateTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const hitNote = '缓存读取 Token ÷（新输入 + 缓存读取 + 缓存写入），排除供应商未报告缓存的输入。';

function node(tag, klass, text) {
  const elem = document.createElement(tag);
  if (klass) elem.className = klass;
  if (text !== undefined) elem.textContent = text;
  return elem;
}
function container(tag, klass, ...children) {
  const elem = node(tag, klass);
  elem.append(...children);
  return elem;
}
function empty(text, error = false) { return node('p', error ? 'empty alert' : 'empty', text); }
function showNotice(text = '') {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}
function stamp(value, fmt = dateTime) {
  const date = new Date(value || NaN);
  return Number.isNaN(date.getTime()) || date.getFullYear() < 1970 ? '—' : fmt.format(date);
}
const n = (value) => Number.isFinite(value) ? Math.max(0, value) : 0;
const pct = (value) => `${Number(value.toFixed(2))}%`;
const seconds = (value) => n(value) > 0 ? `${Number((value / 1000).toFixed(2))} 秒` : '—';
function providerOf(id) {
  return (id || '').includes('/') ? id.split('/')[0] : '';
}
function nameOf(id) { return Object.hasOwn(brands, id) ? brands[id][0] : id || '其他'; }
function iconFor(provider, model = '') {
  const known = Object.hasOwn(brands, provider) ? brands[provider][1] : '';
  const hint = /^(?:.+\/)?(gpt|o[134]|claude|gemini|deepseek|qwen|kimi|minimax)[-_.]/i.exec(model)?.[1].toLowerCase();
  const family = /^(gpt|o[134])$/.test(hint || '') ? 'codex' : hint;
  const brand = known || (provider !== 'group' && family ? brands[family][1] : '');
  const el = node('span', 'provider-icon');
  el.setAttribute('aria-hidden', 'true');
  if (brand) {
    el.dataset.brand = brand;
    const image = node('img');
    image.alt = '';
    image.src = `/icons/${brand}.png`;
    el.append(image);
    return el;
  }
  el.textContent = ['group', 'auto'].includes(provider) ? '◇' : (provider || model || '·').slice(0, 2).toUpperCase();
  return el;
}

async function api(path, options = {}) {
  let response;
  const { method = 'GET', body, signal } = options;
  try {
    response = await fetch(`/api/${path}`, {
      method, signal, credentials: 'same-origin', cache: 'no-store',
      ...(body && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw Object.assign(new Error(messages.gateway_unavailable), { code: 'gateway_unavailable' });
  }
  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(messages[data.error] || '暂时无法读取数据，请稍后重试。'), { status: response.status, code: data.error });
  }
  return data;
}
function gate(message = '') {
  requestTask?.abort();
  quotaTask?.abort();
  modelTask?.abort();
  Object.assign(state, { profile: null, ledger: null, anomalyScan: null, requestChoices: null, requestTotal: null, quotas: null, modelContexts: null, selectedPeriods: {}, offset: 0 });
  $('model-search').value = '';
  $('model-provider').value = '';
  $('model-context-status').textContent = '';
  $('failed').checked = false;
  $('cache-anomaly').checked = false;
  for (const [id, , allLabel] of Object.values(requestSelects)) $(id).replaceChildren(new Option(allLabel, ''));
  $('request-choices-status').hidden = true;
  for (const id of ['account-name', 'stats', 'chart', 'quota-preview', 'recent', 'request-table', 'request-range', 'limits', 'quota-cards', 'model-list', 'model-count']) $(id).replaceChildren();
  $('account-name').removeAttribute('title');
  $('dashboard').hidden = true;
  $('gate').hidden = false;
  $('restoring').hidden = true;
  $('login').hidden = false;
  $('key').value = '';
  $('key').type = 'password';
  $('reveal').textContent = '显示';
  $('reveal').setAttribute('aria-pressed', 'false');
  $('login-error').textContent = message;
  $('login-error').hidden = !message;
  document.title = 'Magpie Me · 网关用量';
}
function activateProfile(profile) {
  state.profile = profile;
  $('account-name').textContent = profile.name || '我的网关密钥';
  $('account-name').title = profile.name || '';
  showNotice();
  $('gate').hidden = true;
  $('dashboard').hidden = false;
  renderLimits();
  renderModelProviders();
  navigate();
}
$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const key = $('key').value.trim();
  if (!key) return;
  $('connect').disabled = true;
  $('login-error').hidden = true;
  try {
    const profile = await api('session', { method: 'POST', body: { key, remember: $('remember').checked } });
    $('key').value = '';
    activateProfile(profile);
  } catch (error) {
    $('login-error').textContent = error.message;
    $('login-error').hidden = false;
  } finally {
    $('connect').disabled = false;
  }
});
$('reveal').addEventListener('click', () => {
  const show = $('key').type === 'password';
  $('key').type = show ? 'text' : 'password';
  $('reveal').textContent = show ? '隐藏' : '显示';
  $('reveal').setAttribute('aria-pressed', show);
  $('key').focus();
});
$('logout').addEventListener('click', async () => {
  $('logout').disabled = true;
  try {
    await api('logout', { method: 'POST' });
    gate();
  } catch (error) {
    showNotice(error.message);
  } finally {
    $('logout').disabled = false;
  }
});

function renderStats() {
  const totals = state.profile.usage[activePeriod()] || {};
  const ledger = state.ledger?.data;
  const rate = ledger ? cacheHit(ledger) : null;
  const input = n(totals.input) + n(totals.cache_read) + n(totals.cache_write);
  const cards = [
    ['请求数', number.format(n(totals.calls)), `${number.format(n(totals.errors))} 次失败`],
    ['Token 用量', compact.format(input + n(totals.output)), `输入 ${compact.format(input)} · 输出 ${compact.format(n(totals.output))}`],
    ['缓存命中率', rate === null ? '—' : pct(rate), rate === null ? '需要可统计的缓存数据' : `缓存读取 ${compact.format(n(ledger.cache_read))} Token`],
    ['网关计价', price.format(n(totals.cost)), totals.unpriced ? `${totals.unpriced} 笔未计价` : '按 Magpie 记录统计'],
  ];
  $('stats').replaceChildren(...cards.map(([label, value, note], index) => {
    const card = container('article', `stat${index === 2 ? ' featured' : ''}`, node('div', 'stat-label', label), node('strong', 'stat-value', value), node('div', 'stat-note', note));
    if (index === 2) card.title = hitNote;
    return card;
  }));
}
function renderChart() {
  const view = state.ledger;
  const chart = $('chart');
  if (!view?.data) {
    chart.replaceChildren(empty(view?.error || '正在读取调用趋势…'));
    return;
  }
  const points = view.data.series;
  if (!points.length || !points.some((point) => point.calls)) {
    chart.replaceChildren(empty('这个时间范围内没有调用。'));
    return;
  }
  const max = Math.max(...points.map((point) => n(point.calls)));
  const step = 10 ** Math.floor(Math.log10(Math.max(1, max / 3)));
  const scaleMax = Math.ceil(max / (step * 3)) * step * 3;
  const scale = node('div', 'scale');
  scale.setAttribute('aria-hidden', 'true');
  for (let i = 3; i >= 0; i--) scale.append(node('span', '', compact.format(scaleMax * i / 3)));
  const bars = node('div', 'bars');
  bars.setAttribute('role', 'img');
  const label = (point) => view.data.bucket === 'hour' ? stamp(point.time, time).slice(0, 5) : stamp(point.time, day);
  bars.setAttribute('aria-label', points.map((point) => `${label(point)} ${n(point.calls)} 次`).join('，'));
  for (const point of points) {
    const bar = node('i', 'bar');
    bar.style.setProperty('--level', `${100 * n(point.calls) / scaleMax}%`);
    const column = container('div', 'bar-column', bar);
    column.title = `${label(point)} · ${number.format(n(point.calls))} 次`;
    bars.append(column);
  }
  const ticks = [...new Set([0, Math.floor(points.length / 2), points.length - 1])].map((index) => node('span', '', label(points[index])));
  chart.replaceChildren(container('div', 'plot', scale, container('div', '', bars, container('div', 'chart-ticks', ...ticks))));
}
function tableFor(rows, compactView = false) {
  if (!rows.length) return empty('这个时间范围内没有请求记录。');
  const titles = compactView ? ['时间', '客户端', '模型', '缓存命中率', '费用', '耗时', '状态'] :
    ['时间', '客户端', '请求 / 实际模型', '供应商', '输入', '输出', '缓存命中率', '费用', '首字耗时', '总耗时', '状态'];
  const numeric = compactView ? [3, 4, 5] : [4, 5, 6, 7, 8, 9];
  const head = node('tr');
  titles.forEach((title, i) => {
    const th = node('th', numeric.includes(i) ? 'num' : '', title);
    th.scope = 'col';
    head.append(th);
  });
  const body = node('tbody');
  for (const row of rows) {
    const anomalous = cacheAnomaly(row);
    const tr = node('tr', anomalous ? 'cache-anomaly' : '');
    if (anomalous) tr.title = '缓存异常：输入超过 100k，缓存命中率低于 40%';
    const td = (text, klass = '') => {
      const elem = node('td', klass, typeof text === 'string' ? text : undefined);
      if (text instanceof Node) elem.append(text);
      tr.append(elem);
      return elem;
    };
    const input = inputTokens(row);
    const model = row.req || row.model || row.served || '—';
    const actual = row.served || row.model;
    const modelLabel = container('div', '', node('code', '', model));
    if (actual && actual !== model && actual !== model.slice(model.indexOf('/') + 1)) modelLabel.append(node('span', 'secondary', actual));
    const when = td(stamp(row.t, time));
    when.title = stamp(row.t);
    if (!compactView && row.t) when.append(node('span', 'secondary', stamp(row.t, day)));
    td(row.agentName || row.agent || '—');
    td(modelLabel);
    if (!compactView) {
      td(container('div', 'identity', iconFor(row.provider, model), node('span', '', row.providerName || nameOf(row.provider))));
      td(compact.format(input), 'num').title = `${number.format(input)} 输入 · ${number.format(n(row.cache_read))} 缓存读取 · ${number.format(n(row.cache_write))} 缓存写入`;
      td(compact.format(n(row.out)), 'num').title = number.format(n(row.out));
    }
    const rate = cacheHit(row, row.in);
    const hitText = rate === null ? '—' : anomalous && Number(rate.toFixed(2)) >= 40 ? '<40%' : pct(rate);
    const hitCell = td(hitText, rate === null ? 'num' : 'num hit');
    hitCell.title = row.cache_unknown ? '供应商未报告缓存' : hitNote;
    if (anomalous) hitCell.append(node('span', 'anomaly-label', '缓存异常'));
    td(row.priced ? price.format(n(row.cost)) : '—', 'num');
    if (!compactView) td(seconds(row.ttft_ms), 'num');
    td(seconds(row.ms), 'num');
    const status = row.canceled ? '已取消' : row.status ? String(row.status) : '—';
    td(node('span', `status${row.canceled || !row.status ? ' neutral' : row.status >= 400 ? ' bad' : ''}`, status));
    body.append(tr);
  }
  const region = container('div', 'table-scroll', container('table', 'data-table', container('thead', '', head), body));
  region.tabIndex = 0;
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', compactView ? '最近请求' : '请求明细');
  return region;
}
function renderPagination(data, incomplete = false) {
  $('pagination').hidden = !data || (!data.total && !data.offset);
  if (!data || $('pagination').hidden) return;
  const range = data.rows.length ? `${number.format(data.offset + 1)}–${number.format(data.offset + data.rows.length)}` : `等待第 ${data.offset / pageSize + 1} 页`;
  $('request-range').textContent = `${range} / ${incomplete ? '已找到 ' : ''}${number.format(data.total)} 条`;
  $('previous').disabled = data.offset <= 0;
  $('next').disabled = data.offset + pageSize >= data.total;
  if (document.activeElement !== $('page-number')) $('page-number').value = String(Math.floor(data.offset / pageSize) + 1);
}
function requestFilters() {
  return Object.fromEntries(Object.entries(requestSelects).map(([name, [id]]) => [name, $(id).value]).filter(([, value]) => value));
}
function applyRequestChoices(period, data) {
  state.requestChoices = { period };
  state.requestTotal = data.total;
  for (const [id, group, allLabel] of Object.values(requestSelects)) {
    const select = $(id);
    const selected = select.value;
    const selectedLabel = select.selectedOptions[0]?.textContent || selected;
    const choices = Array.isArray(data.choices?.[group]) ? data.choices[group] : [];
    const options = choices.map(({ id: value, name }) => new Option(name === value ? value : `${name} · ${value}`, value));
    if (selected && !choices.some((choice) => choice.id === selected)) options.push(new Option(selectedLabel, selected));
    select.replaceChildren(new Option(allLabel, ''), ...options);
    select.value = selected;
  }
  $('request-choices-status').hidden = true;
}
function requestChoicesError() {
  $('request-choices-status').textContent = '筛选选项或对照总数暂时无法读取，请刷新重试。';
  $('request-choices-status').hidden = false;
}
function renderRequestCounts(view, scan) {
  const anomalous = $('cache-anomaly').checked;
  const hasScan = anomalous && scan?.total !== null && scan?.total !== undefined;
  const count = hasScan ? scan.rows.length : anomalous ? undefined : view?.data?.total;
  const denominator = anomalous ? (hasScan ? scan.scanned : undefined) : state.requestTotal;
  const failed = anomalous ? scan?.error : view?.error;
  $('count-value').textContent = Number.isSafeInteger(count) && !failed ? number.format(count) : '—';
  $('count-note').textContent = failed ? '读取失败' : count === undefined ? '正在读取' : anomalous ? (scan.complete ? '全部筛选结果' : '已筛查部分') : '全部匹配请求';
  $('ratio-value').textContent = '—';
  if (failed) $('ratio-note').textContent = '读取失败';
  else if (!Number.isSafeInteger(count) || !Number.isSafeInteger(denominator)) $('ratio-note').textContent = $('request-choices-status').hidden ? '正在读取对照总数' : '对照总数读取失败';
  else if (count > denominator) $('ratio-note').textContent = '请求记录发生变化，请刷新';
  else if (!denominator) $('ratio-note').textContent = '暂无可统计请求';
  else {
    $('ratio-value').textContent = pct(100 * count / denominator);
    $('ratio-note').textContent = anomalous ? (scan.complete ? '占筛选请求' : '占已筛查请求') : '占本时段全部请求';
  }
}
function renderRequestAmount(view, scan) {
  const anomalous = $('cache-anomaly').checked;
  $('amount-label').textContent = anomalous ? '缓存异常金额' : '请求金额';
  let amount;
  let unpriced;
  let scope;
  if (anomalous) {
    if (scan?.error) {
      $('amount-value').textContent = '—';
      $('amount-note').textContent = '筛查中断';
      return;
    }
    if (scan?.total !== null && scan?.total !== undefined) {
      amount = scan.cost;
      unpriced = scan.unpriced;
      scope = scan.complete ? '全部筛选结果' : '已筛查部分';
    }
  } else if (view?.data) {
    amount = view.data.total === 0 ? 0 : view.data.cost;
    unpriced = view.data.total === 0 ? 0 : view.data.unpriced;
    scope = '全部匹配请求';
  }
  if (!Number.isFinite(amount)) {
    $('amount-value').textContent = '—';
    $('amount-note').textContent = view?.error ? '读取失败' : scope ? '网关未提供金额统计' : '正在读取';
    return;
  }
  $('amount-value').textContent = price.format(n(amount));
  const note = Number.isSafeInteger(unpriced) && unpriced >= 0 ? (unpriced ? `${number.format(unpriced)} 笔未计价` : '按网关计价') : '未计价数量未知';
  $('amount-note').textContent = `${scope} · ${note}`;
}
function renderLedger() {
  const view = state.ledger;
  if (state.tab === 'overview') {
    renderStats();
    renderChart();
    $('recent').replaceChildren(view?.data ? tableFor(view.data.rows.slice(0, 5), true) : empty(view?.error || '正在读取最近请求…'));
    return;
  }
  if (state.tab !== 'requests') return;
  const scan = $('cache-anomaly').checked ? state.anomalyScan : null;
  renderRequestAmount(view, scan);
  renderRequestCounts(view, scan);
  $('cache-scan-status').hidden = !scan;
  if (scan) {
    $('cache-scan-status').textContent = scan.error ? `筛查中断：${scan.error}，请刷新重试。` : scan.total === null ? '正在筛查请求…' :
      `${scan.complete ? '已筛查' : '正在筛查'} ${number.format(scan.scanned)} / ${number.format(scan.total)} 条请求${scan.complete ? '' : '…'}`;
    if (scan.error) {
      $('request-table').replaceChildren(empty('缓存异常筛查未完成，请刷新重试。', true));
      renderPagination(null);
      return;
    }
    const rows = scan.rows.slice(state.offset, state.offset + pageSize);
    const message = scan.complete ? '这个时间范围内没有缓存命中异常。' : '正在筛查缓存异常…';
    $('request-table').replaceChildren(rows.length ? tableFor(rows) : empty(message));
    renderPagination({ offset: state.offset, total: scan.rows.length, rows }, !scan.complete);
    return;
  }
  $('request-table').replaceChildren(view?.data ? tableFor(view.data.rows) : empty(view?.error || '正在读取请求明细…'));
  renderPagination(view?.data);
}
async function scanAnomalies(task, period, filters, failed) {
  const scan = { rows: [], cost: 0, unpriced: 0, scanned: 0, total: null, complete: false, error: '', offset: 0, previousTotal: null, boundary: null };
  state.anomalyScan = scan;
  renderLedger();
  while (!task.signal.aborted) {
    const offset = scan.boundary === null ? scan.offset : scan.offset - 1;
    const query = new URLSearchParams({ period, offset, cache_scan: '1', ...filters });
    if (failed) query.set('failed', '1');
    const data = await api(`requests?${query}`, { signal: task.signal });
    if (task.signal.aborted) return;
    advanceScan(scan, data);
    if (scan.complete && state.offset >= scan.rows.length) state.offset = Math.max(0, Math.floor((scan.rows.length - 1) / pageSize) * pageSize);
    renderLedger();
    if (scan.complete) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
async function loadRequestChoices(task, period) {
  const query = new URLSearchParams({ period, offset: 0, choices: '1' });
  const data = await api(`requests?${query}`, { signal: task.signal });
  if (!task.signal.aborted) applyRequestChoices(period, data);
}
async function loadLedger() {
  requestTask?.abort();
  const task = new AbortController();
  requestTask = task;
  const period = activePeriod();
  const requests = state.tab === 'requests';
  const anomalous = requests && $('cache-anomaly').checked;
  const failed = requests && $('failed').checked;
  const filters = requests ? requestFilters() : {};
  const filtered = failed || Object.keys(filters).length > 0;
  const query = new URLSearchParams({ period, offset: requests ? state.offset : 0, ...filters });
  if (failed) query.set('failed', '1');
  if (requests && !filtered) query.set('choices', '1');
  state.ledger = null;
  state.anomalyScan = null;
  state.requestTotal = null;
  if (requests) $('request-choices-status').hidden = true;
  renderLedger();
  try {
    if (anomalous) {
      if (state.requestChoices?.period !== period) {
        try { await loadRequestChoices(task, period); }
        catch (error) {
          if (task.signal.aborted) return;
          if (error.status === 401) return gate(error.message);
          requestChoicesError();
        }
      }
      if (!task.signal.aborted) await scanAnomalies(task, period, filters, failed);
      return;
    }
    const data = await api(`requests?${query}`, { signal: task.signal });
    if (task.signal.aborted) return;
    if (requests && state.offset && state.offset >= data.total) {
      state.offset = Math.max(0, Math.floor((data.total - 1) / pageSize) * pageSize);
      return loadLedger();
    }
    state.ledger = { data };
    if (requests) {
      if (!filtered) applyRequestChoices(period, data);
      else {
        renderLedger();
        try { await loadRequestChoices(task, period); }
        catch (error) {
          if (task.signal.aborted) return;
          if (error.status === 401) return gate(error.message);
          requestChoicesError();
        }
      }
    }
  } catch (error) {
    if (task.signal.aborted) return;
    if (error.status === 401) return gate(error.message);
    if (anomalous && state.anomalyScan) state.anomalyScan.error = messages[error.message] || error.message;
    else state.ledger = { error: error.message };
  }
  if (state.profile) renderLedger();
}

function windowValue(win) {
  if (win.unlimited) return '不限';
  if (win.text) return win.display || '暂无数据';
  if (Number.isFinite(win.balance)) return `${number.format(win.balance)}${win.unit ? ` ${win.unit}` : ''}`;
  return Number.isFinite(win.remaining) ? `剩余 ${pct(win.remaining)}` : win.display || '暂无数据';
}
function windowView(win, label = win.name || '额度') {
  const section = container('div', 'window', container('div', '', node('span', '', label), node('strong', '', windowValue(win))));
  if (!win.text && !win.unlimited && !Number.isFinite(win.balance) && Number.isFinite(win.remaining)) {
    const meter = node('progress', win.remaining < 20 ? 'low' : '');
    meter.max = 100;
    meter.value = Math.min(100, Math.max(0, win.remaining));
    meter.setAttribute('aria-label', `${label} ${windowValue(win)}`);
    section.append(meter);
  }
  const details = [win.display && !win.text ? win.display : '', win.resetsAt ? `重置于 ${stamp(win.resetsAt)}` : ''].filter(Boolean);
  if (details.length) section.append(node('small', '', details.join(' · ')));
  return section;
}
function cardTitles(cards) {
  const totals = new Map();
  const seen = new Map();
  for (const card of cards) totals.set(card.provider, (totals.get(card.provider) || 0) + 1);
  return cards.map((card) => {
    const ordinal = (seen.get(card.provider) || 0) + 1;
    seen.set(card.provider, ordinal);
    return totals.get(card.provider) > 1 ? [card.plan, `账号 ${ordinal}`].filter(Boolean).join(' · ') : card.plan;
  });
}
function quotaContents(view, preview) {
  if (!view) return [empty('正在读取额度…')];
  if (view.error) return [empty(view.error, true)];
  if (!view.data.length) return [empty('当前密钥暂无可见的额度数据。')];
  const titles = cardTitles(view.data);
  return view.data.slice(0, preview ? 4 : undefined).map((card, index) => {
    const label = card.name || nameOf(card.provider);
    const identity = container('div', 'identity', iconFor(card.provider), container('div', '', node(preview ? 'strong' : 'h3', '', label)));
    if (titles[index]) identity.children[1].append(node('small', '', titles[index]));
    if (preview) {
      const readable = card.windows.filter((win) => !win.text && Number.isFinite(win.remaining));
      const window = readable.reduce((lowest, next) => !lowest || next.remaining < lowest.remaining ? next : lowest, null);
      identity.append(node('span', 'quota-value', card.balance || (window ? windowValue(window) : '暂无数据')));
      return container('div', 'mini-card', identity);
    }
    const section = container('article', 'panel quota-card', identity);
    if (card.balance) section.append(container('div', 'balance', node('span', 'muted', '余额'), node('strong', '', card.balance)));
    for (const win of card.windows) section.append(windowView(win));
    if (!card.balance && !card.windows.length) section.append(node('p', 'muted', '暂无额度数据。'));
    const asOf = card.readAt || card.asOf;
    if (asOf || card.stale) section.append(node('small', `quota-time${card.stale ? ' stale' : ''}`, [asOf ? `读取于 ${stamp(asOf)}` : '', card.stale ? '上次更新未成功' : ''].filter(Boolean).join(' · ')));
    return section;
  });
}
function renderQuotas() {
  $('quota-preview').replaceChildren(...quotaContents(state.quotas, true));
  $('quota-cards').replaceChildren(...quotaContents(state.quotas, false));
}
async function loadQuotas() {
  quotaTask?.abort();
  const task = new AbortController();
  quotaTask = task;
  if (!state.quotas) renderQuotas();
  try {
    const data = await api('quotas', { signal: task.signal });
    if (task.signal.aborted) return;
    state.quotas = { data };
  } catch (error) {
    if (task.signal.aborted) return;
    if (error.status === 401) return gate(error.message);
    state.quotas = { error: error.status === 403 ? '这把密钥未获账号额度查看权限。' : error.message };
  }
  renderQuotas();
}
function renderLimits() {
  const limits = state.profile.limits || [];
  $('limits-section').hidden = limits.length === 0;
  $('limits').replaceChildren(...limits.map((limit) => {
    const titles = { day: '每日预算', week: '每周预算', month: '每月预算', total: '总预算', account: limit.accountWindow || '账号窗口' };
    const label = titles[limit.period] || (limit.hours ? `${limit.hours} 小时预算` : limit.days ? `${limit.days} 天预算` : '密钥预算');
    const heading = container('div', 'identity', iconFor('key'), container('div', '', node('h3', '', label)));
    if (limit.models?.length) heading.children[1].append(node('small', '', limit.models.join(' · ')));
    const card = container('article', 'panel quota-card', heading);
    if (limit.tokenLimit) card.append(windowView({ remaining: 100 * n(limit.tokensLeft) / limit.tokenLimit, display: `${number.format(n(limit.tokensLeft))} / ${number.format(limit.tokenLimit)}`, resetsAt: limit.resetUnknown ? null : limit.reset }, 'Token'));
    if (limit.costLimit) card.append(windowView({ remaining: 100 * n(limit.costLeft) / limit.costLimit, display: `${price.format(n(limit.costLeft))} / ${price.format(limit.costLimit)}`, resetsAt: limit.resetUnknown ? null : limit.reset }, '费用'));
    if (limit.spent) card.append(node('p', 'error', '预算已用完。'));
    return card;
  }));
}

function renderModelProviders() {
  const select = $('model-provider');
  const picked = select.value;
  const providers = new Set(state.profile.models.map((model) => providerOf(model.id)).filter(Boolean));
  select.replaceChildren(new Option('全部来源', ''), ...[...providers].map((provider) => new Option(nameOf(provider), provider)));
  if (providers.has(picked)) select.value = picked;
}
function notify(text) {
  window.clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = window.setTimeout(() => { $('toast').hidden = true; }, 2300);
}
function renderModels() {
  if (!state.profile) return;
  const models = state.profile.models;
  const query = $('model-search').value.trim().toLowerCase();
  const provider = $('model-provider').value;
  const shown = models.filter((model) => (!provider || providerOf(model.id) === provider) && `${model.id} ${model.label || ''}`.toLowerCase().includes(query));
  $('model-count').textContent = shown.length === models.length ? `${models.length} 个模型` : `显示 ${shown.length} / ${models.length} 个模型`;
  if (!shown.length) {
    $('model-list').replaceChildren(empty(state.profile.readOnly ? '这把密钥为只读，无法调用模型。' : models.length ? '没有匹配的模型。' : '没有可用的模型。'));
    return;
  }
  $('model-list').replaceChildren(...shown.map((model) => {
    const provider = providerOf(model.id);
    const label = container('div', '', node('code', '', model.id));
    if (model.label && model.label !== model.id) label.append(node('small', '', model.label));
    const copy = node('button', 'button', '复制 ID');
    copy.type = 'button';
    copy.setAttribute('aria-label', `复制 ${model.id}`);
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(model.id); notify('已复制模型 ID'); }
      catch { notify('无法访问剪贴板，请手动复制 ID'); }
    });
    const tokens = state.modelContexts?.get(model.id);
    const context = tokens ? `上下文 ${number.format(tokens)} Token` : '上下文 —';
    return container('div', 'model-row', container('div', 'identity', iconFor(provider, model.id), label),
      container('div', 'model-meta', node('span', 'badge', nameOf(provider)), node('span', 'model-context', context)), copy);
  }));
}
async function loadModelContexts() {
  modelTask?.abort();
  const task = new AbortController();
  modelTask = task;
  $('model-context-status').textContent = '';
  try {
    const contexts = await api('model-contexts', { signal: task.signal });
    if (task.signal.aborted) return;
    state.modelContexts = new Map(contexts.map(({ id, contextWindow }) => [id, contextWindow]));
  } catch (error) {
    if (task.signal.aborted) return;
    if (error.status === 401) return gate(error.message);
    $('model-context-status').textContent = '暂时无法读取上下文大小。';
  }
  renderModels();
}

function renderPeriod() {
  for (const choice of $(state.tab).querySelectorAll('[data-period]')) {
    choice.setAttribute('aria-pressed', choice.dataset.period === activePeriod());
  }
}
function navigate() {
  if (!state.profile) return;
  requestTask?.abort();
  const wanted = location.hash.slice(1);
  state.tab = Object.hasOwn(pages, wanted) ? wanted : 'overview';
  for (const [id] of Object.entries(pages)) {
    $(id).hidden = id !== state.tab;
    const link = document.querySelector(`[data-tab="${id}"]`);
    if (id === state.tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const [title, subtitle] = pages[state.tab];
  $('heading').textContent = title;
  $('subtitle').textContent = subtitle;
  document.title = `Magpie Me · ${title}`;
  showNotice();
  if (state.tab === 'overview' || state.tab === 'requests') {
    renderPeriod();
    loadLedger();
  }
  if ((state.tab === 'overview' || state.tab === 'quotas') && !state.quotas) loadQuotas();
  if (state.tab === 'models') {
    renderModels();
    if (state.profile.models.length && !state.modelContexts) loadModelContexts();
  }
}
window.addEventListener('hashchange', () => { navigate(); window.scrollTo(0, 0); });
for (const target of all('[data-period-group]')) {
  for (const [period, label] of Object.entries(periods)) {
    const button = node('button', '', label);
    button.type = 'button';
    button.dataset.period = period;
    button.setAttribute('aria-pressed', period === 'today');
    button.addEventListener('click', () => {
      if (activePeriod() === period) return;
      state.selectedPeriods[state.tab] = period;
      if (state.tab === 'requests') state.offset = 0;
      renderPeriod();
      loadLedger();
    });
    target.append(button);
  }
}
$('anomaly-link').addEventListener('click', () => {
  state.selectedPeriods.requests = activePeriod();
  state.offset = 0;
  $('failed').checked = false;
  $('cache-anomaly').checked = true;
  for (const [id] of Object.values(requestSelects)) $(id).value = '';
});
for (const id of ['failed', 'cache-anomaly', ...Object.values(requestSelects).map(([id]) => id)]) {
  $(id).addEventListener('change', () => { state.offset = 0; loadLedger(); });
}
function goToOffset(offset) {
  state.offset = offset;
  if ($('cache-anomaly').checked) renderLedger();
  else loadLedger();
}
$('previous').addEventListener('click', () => goToOffset(Math.max(0, state.offset - pageSize)));
$('next').addEventListener('click', () => goToOffset(state.offset + pageSize));
$('page-jump').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('page-number');
  const page = Number(input.value);
  if (!Number.isSafeInteger(page) || page < 1 || page > 500_000) {
    input.setCustomValidity('请输入 1 至 500000 的整数页码。');
    input.reportValidity();
    input.setCustomValidity('');
    return;
  }
  const scan = $('cache-anomaly').checked ? state.anomalyScan : null;
  const total = scan ? (scan.complete ? scan.rows.length : null) : state.ledger?.data?.total;
  const lastPage = total === null || total === undefined ? page : Math.max(1, Math.ceil(total / pageSize));
  input.value = String(Math.min(page, lastPage));
  goToOffset((Number(input.value) - 1) * pageSize);
});
$('request-refresh').addEventListener('click', () => { state.requestChoices = null; loadLedger(); });
$('quota-refresh').addEventListener('click', async () => {
  $('quota-refresh').disabled = true;
  try { await loadQuotas(); } finally { $('quota-refresh').disabled = false; }
});
$('refresh').addEventListener('click', async () => {
  $('refresh').disabled = true;
  showNotice();
  try {
    const profile = await api('me');
    if (!state.profile) return;
    state.profile = profile;
    modelTask?.abort();
    state.modelContexts = null;
    renderLimits();
    renderModelProviders();
    if (state.tab === 'models') {
      renderModels();
      if (state.profile.models.length) await loadModelContexts();
      return;
    }
    await Promise.all([loadLedger(), loadQuotas()]);
  } catch (error) {
    if (error.status === 401) gate(error.message);
    else showNotice(error.message);
  } finally {
    $('refresh').disabled = false;
  }
});
$('model-search').addEventListener('input', renderModels);
$('model-provider').addEventListener('change', renderModels);
api('me').then(activateProfile).catch((error) => gate(error.status === 401 ? '' : error.message));
