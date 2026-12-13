import assert from 'node:assert/strict';
import test from 'node:test';
import { loadArtifacts, loadCurrentUpdateSetId, loadUpdateSetInfo, loadUpdateSetOverlaps, ROW_FETCH_LIMIT } from '../../src/lib/api.js';

const userId = 'a'.repeat(32);
const setId = 'b'.repeat(32);

test('counts two shared files while excluding deleted and unrelated customer updates', async () => {
  const record = { name: 'sys_script_file', update_set: setId };
  const deleted = { name: 'sys_script_deleted', update_set: setId, action: 'DELETE' };
  const second = { name: 'sys_script_include_file', update_set: setId };
  const otherId = 'c'.repeat(32);
  const scopedId = 'd'.repeat(32);
  const completedId = 'e'.repeat(32);
  const scopedOnly = { name: 'sys_script_scoped_only', update_set: setId };
  const foreign = Array.from({ length: 65 }, (_, index) =>
    ({ name: 'sys_script_foreign_' + index, update_set: otherId }));
  const other = { name: record.name, update_set: otherId };
  const queries = [];
  const overlaps = await loadUpdateSetOverlaps(async (path) => {
    const [table, params] = inspect(path);
    queries.push(params.sysparm_query);
    if (table === '/api/now/table/sys_update_set') {
      return { result: [
        { sys_id: otherId, name: 'Other set', application: 'global', state: 'in progress' },
        { sys_id: scopedId, application: 'x_app', state: 'in progress' },
        { sys_id: completedId, application: 'global', state: 'complete' }
      ] };
    }
    assert.equal(table, '/api/now/table/sys_update_xml');
    if (params.sysparm_query === 'update_set=' + setId + '^action!=DELETE') {
      assert.equal(params.sysparm_fields, 'sys_id,name,target_name,update_set,action');
      return { result: [record, record, scopedOnly, second, deleted, ...foreign] };
    }
    return { result: [
      other, other,
      { name: record.name, update_set: setId },
      { name: deleted.name, update_set: otherId },
      { name: second.name, update_set: otherId },
      { name: scopedOnly.name, update_set: scopedId },
      { name: scopedOnly.name, update_set: completedId },
      ...foreign
    ] };
  }, setId);
  assert.deepEqual(queries, [
    'update_set=' + setId + '^action!=DELETE',
    'application=global^state=in progress^sys_id!=' + setId,
    'nameINsys_script_file,sys_script_scoped_only,sys_script_include_file^update_set!=' + setId +
      '^update_set.state=in progress^update_set.application=global'
  ]);
  assert.deepEqual(overlaps, {
    files: [
      { record, sets: new Map([[otherId, 'Other set']]) },
      { record: second, sets: new Map([[otherId, 'Other set']]) }
    ],
    incomplete: false
  });
});

function inspect(path) {
  const url = new URL(path, 'https://example.service-now.com');
  assert.equal(url.searchParams.get('sysparm_exclude_reference_link'), 'true');
  return [url.pathname, Object.fromEntries(url.searchParams)];
}

test('resolves only the signed-in user preference and requires a sys_id value', async () => {
  assert.equal(await loadCurrentUpdateSetId(async (path) => {
    assert.deepEqual(inspect(path), ['/api/now/table/sys_user_preference', {
      sysparm_display_value: 'false',
      sysparm_exclude_reference_link: 'true',
      sysparm_query: 'name=sys_update_set^user=' + userId + '^ORDERBYDESCsys_updated_on',
      sysparm_fields: 'value',
      sysparm_limit: '1'
    }]);
    return { result: [{ value: ' ' + setId + ' ' }] };
  }, userId), setId);

  await assert.rejects(loadCurrentUpdateSetId(assert.fail, ''), /signed-in/);
  for (const result of [[], [{ value: '' }], [{ value: 'Default' }]]) {
    await assert.rejects(loadCurrentUpdateSetId(async () => ({ result }), userId), /No readable/);
  }
});

test('propagates preference ACL errors for diagnosis', async () => {
  await assert.rejects(loadCurrentUpdateSetId(async () => {
    throw new Error('ServiceNow returned HTTP 403.');
  }, userId), /HTTP 403/);
});

test('reads update set metadata and uses the ID when there is no name', async () => {
  assert.deepEqual(await loadUpdateSetInfo(async (path) => {
    assert.deepEqual(inspect(path), ['/api/now/table/sys_update_set/' + setId, {
      sysparm_display_value: 'false',
      sysparm_exclude_reference_link: 'true',
      sysparm_fields: 'name,state,application'
    }]);
    return { result: { name: 'My update set' } };
  }, setId), { name: 'My update set' });
  assert.deepEqual(await loadUpdateSetInfo(async () => ({}), setId), { name: setId });
  await assert.rejects(loadUpdateSetInfo(assert.fail, 'invalid'), /Invalid update set ID/);
});

test('keeps the source artifact query and flags possible truncation at the cap', async () => {
  assert.equal(ROW_FETCH_LIMIT, 10000);
  const records = Array(ROW_FETCH_LIMIT).fill({ type: 'Business Rule' });
  assert.deepEqual(await loadArtifacts(async (path) => {
    assert.deepEqual(inspect(path), ['/api/now/table/sys_update_xml', {
      sysparm_display_value: 'true',
      sysparm_exclude_reference_link: 'true',
      sysparm_no_count: 'true',
      sysparm_limit: '10000',
      sysparm_query: 'update_set=' + setId + '^action!=DELETE^ORDERBYtype^ORDERBYtarget_name',
      sysparm_fields: 'sys_id,type,target_name,name,action'
    }]);
    return { result: records };
  }, setId), { records, truncated: true });
  assert.deepEqual(await loadArtifacts(async () => ({ result: null }), setId), {
    records: [], truncated: false
  });
  await assert.rejects(loadArtifacts(assert.fail, 'invalid'), /Invalid update set ID/);
});

test('manager includes Global sets of every state and excludes scoped sets', async () => {
  const { loadManagerSets } = await import('../../src/lib/api.js');
  const globalId = 'c'.repeat(32);
  const childId = 'd'.repeat(32);
  const scoped = { sys_id: setId, application: { value: 'x_app' }, state: 'in progress' };
  const listing = await loadManagerSets(async (path) => {
    const [table, params] = inspect(path);
    if (table.endsWith('/sys_update_set')) {
      assert.equal(params.sysparm_query, 'application=global^ORDERBYDESCsys_updated_on^ORDERBYsys_id');
      return { result: [
        { sys_id: globalId, application: { value: 'global' }, state: 'complete' },
        { sys_id: childId, application: 'global', state: 'ignore', parent: { value: globalId, display_value: 'Parent set' } },
        scoped
      ] };
    }
    if (table.endsWith('/sys_user/' + userId)) return { result: { user_name: 'developer' } };
    if (table.endsWith('/sys_user_preference')) return { result: [{ value: setId }] };
    assert.equal(table, '/api/now/table/sys_update_set/' + setId);
    return { result: scoped };
  }, userId);
  assert.equal(listing.currentId, '');
  assert.equal(listing.userName, 'developer');
  assert.deepEqual(listing.updateSets.map(({ sysId, state, parent }) => [sysId, state, parent]), [
    [globalId, 'complete', ''],
    [childId, 'ignore', 'Parent set']
  ]);
});

test('manager counts all customer updates and keeps deleted updates in paginated contents', async () => {
  const { loadManagerContents, loadManagerCounts, MANAGER_PAGE_SIZE } = await import('../../src/lib/api.js');
  const emptySetId = 'd'.repeat(32);
  const counts = await loadManagerCounts(async (path) => {
    const url = new URL(path, 'https://example.service-now.com');
    assert.equal(url.pathname, '/api/now/stats/sys_update_xml');
    assert.equal(url.searchParams.get('sysparm_query'), 'update_setIN' + setId + ',' + emptySetId);
    return { result: [{ stats: { count: '1' }, groupby_fields: [{ field: 'update_set', value: setId }] }] };
  }, [setId, emptySetId]);
  assert.deepEqual(counts, { [setId]: 1, [emptySetId]: 0 });

  const deleted = { action: 'DELETE' };
  const contents = await loadManagerContents(async (path) => {
    const [table, params] = inspect(path);
    assert.equal(table, '/api/now/table/sys_update_xml');
    assert.equal(params.sysparm_offset, String(MANAGER_PAGE_SIZE));
    assert.equal(params.sysparm_query, 'update_set=' + setId + '^ORDERBYtype^ORDERBYtarget_name^ORDERBYsys_id');
    return { result: Array(MANAGER_PAGE_SIZE + 1).fill(deleted) };
  }, setId, MANAGER_PAGE_SIZE);
  assert.equal(contents.more, true);
  assert.deepEqual(contents.records, Array(MANAGER_PAGE_SIZE).fill(deleted));
});

test('manager searches Global update set payloads and filters the selected set contents', async () => {
  const { searchManagerContents, loadManagerContents } = await import('../../src/lib/api.js');
  assert.deepEqual(await searchManagerContents(async (path) => {
    const url = new URL(path, 'https://example.service-now.com');
    assert.equal(url.pathname, '/api/now/stats/sys_update_xml');
    assert.equal(url.searchParams.get('sysparm_group_by'), 'update_set');
    assert.equal(url.searchParams.get('sysparm_query'), 'update_set.application=global^payloadCONTAINShello&world');
    const match = { groupby_fields: [{ field: 'update_set', value: setId }] };
    return { result: [match, match, { groupby_fields: [{ field: 'update_set', value: '' }] }] };
  }, 'hello&world'), [setId]);
  await loadManagerContents(async (path) => {
    const [, params] = inspect(path);
    assert.equal(params.sysparm_query, 'update_set=' + setId +
      '^payloadCONTAINShello&world^ORDERBYtype^ORDERBYtarget_name^ORDERBYsys_id');
    return { result: [] };
  }, setId, 0, 'hello&world');
  await assert.rejects(searchManagerContents(assert.fail, 'abc^ORname=test'), /without carets/);
});

test('content search stays scoped to the current set and limits large result lists', async () => {
  const { searchArtifactContents, FILE_SEARCH_LIMIT } = await import('../../src/lib/api.js');
  const term = 'state = "ready" & enabled';
  const record = { sys_id: setId, payload: term };
  const result = await searchArtifactContents(async (path) => {
    const [table, params] = inspect(path);
    assert.equal(table, '/api/now/table/sys_update_xml');
    assert.equal(params.sysparm_query, 'update_set=' + setId + '^action!=DELETE^payloadCONTAINS' + term +
      '^ORDERBYtype^ORDERBYtarget_name^ORDERBYsys_id');
    assert.equal(params.sysparm_limit, String(FILE_SEARCH_LIMIT + 1));
    return { result: Array(FILE_SEARCH_LIMIT + 1).fill(record) };
  }, setId, term);
  assert.equal(result.records.length, FILE_SEARCH_LIMIT);
  assert.equal(result.truncated, true);

  const unused = () => assert.fail('Invalid terms must never reach ServiceNow');
  await assert.rejects(searchArtifactContents(unused, setId, 'test^ORnameLIKEfoo'), /without carets/);
  await assert.rejects(searchArtifactContents(unused, 'invalid', 'test'), /Invalid update set ID/);
});

test('a table lookup returns its label, or null when the table does not exist', async () => {
  const { loadTableLabel } = await import('../../src/lib/api.js');
  const lookup = (rows) => async (path) => {
    const url = new URL(path, 'https://x');
    assert.equal(url.pathname, '/api/now/table/sys_db_object');
    assert.equal(url.searchParams.get('sysparm_query'), 'name=sp_widget');
    return { result: rows };
  };
  assert.equal(await loadTableLabel(lookup([{ label: 'Widget' }]), 'sp_widget'), 'Widget');
  assert.equal(await loadTableLabel(lookup([{ label: '' }]), 'sp_widget'), 'sp_widget');
  assert.equal(await loadTableLabel(lookup([]), 'sp_widget'), null);
  await assert.rejects(loadTableLabel(lookup([]), 'sp_widget^ORname=x'), /Invalid table name/);
});

test('the current application scope is read from the user preference', async () => {
  const { loadCurrentScope } = await import('../../src/lib/api.js');
  const scopeId = 'c'.repeat(32);
  const reader = (preference, scope) => async (path) => {
    const url = new URL(path, 'https://x');
    if (url.pathname.endsWith('/sys_user_preference')) {
      assert.equal(url.searchParams.get('sysparm_query'),
        'name=apps.current_app^user=' + userId + '^ORDERBYDESCsys_updated_on');
      return { result: preference === undefined ? [] : [{ value: preference }] };
    }
    assert.equal(url.pathname, '/api/now/table/sys_scope/' + scopeId);
    if (!scope) throw new Error('HTTP 403');
    return { result: scope };
  };
  assert.deepEqual(await loadCurrentScope(reader(undefined), userId), { global: true, name: 'Global' });
  assert.deepEqual(await loadCurrentScope(reader('global'), userId), { global: true, name: 'Global' });
  assert.deepEqual(await loadCurrentScope(reader(scopeId, { name: 'UpTime', scope: 'x_up' }), userId),
    { global: false, name: 'UpTime' });
  assert.deepEqual(await loadCurrentScope(reader(scopeId, { name: 'Global', scope: 'global' }), userId),
    { global: true, name: 'Global' });
  assert.deepEqual(await loadCurrentScope(reader(scopeId), userId),
    { global: false, name: 'a scoped application' });
  await assert.rejects(loadCurrentScope(reader('bad value'), userId), /current application/);
  await assert.rejects(loadCurrentScope(reader('global'), 'nope'), /signed-in/);
});
