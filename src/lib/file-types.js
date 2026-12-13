import { isSafeTableName } from './urls.js';

// The types offered by "New file". The user edits the list in the dialog and it
// is kept in chrome.storage.sync, so it follows the Chrome profile.
export const FILE_TYPES_KEY = 'newFileTypes';
export const MAX_FILE_TYPES = 50;
const MAX_LABEL_LENGTH = 80;

export const DEFAULT_FILE_TYPES = Object.freeze([
  { label: 'Business Rule', tableName: 'sys_script' },
  { label: 'Script Include', tableName: 'sys_script_include' },
  { label: 'Client Script', tableName: 'sys_script_client' },
  { label: 'UI Policy', tableName: 'sys_ui_policy' },
  { label: 'UI Action', tableName: 'sys_ui_action' },
  { label: 'Scheduled Job', tableName: 'sysauto_script' },
  { label: 'Fix Script', tableName: 'sys_script_fix' },
  { label: 'UI Page', tableName: 'sys_ui_page' },
  { label: 'REST Message', tableName: 'sys_rest_message' },
  { label: 'Table', tableName: 'sys_db_object' }
].map(Object.freeze));

const defaults = () => DEFAULT_FILE_TYPES.map((type) => ({ ...type }));

// Keeps valid entries only: a safe table name, listed once, with a label.
export function normalizeFileTypes(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const types = [];
  for (const item of items) {
    const tableName = String(item?.tableName ?? '').trim();
    if (!isSafeTableName(tableName) || seen.has(tableName)) continue;
    const label = String(item?.label ?? '').trim().slice(0, MAX_LABEL_LENGTH) || tableName;
    seen.add(tableName);
    types.push({ label, tableName });
    if (types.length === MAX_FILE_TYPES) break;
  }
  return types;
}

// The saved list, which may be empty, or the built-in list if nothing is saved.
export async function readFileTypes(storage) {
  const { [FILE_TYPES_KEY]: saved } = await storage.get(FILE_TYPES_KEY);
  return Array.isArray(saved) ? normalizeFileTypes(saved) : defaults();
}

export async function saveFileTypes(storage, types) {
  await storage.set({ [FILE_TYPES_KEY]: normalizeFileTypes(types) });
}

export async function resetFileTypes(storage) {
  await storage.remove(FILE_TYPES_KEY);
  return defaults();
}
