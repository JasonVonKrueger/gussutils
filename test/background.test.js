import assert from 'node:assert/strict';
import test from 'node:test';

const origin = 'https://dev.service-now.com';
const panelUrl = 'chrome-extension://guss/src/ui/index.html?windowId=1';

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
  let onClick;
  let onWindowRemoved;
  const popups = [];

  globalThis.chrome = {
    runtime: {
      getContexts: async () => popups.map(({ windowId, url, incognito }) =>
        ({ contextType: 'TAB', windowId, documentUrl: url, incognito: Boolean(incognito) })),
      id: 'guss', getURL: (path) => 'chrome-extension://guss/' + path, onMessage: { addListener: (fn) => { onMessage = fn; } }
    },
    action: { onClicked: { addListener: (fn) => { onClick = fn; } } },
    storage: { session: { get: async () => frames } },
    windows: {
      create: async (options) => {
        effects.push(['create-window', options]);
        popups.push({ windowId: 9, url: options.url, incognito: options.incognito });
      },
      update: async (id, options) => { effects.push(['focus-window', id, options]); },
      remove: async (id) => { effects.push(['close-window', id]); },
      onRemoved: { addListener: (fn) => { onWindowRemoved = fn; } }
    },
    tabs: {
      create: async (options) => {
        effects.push(['create', options]);
        const tab = { id: 6, windowId: options.windowId, pendingUrl: options.url };
        tabs.push(tab);
        return tab;
      },
      get: async (id) => tabs.find((tab) => tab.id === id),
      query: async () => tabs,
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
        if (message.type === 'guss:bridge-get') {
          const result = message.path.startsWith('/api/now/table/sys_user_preference?')
            ? [{ value: updateSetId }] : [];
          return { data: { result } };
        }
        const ready = id !== 1 || recordReady;
        return { data: { hasToken: ready, userId: ready ? userId : '' } };
      }
    }
  };

  try {
    await import('../src/background.js');
    await onClick({ windowId: 1, url: 'https://example.com' });
    await Promise.all([onClick(tabs[0]), onClick(tabs[0])]);
    await onClick(tabs[0]);
    assert.deepEqual(effects.splice(0), [
      ['create-window', { url: panelUrl, type: 'popup', width: 350, height: 720, incognito: undefined }],
      ['focus-window', 9, { focused: true }]
    ]);
    const send = (type, tabId, fields, url = panelUrl) => new Promise((resolve) => {
      assert.equal(onMessage({ type, tabId, origin, ...fields }, { id: 'guss', url }, resolve), true);
    });

    assert.deepEqual(await send('guss:read-context', 1), { data: { tabId: 4, userId } });
    assert.deepEqual(probes.splice(0), [1, 4]);
    assert.deepEqual(await send('guss:get', 4, { path: '/api/now/table/sys_update_set' }), { data: { result: [] } });
    assert.deepEqual(probes.splice(0), [4, 4]);
    const managerUrl = 'chrome-extension://guss/src/ui/update-set-manager.html?tabId=1';
    assert.deepEqual(await send('guss:manager-switch', 1, { updateSetId }, managerUrl),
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
    assert.deepEqual(await openSet(), { data: null });
    assert.deepEqual(await openSet(), { data: null });
    assert.deepEqual(effects, [
      ['create', { windowId: 1, url: updateSetUrl, active: false }],
      ['activate', 6, { active: true }],
      ['activate', 6, { active: true }]
    ]);

    assert.deepEqual(await openSet(managerUrl), { data: null });
    assert.deepEqual(effects.at(-1), ['activate', 6, { active: true }]);
    effects.length = 0;
    assert.match((await send('guss:create-update-set', 1)).error, /Unsupported panel request/);
    assert.deepEqual(await send('guss:create-update-set', 1, {}, managerUrl), { data: null });
    assert.match((await send('guss:create-update-set', 2, {}, managerUrl)).error, /Open a ServiceNow tab/);
    const newSetUrl = origin + '/sys_update_set.do?sys_id=-1&sysparm_stack=no';
    assert.deepEqual(await send('guss:new-record', 1, { tableName: 'sys_script_include' }), { data: null });
    assert.match((await send('guss:new-record', 1, { tableName: '../x' })).error, /Invalid table name/);
    // The manager window cannot create records; the request is ignored.
    assert.equal(onMessage({ type: 'guss:new-record', tabId: 1, origin, tableName: 'sys_script' },
      { id: 'guss', url: managerUrl }, () => assert.fail('unexpected response')), undefined);
    assert.deepEqual(effects, [
      ['create', { windowId: 1, url: newSetUrl + '&sysparm_query=application%3Dglobal' }],
      ['create', { windowId: 1, url: origin + '/sys_script_include.do?sys_id=-1&sysparm_stack=no' }]
    ]);
    popups.push(
      { windowId: 10, url: managerUrl + '&ownerWindowId=9' },
      { windowId: 11, url: managerUrl + '&ownerWindowId=8' },
      { windowId: 12, url: 'https://example.com/?ownerWindowId=9' }
    );
    effects.length = 0;
    await onWindowRemoved(9);
    assert.deepEqual(effects, [['close-window', 10]]);
  } finally {
    delete globalThis.chrome;
  }
});
