import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTree, findTreeFile, normalizeLabel } from '../../src/lib/tree.js';

const id = '0123456789abcdef0123456789abcdef';

test('uses the source label fallback order', () => {
  assert.equal(normalizeLabel({ target_name: ' A name ', name: 'sys_rule' }), 'A name');
  assert.equal(normalizeLabel({ target_name: ' ', name: ' sys_script_rule ' }), 'script_rule');
  assert.equal(normalizeLabel({ name: 'single' }), 'single');
  assert.equal(normalizeLabel({ name: ' ', sys_id: id }), id);
  assert.equal(normalizeLabel({}), 'Unnamed Artifact');
});

test('groups and sorts artifacts and preserves rows without a resolvable target', () => {
  const nodes = buildTree([
    { type: ' ', target_name: 'Other', name: 'special', sys_id: 'xml-3' },
    { type: 'Business Rule ', target_name: 'Zulu', name: 'sys_script_' + id, sys_id: 'xml-2', action: 'INSERT_OR_UPDATE' },
    { type: 'Business Rule', target_name: 'Alpha', name: 'invalid' }
  ]);
  assert.deepEqual(nodes.map(({ name, open }) => [name, open]), [
    ['Business Rule (2)', false], ['Unknown Type (1)', false]
  ]);
  assert.deepEqual(nodes[0].children.map(({ name }) => name), ['Alpha', 'Zulu']);
  assert.deepEqual(nodes[0].children[1], {
    kind: 'file', name: 'Zulu', tableName: 'sys_script', targetSysId: id,
    updateXmlSysId: 'xml-2', xmlName: 'sys_script_' + id, action: 'INSERT_OR_UPDATE'
  });
  assert.equal(nodes[0].children[0].targetSysId, '');
  assert.deepEqual(buildTree([]), []);
});

test('finds the selected file and its folder from classic and Polaris tab URLs', () => {
  const origin = 'https://dev.service-now.com';
  const nodes = buildTree([
    { type: 'Business Rule', name: 'sys_script_' + id },
    { type: 'Script Include', name: 'sys_script_include_' + id.toUpperCase() }
  ]);
  const record = 'sys_script_include.do?sys_id=' + id;
  const expected = { folder: nodes[1], file: nodes[1].children[0] };
  assert.deepEqual(findTreeFile(nodes, origin + '/' + record), expected);
  assert.deepEqual(findTreeFile(nodes,
    origin + '/now/nav/ui/classic/params/target/' + encodeURIComponent(record)), expected);
  assert.equal(findTreeFile(nodes, origin + '/sys_ui_action.do?sys_id=' + id), null);
  assert.equal(findTreeFile(nodes, origin + '/now/nav/ui/home'), null);
});

test('file search matches names, types, and technical names without changing the tree', async () => {
  const { searchTreeFiles } = await import('../../src/lib/tree.js');
  const nodes = buildTree([
    { type: 'Business Rule', target_name: 'Validate change', name: 'sys_script_' + 'a'.repeat(32) },
    { type: 'Client Script', target_name: 'Validate choice', name: 'sys_script_client_' + 'b'.repeat(32) }
  ]);
  assert.deepEqual(searchTreeFiles(nodes, '  VALIDATE Business ').map((file) => file.name), ['Validate change']);
  assert.deepEqual(searchTreeFiles(nodes, 'sys_script_client').map((file) => file.name), ['Validate choice']);
  assert.deepEqual(searchTreeFiles(nodes, 'unknown'), []);
  assert.equal(nodes[0].children[0].typeName, undefined);
});
