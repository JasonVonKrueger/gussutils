import { MANAGER_PAGE_SIZE } from '../lib/api.js';
import { isSysId } from '../lib/urls.js';

const el = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tabId'));
const origin = params.get('origin');
const stateButtons = [...document.querySelectorAll('[data-state]')];
const counts = new Map();
const pendingCounts = new Set();
let listing;
let selected;
let state = 'in progress';
let view = 'details';
let page = 0;
let offset = 0;
let contentsRun = 0;
let busy = false;

async function request(type, fields) {
  const response = await chrome.runtime.sendMessage({ type, tabId, origin, ...fields });
  if (!response || response.error) throw new Error(response?.error || 'GUSS did not respond.');
  return response.data;
}

function showError(message = '') {
  el('error').textContent = message;
  el('error').hidden = !message;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function scopeName(set) {
  return set.scope || 'Global';
}

function matchingSets() {
  const term = el('search').value.trim().toLowerCase();
  const scope = el('scope').value;
  const mine = el('mine').getAttribute('aria-pressed') === 'true';
  return listing.updateSets.filter((set) =>
    (scope === 'all' || set.scopeId === (scope === 'current' ? listing.currentScope : scope)) &&
    (state === 'all' || set.state === state) &&
    (!mine || set.creator === listing.userName) &&
    set.name.toLowerCase().includes(term));
}

function defaultSet() {
  return listing?.updateSets.find((set) =>
    set.isDefault && set.state === 'in progress' && set.scopeId === listing.currentScope);
}

function renderActions() {
  const fallback = defaultSet();
  el('default-set').disabled = busy || !fallback || fallback.sysId === listing.currentId;
  el('refresh').disabled = busy;
  el('new-set').disabled = busy;
  el('make-current').disabled = busy || !selected || selected.sysId === listing.currentId ||
    selected.state !== 'in progress' || selected.scopeId !== listing.currentScope;
  el('make-current').title = selected && selected.scopeId !== listing.currentScope
    ? 'Switch to this application scope in ServiceNow first.' : '';
}

function renderList(matches) {
  const start = page * MANAGER_PAGE_SIZE;
  const visible = matches.slice(start, start + MANAGER_PAGE_SIZE);
  el('status').textContent = matches.length + (matches.length === 1 ? ' set' : ' sets') +
    (listing.truncated ? ' · Results may be incomplete' : '');
  el('sets').replaceChildren(...visible.map((set) => {
    const item = element('li', '');
    const button = element('button', '', 'set-row');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(selected?.sysId === set.sysId));
    button.classList.toggle('current', listing.currentId === set.sysId);
    const label = element('span', '', 'row-label');
    const name = element('strong', set.name);
    name.title = set.name;
    label.append(name, element('small', [scopeName(set), set.updated.slice(0, 10)].filter(Boolean).join(' · ')));
    const badge = element('span', counts.get(set.sysId) ?? '—', 'badge');
    badge.dataset.countFor = set.sysId;
    button.append(label, badge);
    button.addEventListener('click', () => {
      selectSet(set);
      for (const row of el('sets').querySelectorAll('button[aria-pressed="true"]')) {
        row.setAttribute('aria-pressed', 'false');
      }
      button.setAttribute('aria-pressed', 'true');
      void updateCounts([set.sysId]);
    });
    item.append(button);
    return item;
  }));
  el('list-pages').hidden = matches.length <= MANAGER_PAGE_SIZE;
  el('previous').disabled = page === 0;
  el('next').disabled = start + MANAGER_PAGE_SIZE >= matches.length;
  void updateCounts(visible.map((set) => set.sysId).concat(selected?.sysId || []).filter(Boolean));
}

function renderCount() {
  const count = selected && counts.get(selected.sysId);
  el('count').hidden = typeof count !== 'number';
  el('count').textContent = typeof count !== 'number' ? '' : count + (count === 1 ? ' record' : ' records');
}

async function updateCounts(ids) {
  const missing = [...new Set(ids)].filter((id) => !counts.has(id) && !pendingCounts.has(id));
  if (!missing.length) return;
  const activeListing = listing;
  missing.forEach((id) => pendingCounts.add(id));
  try {
    const values = await request('guss:manager-counts', { ids: missing });
    if (activeListing !== listing) return;
    Object.entries(values).forEach(([id, value]) => counts.set(id, value));
  } catch {
    if (activeListing !== listing) return;
    missing.forEach((id) => counts.set(id, '—'));
  } finally {
    if (activeListing === listing) missing.forEach((id) => pendingCounts.delete(id));
  }
  renderCount();
  for (const badge of el('sets').querySelectorAll('[data-count-for]')) {
    badge.textContent = counts.get(badge.dataset.countFor) ?? '—';
  }
}

function selectSet(set) {
  selected = set;
  el('selection').hidden = !set;
  el('empty').hidden = Boolean(set);
  if (!set) {
    contentsRun++;
    renderActions();
    return;
  }
  const current = set.sysId === listing.currentId;
  el('name').textContent = set.name;
  el('state').textContent = set.stateLabel || 'Unknown state';
  el('context').textContent = scopeName(set) + (current ? ' · Your current update set' : '');
  el('make-current').textContent = current ? 'Current update set' : 'Make current';
  el('application').textContent = scopeName(set);
  el('parent').textContent = set.parent || 'None';
  el('creator').textContent = set.creator || '—';
  el('updated').textContent = set.updated || '—';
  el('description').textContent = set.description || 'No description';
  renderCount();
  renderActions();
  setView(view);
}

function setView(nextView) {
  view = nextView;
  offset = 0;
  const details = view === 'details';
  el('details-button').setAttribute('aria-pressed', String(details));
  el('contents-button').setAttribute('aria-pressed', String(!details));
  el('details').hidden = !details;
  el('contents').hidden = details;
  if (details) contentsRun++;
  else void loadContents();
}

async function loadContents() {
  const run = ++contentsRun;
  el('contents-status').textContent = 'Loading contents…';
  el('records').replaceChildren();
  el('record-pages').hidden = true;
  try {
    const { records, more } = await request('guss:manager-contents', { updateSetId: selected.sysId, offset });
    if (run !== contentsRun) return;
    el('contents-status').textContent = records.length ? '' : 'No customer updates on this page.';
    el('records').append(...records.map((record) => {
      const row = element('li', '', 'content-row');
      const button = element('button', record.target_name || record.name || 'Customer update');
      button.type = 'button';
      button.disabled = !isSysId(record.sys_id);
      button.addEventListener('click', () => void runAction(() => request('guss:open-record', {
        tableName: 'sys_update_xml', targetSysId: record.sys_id
      })));
      row.append(button, element('small', [record.type, record.action, record.sys_updated_on].filter(Boolean).join(' · ')));
      return row;
    }));
    el('record-pages').hidden = !offset && !more;
    el('records-previous').disabled = offset === 0;
    el('records-next').disabled = !more;
  } catch (error) {
    if (run !== contentsRun) return;
    el('contents-status').textContent = error.message;
    el('record-pages').hidden = offset === 0;
    el('records-previous').disabled = offset === 0;
    el('records-next').disabled = true;
  }
}

function render({ keepSelection = false, preferCurrent = false } = {}) {
  if (!listing) return;
  const matches = matchingSets();
  const preferredId = preferCurrent ? listing.currentId : selected?.sysId;
  const candidates = keepSelection
    ? matches.slice(page * MANAGER_PAGE_SIZE, (page + 1) * MANAGER_PAGE_SIZE) : matches;
  const preferred = candidates.find((set) => set.sysId === preferredId);
  if (preferred && !keepSelection) page = Math.floor(matches.indexOf(preferred) / MANAGER_PAGE_SIZE);
  page = Math.min(page, Math.max(0, Math.ceil(matches.length / MANAGER_PAGE_SIZE) - 1));
  if (!keepSelection || !preferred) selectSet(preferred || matches[page * MANAGER_PAGE_SIZE]);
  renderList(matches);
  if (preferred && !keepSelection) {
    el('sets').querySelector('button[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }
}

async function runAction(action) {
  if (busy) return;
  busy = true;
  showError();
  renderActions();
  try {
    await action();
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
    renderActions();
  }
}

async function refresh() {
  return runAction(async () => {
    el('status').textContent = 'Loading update sets…';
    try {
      const previousScope = el('scope').value;
      listing = await request('guss:manager-list');
      counts.clear();
      pendingCounts.clear();
      const scopes = new Map(listing.updateSets.map((set) => [set.scopeId, scopeName(set)]));
      const options = [...scopes].sort((a, b) => a[1].localeCompare(b[1]))
        .map(([id, name]) => new Option(name, id));
      el('scope').replaceChildren(new Option('All scopes', 'all'), ...options);
      if (listing.currentId && scopes.has(listing.currentScope)) {
        el('scope').prepend(new Option('Current scope', 'current'));
      }
      if (Array.from(el('scope').options).some((option) => option.value === previousScope)) {
        el('scope').value = previousScope;
      }
      el('mine').disabled = !listing.userName;
      if (!listing.userName) el('mine').setAttribute('aria-pressed', 'false');
      render({ preferCurrent: !selected });
    } catch (error) {
      if (listing) render({ keepSelection: true });
      else el('status').textContent = 'Unable to load update sets.';
      throw error;
    }
  });
}

function changeSet(set) {
  if (!set) return;
  void runAction(async () => {
    await request('guss:manager-switch', { updateSetId: set.sysId });
    listing.currentId = set.sysId;
    if (!matchingSets().some((item) => item.sysId === set.sysId)) {
      el('search').value = '';
      el('scope').value = 'current';
      el('mine').setAttribute('aria-pressed', 'false');
      state = 'in progress';
      stateButtons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.state === state)));
    }
    render({ preferCurrent: true });
  });
}

function resetList() {
  page = 0;
  selected = null;
  render();
}

el('search').addEventListener('input', resetList);
el('scope').addEventListener('change', () => {
  page = 0;
  render({ preferCurrent: el('scope').value === 'current' });
});
for (const button of stateButtons) {
  button.addEventListener('click', () => {
    state = button.dataset.state;
    stateButtons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    resetList();
  });
}
el('mine').addEventListener('click', () => {
  el('mine').setAttribute('aria-pressed', String(el('mine').getAttribute('aria-pressed') !== 'true'));
  resetList();
});
el('previous').addEventListener('click', () => { page--; render({ keepSelection: true }); el('sets').scrollTop = 0; });
el('next').addEventListener('click', () => { page++; render({ keepSelection: true }); el('sets').scrollTop = 0; });
el('records-previous').addEventListener('click', () => { offset -= MANAGER_PAGE_SIZE; void loadContents(); });
el('records-next').addEventListener('click', () => { offset += MANAGER_PAGE_SIZE; void loadContents(); });
el('details-button').addEventListener('click', () => setView('details'));
el('contents-button').addEventListener('click', () => setView('contents'));
el('default-set').addEventListener('click', () => changeSet(defaultSet()));
el('make-current').addEventListener('click', () => changeSet(selected));
el('open-record').addEventListener('click', () => void runAction(() =>
  request('guss:open-update-set', { targetSysId: selected.sysId })));
el('new-set').addEventListener('click', () => void runAction(() => request('guss:create-update-set')));
el('refresh').addEventListener('click', refresh);
el('close').addEventListener('click', () => window.close());
el('theme').setAttribute('aria-pressed', 'false');
el('theme').addEventListener('click', () => {
  document.documentElement.classList.toggle('light');
  el('theme').setAttribute('aria-pressed', String(document.documentElement.classList.contains('light')));
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && event.target !== el('search')) window.close();
});
await refresh();
