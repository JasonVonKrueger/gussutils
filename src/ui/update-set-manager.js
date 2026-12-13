import { MANAGER_PAGE_SIZE } from '../lib/api.js';
import { isSysId } from '../lib/urls.js';
import { watchTheme } from './theme.js';

const el = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tabId'));
const origin = params.get('origin');
const stateButtons = [...document.querySelectorAll('[data-state]')];
const counts = new Map();
const pendingCounts = new Set();
let listing;
let selected;
let state = 'all';
let view = 'details';
let page = 0;
let offset = 0;
let contentsRun = 0;
let busy = false;
let searchRun = 0;
let searchTimer;
let contentSearch;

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

function matchingSets() {
  const term = el('search').value.trim();
  const mine = el('mine').getAttribute('aria-pressed') === 'true';
  return listing.updateSets.filter((set) =>
    (state === 'all' || set.state === state) &&
    (!mine || set.creator === listing.userName) &&
    (!term || (el('search-mode').value === 'contents'
      ? contentSearch?.ids.has(set.sysId) : set.name.toLowerCase().includes(term.toLowerCase()))));
}

function defaultSet() {
  return listing?.updateSets.find((set) =>
    set.isDefault && set.state === 'in progress');
}

function renderActions() {
  const fallback = defaultSet();
  el('default-set').disabled = busy || !fallback || fallback.sysId === listing.currentId;
  el('refresh').disabled = busy;
  el('new-set').disabled = busy;
  el('make-current').disabled = busy || !selected || selected.sysId === listing.currentId ||
    selected.state !== 'in progress';
}

function renderList(matches) {
  const start = page * MANAGER_PAGE_SIZE;
  const visible = matches.slice(start, start + MANAGER_PAGE_SIZE);
  el('status').textContent = contentSearch?.status ||
    matches.length + (matches.length === 1 ? ' set' : ' sets') +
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
    label.append(name, element('small', set.updated.slice(0, 10)));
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
  const stateLabel = set.stateLabel || 'Unknown state';
  el('state').textContent = stateLabel;
  el('detail-state').textContent = stateLabel;
  el('make-current').textContent = current ? 'Current update set' : 'Make current';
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
    const term = contentSearch?.ids.has(selected.sysId) ? contentSearch.term : '';
    const { records, more } = await request('guss:manager-contents', { updateSetId: selected.sysId, offset, term });
    if (run !== contentsRun) return;
    el('contents-status').textContent = term
      ? (records.length ? 'Showing files matching your search.' : 'No matching files on this page.')
      : (records.length ? '' : 'No customer updates on this page.');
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
      listing = await request('guss:manager-list');
      counts.clear();
      pendingCounts.clear();
      el('mine').disabled = !listing.userName;
      if (!listing.userName) el('mine').setAttribute('aria-pressed', 'false');
      if (contentSearch) searchSets();
      else render({ preferCurrent: !selected });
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
      clearTimeout(searchTimer);
      searchRun++;
      contentSearch = undefined;
      el('mine').setAttribute('aria-pressed', 'false');
      state = 'all';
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

function searchSets() {
  clearTimeout(searchTimer);
  const run = ++searchRun;
  const term = el('search').value.trim();
  const searchContents = el('search-mode').value === 'contents';
  const label = searchContents ? 'Search file contents' : 'Search update set names';
  el('search').placeholder = label;
  el('search').setAttribute('aria-label', label);
  contentSearch = undefined;
  if (searchContents && term) {
    const valid = term.length >= 3 && term.length <= 200 && !/[\r\n^]/.test(term);
    contentSearch = {
      ids: new Set(), term,
      status: valid ? 'Searching file contents…' : 'Enter 3–200 characters without carets or line breaks.'
    };
    if (valid) {
      searchTimer = setTimeout(async () => {
        try {
          const ids = await request('guss:manager-search-contents', { term });
          if (run !== searchRun) return;
          contentSearch = { ids: new Set(ids), term };
        } catch (error) {
          if (run !== searchRun) return;
          contentSearch.status = error.message;
        }
        resetList();
      }, 250);
    }
  }
  resetList();
}

el('search').addEventListener('input', searchSets);
el('search-mode').addEventListener('change', searchSets);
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
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && event.target !== el('search') && event.target !== el('search-mode')) window.close();
});
const owner = params.get('ownerWindowId');
if (owner !== null && !await chrome.windows.get(Number(owner)).catch(() => null)) {
  window.close();
} else {
  await watchTheme();
  await refresh();
}
