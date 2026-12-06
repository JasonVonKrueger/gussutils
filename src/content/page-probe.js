(() => {
  const origin = window.location.origin;

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== origin ||
        data?.tag !== 'guss:probe-request' || typeof data.nonce !== 'string') return;

    const form = typeof g_form === 'undefined' ? null : g_form;
    const user = typeof g_user === 'undefined' ? null : g_user;
    const token = typeof g_ck === 'string' ? g_ck : '';

    window.postMessage({
      tag: 'guss:probe-response',
      nonce: data.nonce,
      token,
      userId: user?.userID || '',
      form: {
        present: Boolean(form),
        modified: form?.modified === true,
        modifiedType: typeof form?.modified,
        tableName: form?.getTableName?.() || '',
        targetSysId: form?.getUniqueValue?.() || ''
      }
    }, origin);
  });
})();
