import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';

test('the shared panel explicitly closes on Chrome New Tab and waits for unknown URLs', async () => {
  const element = { querySelector: () => element, addEventListener() {}, replaceChildren() {} };
  const closed = [];
  const messages = [];
  let tab = { id: 7, windowId: 2, status: 'loading' };
  let onUpdated;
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
      onActivated: { addListener() {} },
      onUpdated: { addListener: (callback) => { onUpdated = callback; } },
      onRemoved: { addListener() {} }
    }
  };

  try {
    await import('../src/sidepanel/panel.js');
    await setImmediate();
    assert.deepEqual(closed, []);

    tab = { ...tab, status: 'complete', url: 'chrome://newtab/' };
    onUpdated(tab.id, { url: tab.url }, tab);
    await setImmediate();
    assert.deepEqual(closed, []);

    tab = { ...tab, pendingUrl: 'https://dev.service-now.com/sys_script.do', status: 'loading' };
    // The confirmation must also catch the real destination before an update event arrives.
    await delay(330);
    assert.deepEqual(closed, []);
    assert.equal(messages[0].type, 'guss:read-context');

    tab = { id: tab.id, windowId: tab.windowId, url: 'chrome://newtab/', status: 'complete' };
    onUpdated(tab.id, { url: tab.url }, tab);
    await delay(330);
    assert.deepEqual(closed, [{ windowId: 2 }]);

    delete chrome.sidePanel.close;
    onUpdated(tab.id, { status: 'complete' }, tab);
    await delay(330);
    assert.deepEqual(closed, [{ windowId: 2 }, 'fallback']);
  } finally {
    delete globalThis.chrome;
    delete globalThis.document;
    delete globalThis.window;
  }
});
