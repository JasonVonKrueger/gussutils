import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

test('the panel leaves visibility to Chrome and only loads data on ServiceNow tabs', async () => {
  const element = { querySelector: () => element, addEventListener() {}, replaceChildren() {} };
  const closed = [];
  const messages = [];
  let tab = { id: 7, windowId: 2, status: 'loading' };
  let onActivated;
  globalThis.document = { querySelector: () => element, addEventListener() {} };
  globalThis.window = { close: () => closed.push('fallback') };
  globalThis.chrome = {
    windows: { getCurrent: async () => ({ id: 2 }) },
    sidePanel: { close: async (options) => { closed.push(options); } },
    runtime: {
      sendMessage: async (request) => {
        messages.push(request);
        return { error: 'No mock ServiceNow session.' };
      }
    },
    tabs: {
      query: async () => [tab],
      onActivated: { addListener: (callback) => { onActivated = callback; } },
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} }
    }
  };

  try {
    await import('../src/sidepanel/panel.js');
    await setImmediate();
    assert.deepEqual(messages, []);

    const serviceNowTab = { id: 8, windowId: 2, url: 'https://dev.service-now.com/sys_script.do' };
    tab = serviceNowTab;
    onActivated({ windowId: 2 });
    await setImmediate();

    tab = { id: 7, windowId: 2, url: 'chrome://newtab/', status: 'complete' };
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.deepEqual(messages.map(({ tabId }) => tabId), [8]);
    assert.deepEqual(closed, []);

    tab = serviceNowTab;
    onActivated({ windowId: 2 });
    await setImmediate();
    assert.deepEqual(messages.map(({ tabId, type }) => [tabId, type]), [
      [8, 'guss:read-context'],
      [8, 'guss:read-context']
    ]);
  } finally {
    delete globalThis.chrome;
    delete globalThis.document;
    delete globalThis.window;
  }
});
