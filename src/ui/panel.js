import { loadArtifacts, loadCurrentUpdateSetId, loadUpdateSetInfo, loadUpdateSetOverlaps, ROW_FETCH_LIMIT } from '../lib/api.js';
import { buildTree, findTreeFile } from '../lib/tree.js';
import { instanceOrigin, recordFromUrl } from '../lib/urls.js';
import { setupFileSearch } from './file-search.js';
import { setupNewFile } from './new-file.js';
import { applyTheme, themeKey, watchTheme } from './theme.js';

const setHeading = document.querySelector('#set-heading');
const setName = document.querySelector('#set-name');
const openSet = document.querySelector('#open-set');
const meta = document.querySelector('#meta');
const notice = document.querySelector('#notice');
const reconnect = document.querySelector('#reconnect');
const tree = document.querySelector('#tree');
const sourceWindow = new URLSearchParams(location.search).get('windowId');
const windowId = sourceWindow === null ? NaN : Number(sourceWindow);
const treeStates = new Map();
let generation = 0;
let activeTabId;
let sessionTabId;
let activeOrigin = '';
let setKey = '';
let renderedTree;
let openTabScan = 0;
const fileSearch = setupFileSearch();
const newFile = setupNewFile();

function showNotice(message) {
  notice.textContent = message;
  notice.hidden = !message;
}

async function checkOverlaps(request, updateSetId, context) {
  function addBadge(row, text, description) {
    const badge = document.createElement('span');
    badge.className = 'conflict-badge';
    badge.textContent = text;
    badge.title = description;
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', description);
    row.append(badge);
  }

  try {
    const { files, incomplete } = await loadUpdateSetOverlaps(request, updateSetId);
    if (context !== renderedTree) return;
    const matches = new Map(files.map(({ record, sets }) => [record.name.trim(), sets]));
    for (const folder of context.nodes) {
      let count = 0;
      for (const file of folder.children) {
        const sets = matches.get(file.xmlName);
        if (!sets) continue;
        const names = [...sets.values()].sort((a, b) => a.localeCompare(b));
        addBadge(context.fileRows.get(file), '⚠︎', 'Also in ' + names.join(', '));
        count++;
      }
      if (count) {
        addBadge(context.folderRows.get(folder), '⚠︎ ' + count,
          count === 1 ? '1 file shared with another update set' : count + ' files shared with other update sets');
      }
    }
    if (incomplete) {
      showNotice([notice.textContent, 'Some customer updates could not be checked for overlap.'].filter(Boolean).join(' '));
    }
  } catch {
    if (context !== renderedTree) return;
    showNotice([notice.textContent, 'Could not check for customer updates in other in-progress update sets.']
      .filter(Boolean).join(' '));
  }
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

async function updateOpenTabs() {
  const context = renderedTree;
  if (!context?.tabBadges.size) return;
  const scan = ++openTabScan;
  const tabs = await chrome.tabs.query({}).catch(() => null);
  if (!tabs || context !== renderedTree || scan !== openTabScan) return;
  const records = new Set();
  for (const tab of tabs) {
    if (tab.incognito !== context.tab.incognito) continue;
    const record = recordFromUrl(tab.pendingUrl || tab.url);
    if (record?.origin === context.origin) records.add(record.tableName + '/' + record.targetSysId);
  }
  for (const [file, badge] of context.tabBadges) {
    const open = records.has(file.tableName + '/' + file.targetSysId.toLowerCase());
    badge.hidden = !open;
    const row = context.fileRows.get(file);
    if (open) row.setAttribute('aria-description', 'Open in a Chrome tab');
    else row.removeAttribute('aria-description');
  }
}

function renderNode(node, context) {
  const li = document.createElement('li');
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'row';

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

  const { state, origin, key } = context;
  if (node.kind === 'folder') {
    context.folderRows.set(node, row);
    const children = document.createElement('ul');
    children.append(...node.children.map((child) => renderNode(child, context)));
    li.append(children);
    function setOpen(open) {
      row.setAttribute('aria-expanded', String(open));
      caret.textContent = open ? '▾' : '▸';
      children.hidden = !open;
    }
    context.openFolder.set(node, () => {
      state.folders.add(node.typeName);
      setOpen(true);
    });
    setOpen(state.folders.has(node.typeName));
    row.addEventListener('click', () => {
      const open = !state.folders.has(node.typeName);
      if (open) state.folders.add(node.typeName);
      else state.folders.delete(node.typeName);
      setOpen(open);
    });
  } else {
    context.fileRows.set(node, row);
    const badge = document.createElement('span');
    badge.className = 'open-tab-badge';
    badge.textContent = '↗';
    badge.title = 'Open in a Chrome tab';
    badge.hidden = true;
    badge.setAttribute('aria-hidden', 'true');
    row.append(badge);
    context.tabBadges.set(node, badge);
    if (node === state.selected) row.setAttribute('aria-current', 'true');
    row.addEventListener('click', async () => {
      tree.querySelector('[aria-current]')?.removeAttribute('aria-current');
      row.setAttribute('aria-current', 'true');
      state.selected = node;
      try {
        await call(context.tab, origin, 'guss:open-record', {
          tableName: node.tableName, targetSysId: node.targetSysId
        });
      } catch (error) {
        if (setKey === key) showNotice(error.message);
      }
    });
  }
  return li;
}

function clearTree() {
  renderedTree = undefined;
  tree.replaceChildren();
  setHeading.hidden = true;
  fileSearch.setContext(null);
  newFile.setContext(null);
  setKey = '';
}

async function load({ refresh = false } = {}) {
  const requestId = ++generation;
  let readTabId;
  try {
    if (!Number.isInteger(windowId) || windowId < 0) {
      meta.textContent = 'Open GUSS from the Chrome toolbar on a ServiceNow tab.';
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (requestId !== generation) return;

    const address = tab?.pendingUrl || tab?.url;
    const origin = instanceOrigin(address);
    activeTabId = tab?.id;
    if (!origin) {
      clearTree();
      reconnect.hidden = true;
      activeOrigin = '';
      showNotice('');
      meta.textContent = 'Select a ServiceNow tab in the original Chrome window.';
      return;
    }

    if (origin !== activeOrigin) {
      clearTree();
      showNotice('');
      meta.textContent = '';
    }
    activeOrigin = origin;
    reconnect.hidden = true;
    const { tabId, userId } = await call(tab, origin, 'guss:read-context');
    if (requestId !== generation) return;
    readTabId = tabId;
    sessionTabId = tabId;
    const request = (path) => call({ id: tabId }, origin, 'guss:get', { path });
    const updateSetId = await loadCurrentUpdateSetId(request, userId);
    if (requestId !== generation) return;
    const key = origin + '/' + updateSetId;
    if (renderedTree?.key === key && !refresh) {
      const context = renderedTree;
      context.tab = tab;
      context.readTabId = tabId;
      const match = findTreeFile(context.nodes, address);
      if (match) {
        tree.querySelector('[aria-current]')?.removeAttribute('aria-current');
        context.fileRows.get(match.file).setAttribute('aria-current', 'true');
        context.state.selected = match.file;
        context.openFolder.get(match.folder)();
      }
      return;
    }
    const [info, artifacts] = await Promise.all([
      loadUpdateSetInfo(request, updateSetId),
      loadArtifacts(request, updateSetId)
    ]);
    if (requestId !== generation) return;

    clearTree();
    showNotice('');
    setKey = key;
    if (!treeStates.has(setKey)) treeStates.set(setKey, { folders: new Set(), selected: null });
    const state = treeStates.get(setKey);
    const nodes = buildTree(artifacts.records);
    const match = findTreeFile(nodes, tab.pendingUrl || tab.url);
    state.selected = match?.file ?? null;
    if (match) state.folders.add(match.folder.typeName);
    const context = {
      tab, origin, key, state, nodes, readTabId: tabId,
      fileRows: new Map(), folderRows: new Map(), openFolder: new Map(), tabBadges: new Map()
    };
    renderedTree = context;
    tree.replaceChildren(...nodes.map((node) => renderNode(node, context)));
    void updateOpenTabs();
    setName.textContent = info.name;
    setName.title = info.name;
    openSet.onclick = async () => {
      try {
        await call(context.tab, origin, 'guss:open-update-set', { targetSysId: updateSetId });
      } catch (error) {
        if (setKey === context.key) showNotice(error.message);
      }
    };
    setHeading.hidden = false;
    fileSearch.setContext({
      nodes, name: info.name, updateSetId, truncated: artifacts.truncated,
      request: (path) => call({ id: context.readTabId }, origin, 'guss:get', { path }),
      open: (fields) => call(context.tab, origin, 'guss:open-record', fields)
    });
    newFile.setContext({
      origin, name: info.name, userId,
      request: (path) => call({ id: context.readTabId }, origin, 'guss:get', { path }),
      create: (tableName) => call(context.tab, origin, 'guss:new-record', { tableName })
    });
    meta.textContent = nodes.length ? '' : 'No artifacts found in current update set.';
    if (artifacts.truncated) {
      showNotice('This update set has ' + ROW_FETCH_LIMIT + '+ artifacts. The file list may be incomplete.');
    }
    void checkOverlaps(request, updateSetId, context);
  } catch (error) {
    if (requestId !== generation) return;
    if (readTabId !== undefined) {
      // The source may close between frame discovery and the first API call.
      const source = await chrome.tabs.get(readTabId).catch(() => null);
      if (requestId !== generation) return;
      if (!source) return load();
    }
    clearTree();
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
  const pages = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const existing = pages.find((page) => page.documentUrl === url);
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }

  const parent = await chrome.windows.get(windowId);
  const width = Math.min(maxWidth, parent.width || maxWidth);
  await chrome.windows.create({
    url,
    incognito: parent.incognito,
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

bindMenuAction('#about-button', () => {
  document.querySelector('#about-version').textContent = 'Version ' + chrome.runtime.getManifest().version;
  document.querySelector('#about-dialog').showModal();
});
await watchTheme();
for (const button of document.querySelectorAll('#about-dialog [data-theme]')) {
  button.addEventListener('click', async () => {
    const theme = button.dataset.theme;
    applyTheme(theme);
    try {
      await chrome.storage.local.set({ [themeKey]: theme });
    } catch (error) {
      showNotice(error.message);
    }
  });
}
bindMenuAction('#new-file', () => newFile.open());
bindMenuAction('#refresh-files', () => load({ refresh: true }));
bindMenuAction('#manage-update-sets', async () => {
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  const origin = instanceOrigin(tab?.pendingUrl || tab?.url);
  if (!origin) throw new Error('Open a signed-in ServiceNow tab to manage update sets.');
  const url = chrome.runtime.getURL('src/ui/update-set-manager.html');
  const [parent, owner] = await Promise.all([chrome.windows.get(windowId), chrome.windows.getCurrent()]);
  await openPopup(url + '?' + new URLSearchParams({ tabId: tab.id, origin, ownerWindowId: owner.id }),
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
chrome.tabs.onCreated.addListener(() => void updateOpenTabs());
chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  const completed = changes.status === 'complete';
  if (changes.url || changes.status) void updateOpenTabs();
  if (tabId === activeTabId && tab.windowId === windowId) {
    if (completed || (changes.url && (!activeOrigin || instanceOrigin(changes.url) !== activeOrigin))) load();
  } else if (completed && !reconnect.hidden && activeOrigin && instanceOrigin(tab.url) === activeOrigin) {
    load();
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void updateOpenTabs();
  if (tabId === sessionTabId && tabId !== activeTabId) {
    sessionTabId = undefined;
    load();
  }
});
chrome.tabs.onReplaced.addListener(() => void updateOpenTabs());
load();
