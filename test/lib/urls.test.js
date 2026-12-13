import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNewRecordUrl, buildRecordUrl, instanceOrigin, isSafeTableName, isSysId, parseTargetFromName, recordFromUrl } from '../../src/lib/urls.js';

const id = 'ABCDEF0123456789abcdef0123456789';
const origin = 'https://example.service-now.com';

test('validates the full table name and sys_id', () => {
  for (const table of ['sys_script_include', 'u_test', 'A' + '0'.repeat(79)]) {
    assert.equal(isSafeTableName(table), true);
  }
  for (const table of ['', '_sys_script', '1table', 'sys/script', 'table.do', 'a'.repeat(81)]) {
    assert.equal(isSafeTableName(table), false);
  }
  assert.equal(isSysId(id), true);
  assert.equal(isSysId(id + 'x'), false);
});

test('parses the last underscore and refuses malformed update XML names', () => {
  assert.deepEqual(parseTargetFromName('  sys_script_include_' + id + '  '), {
    tableName: 'sys_script_include', targetSysId: id
  });
  for (const name of ['', id, 'sys_script_', '_'+id, 'bad/table_' + id, 'sys_script_' + 'z'.repeat(32)]) {
    assert.deepEqual(parseTargetFromName(name), { tableName: '', targetSysId: '' });
  }
});

test('builds record URLs only for valid ServiceNow origins, tables and IDs', () => {
  assert.equal(buildRecordUrl(origin + '/now/nav/ui/home', 'sys_script', id),
    origin + '/sys_script.do?sys_id=' + id + '&sysparm_stack=no');
  assert.equal(buildRecordUrl(origin, 'sys_script', '-1'), '');
  assert.equal(buildRecordUrl(origin, 'sys/script', id), '');
  for (const address of [
    undefined, '/sys_script.do', 'http://example.service-now.com',
    'https://example.service-now.com.evil.test', origin + ':8443',
    'https://name@example.service-now.com'
  ]) {
    assert.equal(instanceOrigin(address), '');
    assert.equal(buildRecordUrl(address, 'sys_script', id), '');
  }
});

test('requests a standalone classic form for the update set', () => {
  assert.equal(buildRecordUrl(origin, 'sys_update_set', id, { standalone: true }),
    origin + '/sys_update_set.do?sys_id=' + id + '&sysparm_stack=no&sysparm_use_polaris=false');
  assert.equal(buildRecordUrl(origin, 'sys_update_set', 'invalid', { standalone: true }), '');
});

test('identifies the same record in classic and wrapped Polaris URLs', () => {
  const target = 'sys_script.do?sys_id=' + id;
  const expected = { origin, tableName: 'sys_script', targetSysId: id.toLowerCase() };
  assert.deepEqual(recordFromUrl(origin + '/' + target + '&sysparm_stack=no'), expected);
  const wrapper = origin + '/now/nav/ui/classic/params/target/';
  assert.deepEqual(recordFromUrl(wrapper + encodeURIComponent(target)), expected);
  assert.equal(recordFromUrl(wrapper + '%GG'), null);
  assert.equal(recordFromUrl(wrapper + encodeURIComponent('/other.service-now.com/' + target)), null);
  assert.equal(recordFromUrl(origin + '/sys_script.do?sys_id=-1'), null);
});

test('builds a blank new-record form URL only for valid origins and tables', () => {
  assert.equal(buildNewRecordUrl(origin + '/now/nav/ui/home', 'sys_script_include'),
    origin + '/sys_script_include.do?sys_id=-1&sysparm_stack=no');
  assert.equal(buildNewRecordUrl('https://example.com', 'sys_script'), '');
  assert.equal(buildNewRecordUrl(origin, 'sys_script.do?x=1'), '');
  assert.equal(buildNewRecordUrl(origin, ''), '');
});
