import { loadCurrentUpdateSetId, loadManagerContents, loadManagerCounts, loadManagerSets, loadUpdateSets } from './lib/api.js';
import { buildRecordUrl, instanceOrigin, isSysId, recordFromUrl } from './lib/urls.js';

const updateSetsUrl = chrome.runtime.getURL('src/sidepanel/update-sets.html');
const managerUrl = chrome.runtime.getURL('src/sidepanel/update-set-manager.html');
const managerReads = ['guss:manager-list', 'guss:manager-counts', 'guss:manager-contents'];
const managerMessages = [...managerReads, 'guss:create-update-set', 'guss:manager-switch',
  'guss:open-update-set', 'guss:open-record'];
const panelUrl = chrome.runtime.getURL('src/sidepanel/index.html');
const framePrefix = (tabId) => 'guss:frame:' + tabId + ':';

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

async function openRecord(tab, origin, tableName, targetSysId, { standalone = false } = {}) {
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
        return frames.some(({ form }) => form.tableName === tableName &&
          form.targetSysId.toLowerCase() === targetSysId.toLowerCase()) ? candidate : null;
      }));
      existing = matchingShells.find(Boolean);
    }
    if (existing) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId !== tab.windowId) await chrome.windows.update(existing.windowId, { focused: true });
    } else {
      const target = await chrome.tabs.create({ windowId: tab.windowId, url, active: false });
      await chrome.sidePanel.setOptions({ tabId: target.id, enabled: true });
      await chrome.tabs.update(target.id, { active: true });
    }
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
  if (confirm) await confirm();
  const currentTab = await chrome.tabs.get(tab.id).catch(() => null);
  if (instanceOrigin(currentTab?.pendingUrl || currentTab?.url) === origin) {
    await chrome.tabs.reload(tab.id);
  }
  return result;
}

async function handlePanel(message) {
  if (!Number.isInteger(message.tabId)) throw new Error('No active ServiceNow tab.');
  const tab = await chrome.tabs.get(message.tabId);
  const origin = instanceOrigin(tab.pendingUrl || tab.url);
  if (!origin || origin !== message.origin) throw new Error('Open a ServiceNow tab to use GUSS.');

  if (message.type === 'guss:open-update-set') {
    return openRecord(tab, origin, 'sys_update_set', message.targetSysId, { standalone: true });
  }
  if (message.type === 'guss:open-record') {
    return openRecord(tab, origin, message.tableName, message.targetSysId);
  }

  if (message.type === 'guss:create-update-set') {
    const query = new URLSearchParams({ sys_id: '-1', sysparm_stack: 'no' });
    await chrome.tabs.create({ windowId: tab.windowId, url: origin + '/sys_update_set.do?' + query });
    return;
  }

  const frames = await inspectFrames(tab.id, origin);
  const switching = ['guss:change-update-set', 'guss:manager-switch'].includes(message.type);
  if (managerReads.includes(message.type) || message.type === 'guss:list-update-sets' || switching) {
    if (switching && !isSysId(message.updateSetId)) {
      throw new Error('Invalid update set ID.');
    }
    const context = await findReadContext(tab, origin, frames);
    const readFrames = context.tabId === tab.id ? frames : await inspectFrames(context.tabId, origin);
    const frame = readFrames.find((candidate) => candidate.hasToken);
    if (!frame) throw new Error('The ServiceNow session frame is unavailable. Reopen the picker.');
    const request = (path) => sendToFrame(context.tabId, origin, frame, {
      type: 'guss:bridge-get', path
    });
    if (switching) {
      const confirm = message.type === 'guss:manager-switch' ? async () => {
        if (await loadCurrentUpdateSetId(request, context.userId) !== message.updateSetId) {
          throw new Error('ServiceNow did not confirm the new current update set. Refresh and try again.');
        }
      } : undefined;
      return changeUpdateSet(tab, origin, context.tabId, frame, message.updateSetId, confirm);
    }
    switch (message.type) {
      case 'guss:manager-list':
        return loadManagerSets(request, context.userId);
      case 'guss:manager-counts':
        return loadManagerCounts(request, message.ids);
      case 'guss:manager-contents':
        return loadManagerContents(request, message.updateSetId, message.offset);
      default:
        return loadUpdateSets(request);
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
  if (message.type === 'guss:test-switch' && isSysId(message.updateSetId)) {
    return changeUpdateSet(tab, origin, tab.id, frame, message.updateSetId);
  }
  throw new Error('Unsupported panel request.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === 'guss:register-frame') {
    registerFrame(sender).then(() => respond({})).catch(() => respond({ error: 'Frame registration failed.' }));
  } else if (sender.url === panelUrl ||
      (sender.url?.split('?')[0] === managerUrl && managerMessages.includes(message?.type)) ||
      (sender.url?.split('?')[0] === updateSetsUrl &&
        ['guss:list-update-sets', 'guss:change-update-set'].includes(message?.type))) {
    handlePanel(message).then((data) => respond({ data: data ?? null })).catch((error) => {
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

function updatePanelAvailability(tab) {
  if (!Number.isInteger(tab.id)) return;
  // A tab-specific path would create a second panel instance.
  const address = tab.pendingUrl || tab.url;
  const enabled = Boolean(instanceOrigin(address));
  if (!enabled && (!address || tab.status === 'loading')) return;
  return chrome.sidePanel.setOptions({ tabId: tab.id, enabled });
}

async function initializeSidePanel() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.map(updatePanelAvailability));
}

chrome.runtime.onInstalled.addListener(() => initializeSidePanel().catch(console.error));
chrome.runtime.onStartup.addListener(() => initializeSidePanel().catch(console.error));
chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  if (changes.url || changes.status) {
    return updatePanelAvailability(tab)?.catch(console.error);
  }
});

chrome.tabs.onCreated.addListener((tab) => updatePanelAvailability(tab)?.catch(console.error));
chrome.action.onClicked.addListener((tab) => {
  if (instanceOrigin(tab.pendingUrl || tab.url)) {
    return chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
  }
});
