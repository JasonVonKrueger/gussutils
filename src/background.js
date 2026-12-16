import { loadCurrentUpdateSetId, loadManagerContents, loadManagerCounts, loadManagerSets, searchManagerContents } from './lib/api.js';
import { buildNewRecordUrl, buildRecordUrl, instanceOrigin, isSysId, recordFromUrl } from './lib/urls.js';

const managerUrl = chrome.runtime.getURL('src/ui/update-set-manager.html');
const managerReads = ['guss:manager-list', 'guss:manager-counts', 'guss:manager-contents', 'guss:manager-search-contents'];
const managerMessages = [...managerReads, 'guss:create-update-set', 'guss:manager-switch',
  'guss:open-update-set', 'guss:open-record'];
const panelUrl = chrome.runtime.getURL('src/ui/index.html');
const openingWindows = new Map();
const framePrefix = (tabId) => 'guss:frame:' + tabId + ':';

// The extension's own open pages. Unlike tab URLs, these need no "tabs" permission.
const extensionTabs = () => chrome.runtime.getContexts({ contextTypes: ['TAB'] });

async function registerFrame(sender) {
  const origin = instanceOrigin(sender.url);
  if (!origin || !sender.tab || !sender.documentId) return;

  await chrome.storage.session.set({
    [framePrefix(sender.tab.id) + sender.frameId]: {
      origin, frameId: sender.frameId, documentId: sender.documentId
    }
  });
}

async function sendToFrame(tabId, origin, frame, message) {
  const response = await chrome.tabs.sendMessage(tabId, { ...message, origin }, {
    documentId: frame.documentId
  });
  if (response?.error) throw new Error(response.error);
  if (!response) throw new Error('The ServiceNow frame is unavailable.');
  return response.data;
}

async function inspectFrames(tabId, origin) {
  const prefix = framePrefix(tabId);
  const stored = await chrome.storage.session.get(null);
  const candidates = Object.entries(stored)
    .filter(([key, frame]) => key.startsWith(prefix) && frame.origin === origin)
    .map(([, frame]) => frame)
    .sort((a, b) => a.frameId - b.frameId);

  const results = await Promise.allSettled(candidates.map(async (frame) => ({
    ...await sendToFrame(tabId, origin, frame, { type: 'guss:bridge-inspect' }),
    ...frame
  })));
  return results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
}

async function findReadContext(tab, origin, activeFrames) {
  const activeUserId = activeFrames.find((frame) => frame.userId)?.userId;
  let foundToken = activeFrames.some((frame) => frame.hasToken);
  if (foundToken && activeUserId) return { tabId: tab.id, userId: activeUserId };

  const tabs = await chrome.tabs.query({});
  const candidates = tabs.filter((candidate) => candidate.id !== tab.id &&
    candidate.incognito === tab.incognito &&
    instanceOrigin(candidate.pendingUrl || candidate.url) === origin);
  candidates.sort((a, b) => Number(b.windowId === tab.windowId) - Number(a.windowId === tab.windowId));

  // Use the active document when it can identify the session. A newly opened
  // form may still be loading or may lack the globals exposed by the shell.
  for (const candidate of candidates) {
    const frames = await inspectFrames(candidate.id, origin);
    if (!frames.some((frame) => frame.hasToken)) continue;
    foundToken = true;
    const userId = frames.find((frame) => frame.userId)?.userId;
    if (userId) return { tabId: candidate.id, userId };
  }

  if (foundToken) throw new Error('Unable to identify the signed-in ServiceNow user.');
  const error = new Error('GUSS needs a signed-in ServiceNow page to load the current set.');
  error.code = 'NO_SESSION_FRAME';
  throw error;
}

const openingRecords = new Map();

// Serialize lookup and naming so rapid opens cannot create duplicate groups.
let grouping = Promise.resolve();
function groupFileTab({ id, windowId, pinned }) {
  if (pinned) return;
  grouping = grouping.then(async () => {
    const [group] = await chrome.tabGroups.query({ windowId, title: 'GUSS' });
    if (group) {
      await chrome.tabs.group({ tabIds: id, groupId: group.id });
    } else {
      const groupId = await chrome.tabs.group({ tabIds: id, createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { title: 'GUSS' });
    }
  }).catch((error) => {
    // A grouping failure should never prevent the user from opening a file.
    console.warn('GUSS could not group the file tab', error);
  });
  return grouping;
}

async function prepareRecordTab(tab, origin, tableName, targetSysId, { standalone = false } = {}) {
  const url = buildRecordUrl(origin, tableName, targetSysId, { standalone });
  if (!url) throw new Error('Unable to derive target table/sys_id from this update XML record.');

  const key = url.toLowerCase();
  if (openingRecords.has(key)) return openingRecords.get(key);
  const opening = (async () => {
    const tabs = await chrome.tabs.query({});
    let existing = tabs.find((candidate) => {
      const address = candidate.pendingUrl || candidate.url;
      const record = recordFromUrl(address);
      if (record && standalone) {
        const currentUrl = new URL(address);
        if (currentUrl.pathname !== '/' + tableName + '.do' ||
            currentUrl.searchParams.get('sysparm_use_polaris') !== 'false') return false;
      }
      return record?.origin === origin && record.tableName === tableName &&
        record.targetSysId === targetSysId.toLowerCase();
    });
    if (!existing && !standalone) {
      // A Polaris shell can contain the form even when its top-level URL has no record ID.
      const shells = tabs.filter((candidate) => {
        const address = candidate.pendingUrl || candidate.url;
        return instanceOrigin(address) === origin && new URL(address).pathname.startsWith('/now/nav/ui/');
      });
      const matchingShells = await Promise.all(shells.map(async (candidate) => {
        const frames = await inspectFrames(candidate.id, origin);
        return frames.some(({ form }) => form?.tableName === tableName &&
          form.targetSysId.toLowerCase() === targetSysId.toLowerCase()) ? candidate : null;
      }));
      existing = matchingShells.find(Boolean);
    }
    const target = existing ?? await chrome.tabs.create({ windowId: tab.windowId, url, active: false });
    if (!standalone) await groupFileTab(target);
    return { tabId: target.id, windowId: target.windowId };
  })();
  openingRecords.set(key, opening);
  try {
    return await opening;
  } finally {
    openingRecords.delete(key);
  }
}

async function changeUpdateSet(tab, origin, frameTabId, frame, updateSetId, confirm) {
  const result = await sendToFrame(frameTabId, origin, frame, {
    type: 'guss:bridge-switch', updateSetId
  });
  await confirm();
  const currentTab = await chrome.tabs.get(tab.id).catch(() => null);
  if (instanceOrigin(currentTab?.pendingUrl || currentTab?.url) === origin) {
    await chrome.tabs.reload(tab.id);
  }
  return result;
}

async function handlePanel(message, fromManager) {
  if (!Number.isInteger(message.tabId)) throw new Error('No active ServiceNow tab.');
  const tab = await chrome.tabs.get(message.tabId);
  const origin = instanceOrigin(tab.pendingUrl || tab.url);
  if (!origin || origin !== message.origin) throw new Error('Open a ServiceNow tab to use GUSS.');

  const opensSet = message.type === 'guss:open-update-set';
  if (opensSet || message.type === 'guss:open-record') {
    const target = await prepareRecordTab(tab, origin, opensSet ? 'sys_update_set' : message.tableName,
      message.targetSysId, { standalone: opensSet });
    await chrome.tabs.update(target.tabId, { active: true });
    if (target.windowId !== tab.windowId) await chrome.windows.update(target.windowId, { focused: true });
    return;
  }

  if (!fromManager && message.type === 'guss:new-record') {
    const url = buildNewRecordUrl(origin, message.tableName);
    if (!url) throw new Error('Invalid table name.');
    const created = await chrome.tabs.create({ windowId: tab.windowId, url });
    await groupFileTab(created);
    return;
  }

  if (fromManager && message.type === 'guss:create-update-set') {
    const query = new URLSearchParams({ sys_id: '-1', sysparm_stack: 'no', sysparm_query: 'application=global' });
    await chrome.tabs.create({ windowId: tab.windowId, url: origin + '/sys_update_set.do?' + query });
    return;
  }

  const frames = await inspectFrames(tab.id, origin);
  const switching = fromManager && message.type === 'guss:manager-switch';
  if (fromManager && (managerReads.includes(message.type) || switching)) {
    if (switching && !isSysId(message.updateSetId)) {
      throw new Error('Invalid update set ID.');
    }
    const context = await findReadContext(tab, origin, frames);
    const readFrames = context.tabId === tab.id ? frames : await inspectFrames(context.tabId, origin);
    const frame = readFrames.find((candidate) => candidate.hasToken);
    if (!frame) throw new Error('The ServiceNow session frame is unavailable. Reopen the manager.');
    const request = (path) => sendToFrame(context.tabId, origin, frame, {
      type: 'guss:bridge-get', path
    });
    if (switching) {
      const confirm = async () => {
        if (await loadCurrentUpdateSetId(request, context.userId) !== message.updateSetId) {
          throw new Error('ServiceNow did not confirm the new current update set. Refresh and try again.');
        }
      };
      return changeUpdateSet(tab, origin, context.tabId, frame, message.updateSetId, confirm);
    }
    switch (message.type) {
      case 'guss:manager-list':
        return loadManagerSets(request, context.userId);
      case 'guss:manager-counts':
        return loadManagerCounts(request, message.ids);
      case 'guss:manager-contents':
        return loadManagerContents(request, message.updateSetId, message.offset, message.term);
      case 'guss:manager-search-contents':
        return searchManagerContents(request, message.term);
    }
  }
  if (message.type === 'guss:read-context') {
    return findReadContext(tab, origin, frames);
  }
  if (message.type === 'guss:inspect') {
    return frames.map(({ frameId, pathname, hasToken, userId, form }) => ({
      frameId, pathname, hasToken, userId, form
    }));
  }

  const frame = frames.find((candidate) => candidate.hasToken);
  if (!frame) throw new Error('No ServiceNow frame with a session token. Reload the signed-in tab and try again.');
  if (message.type === 'guss:get') {
    return sendToFrame(tab.id, origin, frame, { type: 'guss:bridge-get', path: message.path });
  }
  throw new Error('Unsupported panel request.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  const fromManager = sender.url?.split('?')[0] === managerUrl;
  if (message?.type === 'guss:register-frame') {
    registerFrame(sender).then(() => respond({})).catch(() => respond({ error: 'Frame registration failed.' }));
  } else if (sender.url?.split('?')[0] === panelUrl ||
      (fromManager && managerMessages.includes(message?.type))) {
    handlePanel(message, fromManager).then((data) => respond({ data: data ?? null })).catch((error) => {
      respond({ error: error.message, code: error.code ?? null });
    });
  } else {
    return;
  }
  return true;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const stored = await chrome.storage.session.get(null);
  await chrome.storage.session.remove(Object.keys(stored).filter((key) => key.startsWith(framePrefix(tabId))));
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  try {
    const pages = await extensionTabs();
    const managers = pages.filter((tab) => {
      const [page, query] = (tab.documentUrl || '').split('?');
      return page === managerUrl && new URLSearchParams(query).get('ownerWindowId') === String(windowId);
    });
    await Promise.allSettled([...new Set(managers.map((tab) => tab.windowId))]
      .map((id) => chrome.windows.remove(id)));
  } catch (error) {
    console.error('Could not close the GUSS manager window.', error);
  }
});

async function openFileTree({ id, windowId, incognito }, origin) {
  const url = panelUrl + '?' + new URLSearchParams({ windowId });
  const pages = await extensionTabs();
  const existing = pages.find((tab) => tab.documentUrl === url && tab.incognito === Boolean(incognito));
  // Tabs loaded before installation may not have the content script yet.
  const { data } = await chrome.tabs.sendMessage(id, { type: 'guss:screen-bounds', origin },
    { frameId: 0 }).catch(() => ({})) ?? {};
  const position = Number.isInteger(data?.left) && Number.isInteger(data?.top)
    ? { left: data.left, top: data.top } : {};
  if (existing) {
    await chrome.windows.update(existing.windowId, { focused: true, ...position });
    return;
  }
  const height = Math.min(850, data?.height || 850);
  await chrome.windows.create({ url, type: 'popup', width: 350, height, ...position, incognito });
}

chrome.action.onClicked.addListener(async (tab) => {
  const origin = instanceOrigin(tab.pendingUrl || tab.url);
  if (!origin || openingWindows.has(tab.windowId)) return;
  const opening = openFileTree(tab, origin);
  openingWindows.set(tab.windowId, opening);
  try {
    await opening;
  } catch (error) {
    console.error('Could not open the GUSS file tree.', error);
  } finally {
    openingWindows.delete(tab.windowId);
  }
});
