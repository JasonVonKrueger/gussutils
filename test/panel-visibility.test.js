import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

test('the popup follows ServiceNow tabs in its source window', async () => {
  const element = { querySelector: () => element, addEventListener() {}, replaceChildren() {} };
  const messages = [];
  let setId = 'a'.repeat(32);
  let artifactLoads = 0;
  let tab = { id: 7, windowId: 2, status: 'loading' };
  let onActivated;
  let onRemoved;
  const badges = [];
  const conflicts = [];
  const recordId = 'd'.repeat(32);
  const otherSetId = 'e'.repeat(32);
  let openTabs = [];
  globalThis.document = {
    querySelector: () => element, querySelectorAll: () => [], addEventListener() {},
    documentElement: { classList: { toggle() {} } }
  };
  globalThis.document.createElement = () => ({
    append(child) {
      if (child.className === 'open-tab-badge') badges.push(child);
      if (child.className === 'conflict-badge') conflicts.push(child);
    },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}
  });
  globalThis.location = { search: '?windowId=2' };
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
    runtime: {
      sendMessage: async (request) => {
        messages.push(request);
        if (request.type === 'guss:read-context') {
          return { data: { tabId: request.tabId, userId: 'b'.repeat(32) } };
        }
        const url = new URL(request.path, 'https://dev.service-now.com');
        if (url.pathname.endsWith('/sys_user_preference')) return { data: { result: [{ value: setId }] } };
        if (url.pathname.endsWith('/' + setId)) return { data: { result: { name: 'Current set' } } };
        const query = url.searchParams.get('sysparm_query');
        if (query?.includes('ORDERBYtype')) {
          artifactLoads++;
          return { data: { result: [{ name: 'sys_script_' + recordId, type: 'Business Rule' }] } };
        }
        if (url.pathname.endsWith('/sys_update_set')) {
          return { data: { result: [{ sys_id: otherSetId, name: 'Other set', application: 'global', state: 'in progress' }] } };
        }
        if (query?.startsWith('update_set=')) {
          return { data: { result: [{ name: 'sys_script_' + recordId, update_set: setId }] } };
        }
        if (query?.startsWith('nameIN')) {
          return { data: { result: [{ name: 'sys_script_' + recordId, update_set: otherSetId }] } };
        }
        return { data: { result: [] } };
      }
    },
    tabs: {
      query: async (options) => {
        if (!Object.keys(options).length) return openTabs;
        assert.deepEqual(options, { active: true, windowId: 2 });
        return [tab];
      },
      onActivated: { addListener: (callback) => { onActivated = callback; } },
      onUpdated: { addListener() {} },
      onCreated: { addListener() {} },
      onRemoved: { addListener: (callback) => { onRemoved = callback; } },
      onReplaced: { addListener() {} }
    }
  };

  try {
    await import('../src/sidepanel/panel.js');
    await setImmediate();
    assert.deepEqual(messages, []);

    const serviceNowTab = { id: 8, windowId: 2, url: 'https://dev.service-now.com/sys_script.do' };
    openTabs = [{ id: 10, windowId: 3, url: serviceNowTab.url + '?sys_id=' + recordId }];
    tab = serviceNowTab;
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.equal(artifactLoads, 1);
    assert.equal(badges[0].hidden, false);
    assert.deepEqual(conflicts.map(({ textContent, title }) => [textContent, title]), [
      ['⚠︎', 'Also in Other set'],
      ['⚠︎ 1', '1 file shared with another update set']
    ]);
    openTabs = [];
    onRemoved(10);
    await setImmediate();
    assert.equal(badges[0].hidden, true);
    assert.equal(artifactLoads, 1);

    tab = { ...serviceNowTab, id: 9 };
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.equal(artifactLoads, 1);

    setId = 'c'.repeat(32);
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.equal(artifactLoads, 2);

    tab = { id: 7, windowId: 2, url: 'chrome://newtab/', status: 'complete' };
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.ok(messages.every(({ tabId }) => tabId !== 7));

    tab = serviceNowTab;
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.equal(artifactLoads, 3);
  } finally {
    delete globalThis.chrome;
    delete globalThis.document;
    delete globalThis.location;
  }
});
