import { loadArtifacts, loadCurrentUpdateSetId, loadUpdateSetInfo, loadUpdateSetOverlaps, ROW_FETCH_LIMIT } from '../lib/api.js';
import { buildTree, findTreeFile } from '../lib/tree.js';
import { instanceOrigin } from '../lib/urls.js';
import { setupFileSearch } from './file-search.js';

const setHeading = document.querySelector('#set-heading');
const setName = document.querySelector('#set-name');
const openSet = document.querySelector('#open-set');
const meta = document.querySelector('#meta');
const notice = document.querySelector('#notice');
const reconnect = document.querySelector('#reconnect');
const tree = document.querySelector('#tree');
const windowId = (await chrome.windows.getCurrent()).id;
const treeStates = new Map();
let generation = 0;
let activeTabId;
let sessionTabId;
let activeOrigin = '';
let setKey = '';
const fileSearch = setupFileSearch();

function showNotice(message) {
  notice.textContent = message;
  notice.hidden = !message;
}

function markOverlap(row, symbol, description) {
  const badge = document.createElement('span');
  badge.className = 'overlap-badge';
  badge.textContent = symbol;
  badge.title = description;
  badge.setAttribute('aria-hidden', 'true');
  row.setAttribute('aria-description', description);
  row.append(badge);
}

async function checkOverlaps(request, updateSetId, requestId, nodes, rows) {
  let status = '';
  try {
    const { files, incomplete } = await loadUpdateSetOverlaps(request, updateSetId);
    if (requestId !== generation) return;
    const matches = new Map(files.map(({ record, sets }) => [record.name.trim(), sets]));
    for (const folder of nodes) {
      let count = 0;
      for (const file of folder.children) {
        const sets = matches.get(file.xmlName);
        if (!sets) continue;
        const names = [...sets.values()].sort((a, b) => a.localeCompare(b));
        markOverlap(rows.get(file), '⚠︎', 'Also in ' + names.join(', '));
        count++;
      }
      if (count) {
        const description = count === 1 ? '1 file shared with another update set'
          : count + ' files shared with other update sets';
        markOverlap(rows.get(folder), '⚠︎ ' + count, description);
      }
    }
    if (incomplete) status = 'Some customer updates could not be checked for overlap.';
  } catch {
    if (requestId !== generation) return;
    status = 'Could not check for customer updates in other in-progress update sets.';
  }
  if (status) showNotice([notice.textContent, status].filter(Boolean).join(' '));
}

async function call(tab, origin, type, fields) {
  const response = await chrome.runtime.sendMessage({ tabId: tab.id, origin, type, ...fields });
  if (response?.error) {
    const error = new Error(response.error);
    error.code = response.code;
    throw error;
  }
  if (!response) throw new Error('The GUSS service worker did not respond.');
  return response.data;
}

async function openRecord(tab, origin, type, fields) {
  const target = await call(tab, origin, type, fields);
  try {
    // Open from the document that received the click, before switching tabs.
    await chrome.sidePanel.open({ tabId: target.tabId });
  } finally {
    await chrome.tabs.update(target.tabId, { active: true });
    if (target.windowId !== windowId) await chrome.windows.update(target.windowId, { focused: true });
  }
}

function renderNode(node, context) {
  const li = document.createElement('li');
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'row';
  context.rows.set(node, row);

  const caret = document.createElement('span');
  caret.className = 'caret';
  caret.setAttribute('aria-hidden', 'true');
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = node.kind === 'folder' ? '📁' : '📄';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = node.name;
  label.title = node.name;
  row.append(caret, icon, label);
  li.append(row);

  const { state, tab, origin, key } = context;
  if (node.kind === 'folder') {
    const children = document.createElement('ul');
    children.append(...node.children.map((child) => renderNode(child, context)));
    li.append(children);
    function setOpen(open) {
      row.setAttribute('aria-expanded', String(open));
      caret.textContent = open ? '▾' : '▸';
      children.hidden = !open;
    }
    setOpen(state.folders.has(node.typeName));
    row.addEventListener('click', () => {
      const open = !state.folders.has(node.typeName);
      if (open) state.folders.add(node.typeName);
      else state.folders.delete(node.typeName);
      setOpen(open);
    });
  } else {
    if (node === state.selected) row.setAttribute('aria-current', 'true');
    row.addEventListener('click', async () => {
      tree.querySelector('[aria-current]')?.removeAttribute('aria-current');
      row.setAttribute('aria-current', 'true');
      state.selected = node;
      try {
        await openRecord(tab, origin, 'guss:open-record', {
          tableName: node.tableName, targetSysId: node.targetSysId
        });
      } catch (error) {
        if (setKey === key) showNotice(error.message);
      }
    });
  }
  return li;
}

async function load() {
  const requestId = ++generation;
  fileSearch.setContext(null);
  let readTabId;
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (requestId !== generation) return;

    const address = tab?.pendingUrl || tab?.url;
    const origin = instanceOrigin(address);
    activeTabId = tab?.id;
    if (!origin) return;

    if (origin !== activeOrigin) {
      tree.replaceChildren();
      setHeading.hidden = true;
      setKey = '';
    }
    activeOrigin = origin;
    reconnect.hidden = true;
    showNotice('');
    meta.textContent = '';
    const { tabId, userId } = await call(tab, origin, 'guss:read-context');
    if (requestId !== generation) return;
    readTabId = tabId;
    sessionTabId = tabId;
    const request = (path) => call({ id: tabId }, origin, 'guss:get', { path });
    const updateSetId = await loadCurrentUpdateSetId(request, userId);
    const [info, artifacts] = await Promise.all([
      loadUpdateSetInfo(request, updateSetId),
      loadArtifacts(request, updateSetId)
    ]);
    if (requestId !== generation) return;

    setKey = origin + '/' + updateSetId;
    if (!treeStates.has(setKey)) treeStates.set(setKey, { folders: new Set(), selected: null });
    const state = treeStates.get(setKey);
    const nodes = buildTree(artifacts.records);
    const match = findTreeFile(nodes, tab.pendingUrl || tab.url);
    state.selected = match?.file ?? null;
    if (match) state.folders.add(match.folder.typeName);
    const rows = new Map();
    const context = { tab, origin, key: setKey, state, rows };
    tree.replaceChildren(...nodes.map((node) => renderNode(node, context)));
    setName.textContent = info.name;
    openSet.onclick = async () => {
      try {
        await openRecord(tab, origin, 'guss:open-update-set', { targetSysId: updateSetId });
      } catch (error) {
        if (setKey === context.key) showNotice(error.message);
      }
    };
    setHeading.hidden = false;
    fileSearch.setContext({
      nodes, name: info.name, updateSetId, request, truncated: artifacts.truncated,
      open: (fields) => openRecord(tab, origin, 'guss:open-record', fields)
    });
    meta.textContent = nodes.length ? '' : 'No artifacts found in current update set.';
    if (artifacts.truncated) {
      showNotice('This update set has ' + ROW_FETCH_LIMIT + '+ artifacts. The file list may be incomplete.');
    }
    void checkOverlaps(request, updateSetId, requestId, nodes, rows);
  } catch (error) {
    if (requestId !== generation) return;
    if (readTabId !== undefined) {
      // The source may close between frame discovery and the first API call.
      const source = await chrome.tabs.get(readTabId).catch(() => null);
      if (requestId !== generation) return;
      if (!source) return load();
    }
    tree.replaceChildren();
    setHeading.hidden = true;
    setKey = '';
    meta.textContent = 'Unable to load the current update set.';
    reconnect.hidden = error.code !== 'NO_SESSION_FRAME';
    showNotice(error.message);
  }
}

reconnect.addEventListener('click', async () => {
  reconnect.disabled = true;
  const origin = activeOrigin;
  try {
    if (origin) await chrome.tabs.create({ windowId, url: origin + '/', active: false });
  } catch (error) {
    if (origin === activeOrigin) showNotice(error.message);
  } finally {
    reconnect.disabled = false;
  }
});

const panelMenu = document.querySelector('#panel-menu');
const menuToggle = panelMenu.querySelector('summary');
async function openPopup(url, height, maxWidth = 680) {
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((tab) => (tab.pendingUrl || tab.url) === url);
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }

  const parent = await chrome.windows.get(windowId);
  const width = Math.min(maxWidth, parent.width || maxWidth);
  await chrome.windows.create({
    url,
    type: 'popup',
    width,
    height,
    left: (parent.left ?? 0) + Math.round(((parent.width ?? width) - width) / 2),
    top: (parent.top ?? 0) + 72
  });
}

function bindMenuAction(selector, open) {
  document.querySelector(selector).addEventListener('click', async () => {
    panelMenu.open = false;
    menuToggle.focus();
    try {
      await open();
    } catch (error) {
      showNotice(error.message);
    }
  });
}

bindMenuAction('#create-update-set', async () => {
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  const origin = instanceOrigin(tab?.pendingUrl || tab?.url);
  if (!origin) throw new Error('Open a signed-in ServiceNow tab to create an update set.');
  await call(tab, origin, 'guss:create-update-set');
});
bindMenuAction('#about-button', () => openPopup(chrome.runtime.getURL('src/sidepanel/about.html'), 240));
bindMenuAction('#pick-update-set', async () => {
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  const origin = instanceOrigin(tab?.pendingUrl || tab?.url);
  if (!origin) throw new Error('Open a signed-in ServiceNow tab to browse update sets.');
  const url = chrome.runtime.getURL('src/sidepanel/update-sets.html');
  await openPopup(url + '?' + new URLSearchParams({ tabId: tab.id, origin }), 520);
});

bindMenuAction('#manage-update-sets', async () => {
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  const origin = instanceOrigin(tab?.pendingUrl || tab?.url);
  if (!origin) throw new Error('Open a signed-in ServiceNow tab to manage update sets.');
  const url = chrome.runtime.getURL('src/sidepanel/update-set-manager.html');
  const parent = await chrome.windows.get(windowId);
  await openPopup(url + '?' + new URLSearchParams({ tabId: tab.id, origin }),
    Math.min(900, (parent.height || 900) - 80), 1200);
});

panelMenu.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && panelMenu.open) {
    panelMenu.open = false;
    menuToggle.focus();
  }
});
document.addEventListener('click', (event) => {
  if (!panelMenu.contains(event.target)) panelMenu.open = false;
});
chrome.tabs.onActivated.addListener(({ windowId: activatedWindow }) => {
  if (activatedWindow === windowId) load();
});
chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  const completed = changes.status === 'complete';
  if (tabId === activeTabId && tab.windowId === windowId) {
    if (completed || (changes.url && (!activeOrigin || instanceOrigin(changes.url) !== activeOrigin))) load();
  } else if (completed && !reconnect.hidden && activeOrigin && instanceOrigin(tab.url) === activeOrigin) {
    load();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === sessionTabId && tabId !== activeTabId) {
    sessionTabId = undefined;
    load();
  }
});
load();
