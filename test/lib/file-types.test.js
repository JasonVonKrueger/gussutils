import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_FILE_TYPES, FILE_TYPES_KEY, MAX_FILE_TYPES, normalizeFileTypes, readFileTypes, resetFileTypes,
  saveFileTypes } from '../../src/lib/file-types.js';

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: async (key) => (key in data ? { [key]: data[key] } : {}),
    set: async (values) => { Object.assign(data, values); },
    remove: async (key) => { delete data[key]; }
  };
}

test('normalizing keeps valid, unique types and fills a missing label', () => {
  assert.deepEqual(normalizeFileTypes([
    { label: ' Widget ', tableName: 'sp_widget' },
    { label: 'Again', tableName: 'sp_widget' },
    { label: 'Bad', tableName: 'sp_widget.do' },
    { label: '', tableName: 'sys_ui_page' },
    null
  ]), [
    { label: 'Widget', tableName: 'sp_widget' },
    { label: 'sys_ui_page', tableName: 'sys_ui_page' }
  ]);
  assert.deepEqual(normalizeFileTypes('nope'), []);
  const many = Array.from({ length: MAX_FILE_TYPES + 5 }, (_, index) => ({ label: 'T', tableName: 'u_t' + index }));
  assert.equal(normalizeFileTypes(many).length, MAX_FILE_TYPES);
});

test('the built-in list is used until the user saves one, even an empty one', async () => {
  const storage = memoryStorage();
  assert.deepEqual(await readFileTypes(storage), DEFAULT_FILE_TYPES);

  await saveFileTypes(storage, [{ label: 'Widget', tableName: 'sp_widget' }, { tableName: 'bad table' }]);
  assert.deepEqual(storage.data[FILE_TYPES_KEY], [{ label: 'Widget', tableName: 'sp_widget' }]);
  assert.deepEqual(await readFileTypes(storage), [{ label: 'Widget', tableName: 'sp_widget' }]);

  await saveFileTypes(storage, []);
  assert.deepEqual(await readFileTypes(storage), []);

  assert.deepEqual(await resetFileTypes(storage), DEFAULT_FILE_TYPES);
  assert.equal(FILE_TYPES_KEY in storage.data, false);
  assert.deepEqual(await readFileTypes(storage), DEFAULT_FILE_TYPES);
});
