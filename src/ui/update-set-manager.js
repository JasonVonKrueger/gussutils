import { MANAGER_PAGE_SIZE } from '../lib/api.js';
import { isSysId } from '../lib/urls.js';
import { watchTheme } from './theme.js';

const el = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tabId'));
const origin = params.get('origin');
const STATE_ORDER = ['in progress', 'complete'];
const counts = new Map();
const pendingCounts = new Set();
const openGroups = new Set(['in progress']);
const groupLimits = new Map();
// Expanded update sets, keyed by sys_id, with their loaded customer updates.
const expanded = new Map();
let listing;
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

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, className, onClick) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function item(...children) {
  const li = element('li');
  li.append(...children);
  return li;
}

function newContents(previous) {
  return {
    records: null, more: false, loading: false, error: '', run: 0,
    openTypes: previous?.openTypes ?? new Set()
  };
}

function matchingSets() {
  const term = el('search').value.trim();
  const mine = el('mine').checked;
  return listing.updateSets.filter((set) =>
    (!mine || set.creator === listing.userName) &&
    (!term || (el('search-mode').value === 'contents'
      ? contentSearch?.ids.has(set.sysId) : set.name.toLowerCase().includes(term.toLowerCase()))));
}

function groupSets(sets) {
  const groups = new Map();
  for (const set of sets) {
    const key = set.state || 'unknown';
    if (!groups.has(key)) groups.set(key, { key, label: set.stateLabel || 'Unknown state', sets: [] });
    groups.get(key).sets.push(set);
  }
  const rank = (key) => {
    const index = STATE_ORDER.indexOf(key);
    return index < 0 ? STATE_ORDER.length : index;
  };
  return [...groups.values()].sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label));
}

function defaultSet() {
  return listing?.updateSets.find((set) => set.isDefault && set.state === 'in progress');
}

function renderToolbar() {
  const fallback = defaultSet();
  el('default-set').disabled = busy || !fallback || fallback.sysId === listing.currentId;
  el('refresh').disabled = busy;
  el('new-set').disabled = busy;
  document.body.classList.toggle('busy', busy);
}

function treeRow(key, label, { open, extra = [], title = label } = {}) {
  const row = element('button', '', 'row');
  row.type = 'button';
  row.dataset.key = key;
  const caret = element('span', open === undefined ? '' : open ? '▾' : '▸', 'caret');
  caret.setAttribute('aria-hidden', 'true');
  const text = element('span', label, 'label');
  text.title = title;
  row.append(caret, text, ...extra);
  if (open !== undefined) row.setAttribute('aria-expanded', String(open));
  return row;
}

function render() {
  if (!listing) return;
  const focused = document.activeElement?.dataset?.key;
  const matches = matchingSets();
  el('status').textContent = contentSearch?.status ||
    matches.length + (matches.length === 1 ? ' set' : ' sets') +
      (listing.truncated ? ' · Results may be incomplete' : '');
  const visibleIds = [];
  el('sets').replaceChildren(...groupSets(matches).map((group) => {
    const open = openGroups.has(group.key);
    const row = treeRow('group:' + group.key, group.label + ' (' + group.sets.length + ')', { open });
    row.addEventListener('click', () => {
      if (open) openGroups.delete(group.key);
      else openGroups.add(group.key);
      render();
    });
    const li = item(row);
    li.className = 'group';
    if (!open) return li;

    const limit = groupLimits.get(group.key) ?? MANAGER_PAGE_SIZE;
    const shown = group.sets.slice(0, limit);
    visibleIds.push(...shown.map((set) => set.sysId));
    const children = element('ul');
    children.append(...shown.map(renderSet));
    const remaining = group.sets.length - shown.length;
    if (remaining > 0) {
      const more = button('Show ' + Math.min(remaining, MANAGER_PAGE_SIZE) + ' more (' + remaining + ' hidden)', 'more', () => {
        groupLimits.set(group.key, limit + MANAGER_PAGE_SIZE);
        render();
      });
      more.dataset.key = 'more:' + group.key;
      children.append(item(more));
    }
    li.append(children);
    return li;
  }));
  if (focused) el('sets').querySelector('[data-key="' + CSS.escape(focused) + '"]')?.focus();
  void updateCounts(visibleIds);
}

function renderSet(set) {
  const entry = expanded.get(set.sysId);
  const current = set.sysId === listing.currentId;
  const extra = [];
  if (current) extra.push(element('span', 'Current', 'current-tag'));
  const count = element('span', String(counts.get(set.sysId) ?? ''), 'count');
  count.dataset.countFor = set.sysId;
  count.title = 'Customer updates in this set';
  extra.push(count);
  const row = treeRow('set:' + set.sysId, set.name, { open: Boolean(entry), extra });
  if (current) row.classList.add('is-current');
  row.addEventListener('click', () => {
    if (entry) expanded.delete(set.sysId);
    else expanded.set(set.sysId, newContents());
    render();
  });
  const li = item(row);
  if (entry) li.append(renderDetail(set, entry, current));
  return li;
}

function renderDetail(set, entry, current) {
  const detail = element('div', '', 'detail');
  const meta = [
    set.creator && 'Created by ' + set.creator,
    set.updated && 'updated ' + set.updated,
    'parent: ' + (set.parent || 'none')
  ].filter(Boolean).join(' · ');
  detail.append(element('p', meta, 'meta'));
  if (set.description) detail.append(element('p', set.description, 'description'));

  const actions = element('div', '', 'detail-actions');
  if (!current) {
    const make = button('Make current', 'link-button', () => changeSet(set.sysId));
    make.disabled = set.state !== 'in progress';
    if (make.disabled) make.title = 'Only in-progress update sets can be made current.';
    actions.append(make);
  }
  actions.append(button('Open record ↗', 'link-button', () => void runAction(() =>
    request('guss:open-update-set', { targetSysId: set.sysId }))));
  detail.append(actions);

  if (!entry.records && !entry.loading && !entry.error) void loadContents(set.sysId, entry);
  detail.append(...renderContents(set, entry));
  return detail;
}

function renderContents(set, entry) {
  const nodes = [];
  const records = entry.records ?? [];
  const types = new Map();
  for (const record of records) {
    const type = String(record.type || '').trim() || 'Unknown type';
    if (!types.has(type)) types.set(type, []);
    types.get(type).push(record);
  }
  const list = element('ul');
  for (const [type, files] of [...types].sort((a, b) => a[0].localeCompare(b[0]))) {
    const open = entry.openTypes.has(type);
    const row = treeRow('type:' + set.sysId + ':' + type, type + ' (' + files.length + ')', { open });
    row.addEventListener('click', () => {
      if (open) entry.openTypes.delete(type);
      else entry.openTypes.add(type);
      render();
    });
    const li = item(row);
    if (open) {
      const children = element('ul');
      children.append(...files.map((record) => {
        const label = record.target_name || record.name || 'Customer update';
        const extra = record.action === 'DELETE' ? [element('span', 'Deleted', 'tag')] : [];
        const file = treeRow('file:' + record.sys_id, label, {
          extra, title: [label, record.action, record.sys_updated_on].filter(Boolean).join(' · ')
        });
        file.disabled = !isSysId(record.sys_id);
        file.addEventListener('click', () => void runAction(() => request('guss:open-record', {
          tableName: 'sys_update_xml', targetSysId: record.sys_id
        })));
        return item(file);
      }));
      li.append(children);
    }
    list.append(li);
  }
  nodes.push(list);

  const term = entry.term;
  let note = '';
  if (entry.loading) note = 'Loading files…';
  else if (entry.error) note = entry.error;
  else if (entry.records && !records.length) note = term ? 'No files match your search.' : 'No customer updates.';
  else if (term && records.length) note = 'Showing files that contain “' + term + '”.';
  if (note) nodes.push(element('p', note, 'note'));

  if (entry.error) {
    nodes.push(button('Try again', 'more', () => {
      entry.error = '';
      render();
    }));
  } else if (entry.more && !entry.loading) {
    const more = button('Load more files', 'more', () => {
      void loadContents(set.sysId, entry);
      render();
    });
    more.dataset.key = 'files:' + set.sysId;
    nodes.push(more);
  }
  return nodes;
}

async function loadContents(sysId, entry) {
  const run = ++entry.run;
  entry.loading = true;
  entry.error = '';
  entry.term = contentSearch?.ids.has(sysId) ? contentSearch.term : '';
  try {
    const { records, more } = await request('guss:manager-contents', {
      updateSetId: sysId, offset: entry.records?.length ?? 0, term: entry.term
    });
    if (run !== entry.run || expanded.get(sysId) !== entry) return;
    entry.records = (entry.records ?? []).concat(records);
    entry.more = more;
  } catch (error) {
    if (run !== entry.run || expanded.get(sysId) !== entry) return;
    entry.error = error.message;
  } finally {
    if (run === entry.run) entry.loading = false;
  }
  render();
}

async function updateCounts(ids) {
  const missing = [...new Set(ids)].filter((id) => !counts.has(id) && !pendingCounts.has(id));
  for (let index = 0; index < missing.length; index += MANAGER_PAGE_SIZE) {
    void loadCounts(missing.slice(index, index + MANAGER_PAGE_SIZE));
  }
}

async function loadCounts(ids) {
  const activeListing = listing;
  ids.forEach((id) => pendingCounts.add(id));
  try {
    const values = await request('guss:manager-counts', { ids });
    if (activeListing !== listing) return;
    Object.entries(values).forEach(([id, value]) => counts.set(id, value));
  } catch {
    if (activeListing !== listing) return;
    ids.forEach((id) => counts.set(id, '—'));
  } finally {
    if (activeListing === listing) ids.forEach((id) => pendingCounts.delete(id));
  }
  for (const badge of el('sets').querySelectorAll('[data-count-for]')) {
    badge.textContent = String(counts.get(badge.dataset.countFor) ?? '');
  }
}

async function runAction(action) {
  if (busy) return;
  busy = true;
  showError();
  renderToolbar();
  try {
    await action();
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
    renderToolbar();
  }
}

// Opens the set's state group and pages far enough to show it, then scrolls to it.
function reveal(sysId) {
  const group = groupSets(matchingSets()).find(({ sets }) => sets.some((set) => set.sysId === sysId));
  if (group) {
    openGroups.add(group.key);
    const index = group.sets.findIndex((set) => set.sysId === sysId);
    const needed = Math.ceil((index + 1) / MANAGER_PAGE_SIZE) * MANAGER_PAGE_SIZE;
    if (needed > (groupLimits.get(group.key) ?? MANAGER_PAGE_SIZE)) groupLimits.set(group.key, needed);
  }
  render();
  el('sets').querySelector('[data-key="set:' + sysId + '"]')?.scrollIntoView({ block: 'nearest' });
}

async function refresh() {
  return runAction(async () => {
    el('status').textContent = 'Loading update sets…';
    try {
      const first = !listing;
      listing = await request('guss:manager-list');
      counts.clear();
      pendingCounts.clear();
      for (const [id, entry] of expanded) expanded.set(id, newContents(entry));
      el('mine').disabled = !listing.userName;
      if (!listing.userName) el('mine').checked = false;
      if (contentSearch) searchSets();
      else if (first && listing.currentId) {
        expanded.set(listing.currentId, newContents());
        reveal(listing.currentId);
      } else render();
    } catch (error) {
      if (listing) render();
      else el('status').textContent = 'Unable to load update sets.';
      throw error;
    }
  });
}

function clearFilters() {
  clearTimeout(searchTimer);
  searchRun++;
  contentSearch = undefined;
  el('search').value = '';
  el('mine').checked = false;
  filtersChanged();
}

function changeSet(sysId) {
  if (!sysId) return;
  void runAction(async () => {
    await request('guss:manager-switch', { updateSetId: sysId });
    listing.currentId = sysId;
    if (!matchingSets().some((set) => set.sysId === sysId)) clearFilters();
    reveal(sysId);
  });
}

// Reloads expanded sets' files and opens every group that has a match.
function filtersChanged() {
  for (const [id, entry] of expanded) expanded.set(id, newContents(entry));
  groupLimits.clear();
  if (!listing) return;
  if (el('search').value.trim()) {
    for (const group of groupSets(matchingSets())) openGroups.add(group.key);
  }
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
        filtersChanged();
      }, 250);
    }
  }
  filtersChanged();
}

el('search').addEventListener('input', searchSets);
el('search-mode').addEventListener('change', searchSets);
el('mine').addEventListener('change', filtersChanged);
el('default-set').addEventListener('click', () => changeSet(defaultSet()?.sysId));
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
