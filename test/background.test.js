import assert from 'node:assert/strict';
import test from 'node:test';

const origin = 'https://dev.service-now.com';
const panelUrl = 'chrome-extension://guss/src/sidepanel/index.html';

test('a record tab can use another signed-in tab and recover when that tab closes', async () => {
  const tabs = [
    { id: 1, windowId: 1, url: origin + '/sys_script.do' },
    { id: 2, windowId: 1, url: 'https://other.service-now.com/now/nav/ui/home' },
    { id: 3, windowId: 2, url: origin + '/now/nav/ui/home' },
    { id: 4, windowId: 1, url: origin + '/now/nav/ui/home' },
    { id: 5, windowId: 3, incognito: true, url: origin + '/now/nav/ui/home' }
  ];
  const frames = Object.fromEntries(tabs.map(({ id, url }) => [
    'guss:frame:' + id + ':0',
    { origin: new URL(url).origin, frameId: 0, documentId: 'doc-' + id }
  ]));
  const probes = [];
  const userId = 'a'.repeat(32);
  const updateSetId = 'b'.repeat(32);
  const effects = [];
  let recordReady = false;
  let onMessage;
  let onInstalled;
  let onUpdated;
  let onCreated;
  const panelOptions = [];

  globalThis.chrome = {
    runtime: { id: 'guss', getURL: (path) => 'chrome-extension://guss/' + path, onMessage: { addListener: (fn) => { onMessage = fn; } },
      onInstalled: { addListener: (fn) => { onInstalled = fn; } },
      onStartup: { addListener() {} } },
    storage: { session: { get: async () => frames } },
    sidePanel: {
      setPanelBehavior: async (options) => {
        assert.deepEqual(options, { openPanelOnActionClick: true });
      },
      setOptions: async (options) => { panelOptions.push(options); }
    },
    tabs: {
      create: async (options) => {
        effects.push(['create', options]);
        const tab = { id: 6, windowId: options.windowId, pendingUrl: options.url };
        tabs.push(tab);
        return tab;
      },
      get: async (id) => tabs.find((tab) => tab.id === id),
      query: async ({ windowId }) => tabs.filter((tab) => windowId === undefined || tab.windowId === windowId),
      onUpdated: { addListener: (fn) => { onUpdated = fn; } },
      onCreated: { addListener: (fn) => { onCreated = fn; } },
      update: async (id, options) => { effects.push(['activate', id, options]); },
      onRemoved: { addListener() {} },
      reload: async (id) => { effects.push(['reload', id]); },
      sendMessage: async (id, message, { documentId }) => {
        assert.equal(documentId, 'doc-' + id);
        probes.push(id);
        if (message.type === 'guss:bridge-switch') {
          effects.push(['switch', id, message.updateSetId]);
          return { data: { status: 200 } };
        }
        if (message.type === 'guss:bridge-get') return { data: { result: [] } };
        const ready = id !== 1 || recordReady;
        return { data: { hasToken: ready, userId: ready ? userId : '' } };
      }
    }
  };

  try {
    await import('../src/background.js');
    await onInstalled();
    assert.deepEqual(panelOptions.find(({ tabId }) => tabId === 1), {
      tabId: 1, path: 'src/sidepanel/index.html', enabled: true
    });
    await onUpdated(1, { status: 'loading' }, { ...tabs[0], pendingUrl: 'https://service-now.com.example.org/' });
    assert.deepEqual(panelOptions.at(-1), { tabId: 1, enabled: false });
    await onCreated({ id: 7, windowId: 1, url: 'chrome://newtab/' });
    assert.deepEqual(panelOptions.at(-1), { tabId: 7, enabled: false });
    await onCreated({ id: 8, windowId: 1, status: 'loading' });
    assert.deepEqual(panelOptions.at(-1), { tabId: 8, enabled: false });
    await onUpdated(8, { status: 'loading' }, { id: 8, pendingUrl: origin, status: 'loading' });
    assert.deepEqual(panelOptions.at(-1), { tabId: 8, path: 'src/sidepanel/index.html', enabled: true });
    const send = (type, tabId, fields, url = panelUrl) => new Promise((resolve) => {
      assert.equal(onMessage({ type, tabId, origin, ...fields }, { id: 'guss', url }, resolve), true);
    });

    assert.deepEqual(await send('guss:read-context', 1), { data: { tabId: 4, userId } });
    assert.deepEqual(probes.splice(0), [1, 4]);
    assert.deepEqual(await send('guss:get', 4, { path: '/api/now/table/sys_update_set' }), { data: { result: [] } });
    assert.deepEqual(probes.splice(0), [4, 4]);
    assert.match((await send('guss:test-switch', 1, { updateSetId: 'b'.repeat(32) })).error, /session token/);
    assert.deepEqual(probes.splice(0), [1]);

    const pickerUrl = 'chrome-extension://guss/src/sidepanel/update-sets.html?tabId=1';
    assert.deepEqual(await send('guss:change-update-set', 1, { updateSetId }, pickerUrl),
      { data: { status: 200 } });
    assert.deepEqual(effects, [['switch', 4, updateSetId], ['reload', 1]]);
    probes.length = 0;

    tabs.splice(tabs.findIndex((tab) => tab.id === 4), 1);
    assert.deepEqual(await send('guss:read-context', 1), { data: { tabId: 3, userId } });
    assert.deepEqual(probes.splice(0), [1, 3]);

    tabs.splice(tabs.findIndex((tab) => tab.id === 3), 1);
    assert.equal((await send('guss:read-context', 1)).code, 'NO_SESSION_FRAME');
    assert.deepEqual(probes.splice(0), [1]);

    recordReady = true;
    assert.deepEqual(await send('guss:read-context', 1), { data: { tabId: 1, userId } });
    assert.deepEqual(probes, [1]);

    const updateSetUrl = origin + '/sys_update_set.do?sys_id=' + updateSetId +
      '&sysparm_stack=no&sysparm_use_polaris=false';
    const openSet = (url) => send('guss:open-update-set', 1, { targetSysId: updateSetId }, url);
    effects.length = 0;
    assert.deepEqual(await openSet(), { data: { tabId: 6, windowId: 1 } });
    assert.deepEqual(await openSet(), { data: { tabId: 6, windowId: 1 } });
    assert.deepEqual(effects, [['create', { windowId: 1, url: updateSetUrl, active: false }]]);
    assert.deepEqual(panelOptions.at(-1), { tabId: 6, path: 'src/sidepanel/index.html', enabled: true });

    const managerUrl = 'chrome-extension://guss/src/sidepanel/update-set-manager.html?tabId=1';
    assert.deepEqual(await openSet(managerUrl), { data: null });
    assert.deepEqual(effects.at(-1), ['activate', 6, { active: true }]);
    effects.length = 0;
    assert.deepEqual(await send('guss:create-update-set', 1), { data: null });
    assert.deepEqual(await send('guss:create-update-set', 1, {}, managerUrl), { data: null });
    assert.match((await send('guss:create-update-set', 2)).error, /Open a ServiceNow tab/);
    assert.deepEqual(effects, Array(2).fill([
      'create', { windowId: 1, url: origin + '/sys_update_set.do?sys_id=-1&sysparm_stack=no' }
    ]));
  } finally {
    delete globalThis.chrome;
  }
});
