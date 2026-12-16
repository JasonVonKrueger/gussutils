(() => {
  const origin = window.location.origin;
  const idPattern = /^[0-9a-fA-F]{32}$/;
  const tablePathPattern = /^\/api\/now\/table\/[a-zA-Z][a-zA-Z0-9_]{0,79}(?:\/[0-9a-fA-F]{32})?(?:\?[^#]*)?$/;
  const updateCountsPath = /^\/api\/now\/stats\/sys_update_xml\?[^#]+$/;
  const pendingProbes = new Map();

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== origin || data?.tag !== 'guss:probe-response') return;
    pendingProbes.get(data.nonce)?.(data);
  });

  function probe() {
    return new Promise((resolve, reject) => {
      const nonce = crypto.randomUUID();
      const timeout = setTimeout(() => {
        pendingProbes.delete(nonce);
        reject(new Error('The page probe did not respond.'));
      }, 1500);
      pendingProbes.set(nonce, (data) => {
        clearTimeout(timeout);
        pendingProbes.delete(nonce);
        resolve(data);
      });
      window.postMessage({ tag: 'guss:probe-request', nonce }, origin);
    });
  }

  async function handle(message) {
    if (message.type === 'guss:screen-bounds') {
      return { left: screen.availLeft, top: screen.availTop, height: screen.availHeight };
    }
    const reading = message.type === 'guss:bridge-get' &&
      typeof message.path === 'string' && (tablePathPattern.test(message.path) || updateCountsPath.test(message.path));
    const switching = message.type === 'guss:bridge-switch' &&
      typeof message.updateSetId === 'string' && idPattern.test(message.updateSetId);
    if (!reading && !switching && message.type !== 'guss:bridge-inspect') {
      throw new Error('Unsupported bridge request.');
    }

    const { token, userId, form } = await probe();
    if (message.type === 'guss:bridge-inspect') {
      return {
        pathname: location.pathname,
        hasToken: typeof token === 'string' && Boolean(token),
        userId: typeof userId === 'string' && idPattern.test(userId) ? userId : '',
        form: {
          present: form?.present === true,
          modified: form?.modified === true,
          modifiedType: form?.modifiedType === 'boolean' ? 'boolean' : 'other',
          tableName: /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(form?.tableName) ? form.tableName : '',
          targetSysId: typeof form?.targetSysId === 'string' && idPattern.test(form.targetSysId)
            ? form.targetSysId : ''
        }
      };
    }

    if (typeof token !== 'string' || !token) throw new Error('The ServiceNow session token is unavailable.');

    const headers = { Accept: 'application/json', 'X-UserToken': token };
    const options = { method: 'GET', credentials: 'same-origin', redirect: 'error', headers };
    if (switching) {
      options.method = 'POST';
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      options.body = new URLSearchParams({
        sysparm_processor: 'UpdateSetAjax',
        sysparm_type: 'changeUpdateSet',
        sysparm_value: message.updateSetId,
        sysparm_ck: token
      });
    }

    const response = await fetch(origin + (switching ? '/xmlhttp.do' : message.path), options);
    if (!response.ok) throw new Error('ServiceNow returned HTTP ' + response.status + '.');
    if (switching) return { status: response.status };
    return response.json();
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.origin !== origin) return;
    handle(message).then((data) => respond({ data })).catch((error) => {
      // Use fixed errors for browser exceptions, which can include request details.
      const message = /^ServiceNow returned HTTP \d{3}\.$/.test(error.message) ||
        ['Unsupported bridge request.', 'The page probe did not respond.',
          'The ServiceNow session token is unavailable.'].includes(error.message)
        ? error.message : 'The ServiceNow request failed.';
      respond({ error: message });
    });
    return true;
  });

  function registerFrame() {
    chrome.runtime.sendMessage({ type: 'guss:register-frame' }).catch(() => {});
  }

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) registerFrame();
  });
  registerFrame();
})();
