const SAFE_TABLE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/;
const SYS_ID_PATTERN = /^[0-9a-fA-F]{32}$/;

export function isSafeTableName(tableName) {
  return SAFE_TABLE_NAME_PATTERN.test(String(tableName || ''));
}

export function isSysId(value) {
  return typeof value === 'string' && SYS_ID_PATTERN.test(value);
}

export function parseTargetFromName(nameValue) {
  const raw = String(nameValue || '').trim();
  const idx = raw.lastIndexOf('_');
  if (idx <= 0 || idx >= raw.length - 1) return { tableName: '', targetSysId: '' };
  const suffix = raw.substring(idx + 1);
  if (!isSysId(suffix)) return { tableName: '', targetSysId: '' };
  const tableName = raw.substring(0, idx);
  if (!isSafeTableName(tableName)) return { tableName: '', targetSysId: '' };
  return { tableName, targetSysId: suffix };
}

export function instanceOrigin(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return '';
  return url.hostname.endsWith('.service-now.com') || url.hostname === 'service-now.com' ? url.origin : '';
}

export function buildRecordUrl(instance, tableName, targetSysId, { standalone = false } = {}) {
  const origin = instanceOrigin(instance);
  if (!origin || !isSafeTableName(tableName) || !isSysId(targetSysId)) return '';
  return origin + '/' + tableName + '.do?sys_id=' + encodeURIComponent(targetSysId) + '&sysparm_stack=no' +
    (standalone ? '&sysparm_use_polaris=false' : '');
}

// A blank form for a new record. ServiceNow saves it to the user's current update set.
export function buildNewRecordUrl(instance, tableName) {
  const origin = instanceOrigin(instance);
  if (!origin || !isSafeTableName(tableName)) return '';
  return origin + '/' + tableName + '.do?sys_id=-1&sysparm_stack=no';
}

export function recordFromUrl(address) {
  const origin = instanceOrigin(address);
  if (!origin) return null;

  let url = new URL(address);
  const wrapped = /^\/now\/nav\/ui\/classic\/params\/target\/([^/]+)$/.exec(url.pathname);
  if (wrapped) {
    try {
      url = new URL('/' + decodeURIComponent(wrapped[1]), origin);
    } catch {
      return null;
    }
  }

  const tableName = /^\/([^/]+)\.do$/.exec(url.pathname)?.[1];
  const targetSysId = url.searchParams.get('sys_id');
  if (url.origin !== origin || !isSafeTableName(tableName) || !isSysId(targetSysId)) return null;
  return { origin, tableName, targetSysId: targetSysId.toLowerCase() };
}
