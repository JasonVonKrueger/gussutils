import { isSafeTableName, isSysId } from './urls.js';

export const ROW_FETCH_LIMIT = 10000;

function tablePath(table, params) {
  return '/api/now/table/' + table + '?' + new URLSearchParams({
    sysparm_display_value: 'false',
    sysparm_exclude_reference_link: 'true',
    ...params
  });
}

export async function loadCurrentUpdateSetId(request, userId) {
  if (!isSysId(userId)) throw new Error('Unable to identify the signed-in ServiceNow user.');

  const data = await request(tablePath('sys_user_preference', {
    sysparm_query: 'name=sys_update_set^user=' + userId + '^ORDERBYDESCsys_updated_on',
    sysparm_fields: 'value',
    sysparm_limit: '1'
  }));
  const value = String(data.result?.[0]?.value || '').trim();
  if (!isSysId(value)) throw new Error('No readable current update set preference for this user.');
  return value;
}

export async function loadUpdateSetInfo(request, updateSetId) {
  if (!isSysId(updateSetId)) throw new Error('Invalid update set ID.');
  const data = await request(tablePath('sys_update_set/' + updateSetId, {
    sysparm_fields: 'name,state,application'
  }));
  return { name: data.result?.name || updateSetId };
}

export async function loadArtifacts(request, updateSetId) {
  if (!isSysId(updateSetId)) throw new Error('Invalid update set ID.');
  const data = await request(tablePath('sys_update_xml', {
    sysparm_display_value: 'true',
    sysparm_no_count: 'true',
    sysparm_limit: ROW_FETCH_LIMIT,
    sysparm_query: 'update_set=' + updateSetId + '^action!=DELETE^ORDERBYtype^ORDERBYtarget_name',
    sysparm_fields: 'sys_id,type,target_name,name,action'
  }));
  const records = Array.isArray(data.result) ? data.result : [];
  return { records, truncated: records.length >= ROW_FETCH_LIMIT };
}

const OVERLAP_BATCH_SIZE = 40;
const OVERLAP_PARALLEL_REQUESTS = 4;

export async function loadUpdateSetOverlaps(request, updateSetId) {
  if (!isSysId(updateSetId)) throw new Error('Invalid update set ID.');
  const sourceId = updateSetId.toLowerCase();
  // Check the same customer update files shown in the file tree.
  const [{ result: sourceRows = [] }, { result: globalSets = [] }] = await Promise.all([
    request(tablePath('sys_update_xml', {
      sysparm_no_count: 'true',
      sysparm_limit: ROW_FETCH_LIMIT,
      sysparm_query: 'update_set=' + sourceId + '^action!=DELETE',
      sysparm_fields: 'sys_id,name,target_name,update_set,action'
    })),
    request(tablePath('sys_update_set', {
      sysparm_no_count: 'true',
      sysparm_limit: ROW_FETCH_LIMIT,
      sysparm_query: 'application=global^state=in progress^sys_id!=' + sourceId,
      sysparm_fields: 'sys_id,name,application,state'
    }))
  ]);
  const eligibleSets = new Map(globalSets
    .filter(({ sys_id, application, state }) => isSysId(sys_id) &&
      sys_id.toLowerCase() !== sourceId && application === 'global' && state === 'in progress')
    .map(({ sys_id, name }) => [sys_id.toLowerCase(), name || sys_id]));
  let incomplete = sourceRows.length >= ROW_FETCH_LIMIT ||
    globalSets.length >= ROW_FETCH_LIMIT;
  if (!eligibleSets.size) return { files: [], incomplete };
  const files = new Map();
  for (const record of sourceRows) {
    const owner = field(record.update_set);
    if (!isSysId(owner)) {
      incomplete = true;
      continue;
    }
    if (owner.toLowerCase() !== sourceId || record.action === 'DELETE') continue;
    const name = String(record.name || '').trim();
    if (!name || /[,^\r\n]/.test(name)) {
      incomplete = true;
      continue;
    }
    if (!files.has(name)) files.set(name, { record, sets: new Map() });
  }

  const names = [...files.keys()];
  const batches = [];
  for (let index = 0; index < names.length; index += OVERLAP_BATCH_SIZE) {
    batches.push(names.slice(index, index + OVERLAP_BATCH_SIZE));
  }
  for (let index = 0; index < batches.length; index += OVERLAP_PARALLEL_REQUESTS) {
    const group = batches.slice(index, index + OVERLAP_PARALLEL_REQUESTS);
    const results = await Promise.all(group.map((batch) =>
      request(tablePath('sys_update_xml', {
        sysparm_no_count: 'true',
        sysparm_limit: ROW_FETCH_LIMIT,
        sysparm_query: 'nameIN' + batch.join(',') + '^update_set!=' + sourceId +
          '^update_set.state=in progress^update_set.application=global',
        sysparm_fields: 'name,update_set'
      }))));
    for (const { result = [] } of results) {
      incomplete ||= result.length >= ROW_FETCH_LIMIT;
      for (const row of result) {
        const file = files.get(row.name);
        const id = String(field(row.update_set)).toLowerCase();
        if (file && eligibleSets.has(id)) file.sets.set(id, eligibleSets.get(id));
      }
    }
  }
  return { files: [...files.values()].filter(({ sets }) => sets.size), incomplete };
}

const managerFields = 'sys_id,name,state,application,parent,sys_created_by,sys_updated_on,description,is_default';

function field(value) {
  return value && typeof value === 'object' ? value.value ?? '' : value ?? '';
}

function display(value) {
  return value?.display_value || field(value);
}

function managerSet(record) {
  return {
    sysId: field(record.sys_id),
    name: display(record.name) || 'Unnamed Update Set',
    state: field(record.state),
    stateLabel: display(record.state),
    parent: display(record.parent),
    creator: field(record.sys_created_by),
    updated: field(record.sys_updated_on),
    description: display(record.description),
    isDefault: String(field(record.is_default)) === 'true'
  };
}

export async function loadManagerSets(request, userId) {
  if (!isSysId(userId)) throw new Error('Unable to identify the signed-in ServiceNow user.');
  const [listing, user, currentId] = await Promise.all([
    request(tablePath('sys_update_set', {
      sysparm_display_value: 'all',
      sysparm_fields: managerFields,
      sysparm_no_count: 'true',
      sysparm_limit: ROW_FETCH_LIMIT,
      sysparm_query: 'application=global^ORDERBYDESCsys_updated_on^ORDERBYsys_id'
    })),
    request(tablePath('sys_user/' + userId, { sysparm_fields: 'user_name' }))
      .catch(() => null),
    loadCurrentUpdateSetId(request, userId).catch(() => '')
  ]);
  const records = listing.result || [];
  const updateSets = records.filter((record) => field(record.application) === 'global')
    .map(managerSet).filter((set) => isSysId(set.sysId));
  let current = updateSets.find((set) => set.sysId === currentId);
  if (currentId && !current) {
    const data = await request(tablePath('sys_update_set/' + currentId, {
      sysparm_display_value: 'all', sysparm_fields: managerFields
    })).catch(() => null);
    if (field(data?.result?.application) === 'global') {
      current = managerSet(data.result);
      updateSets.unshift(current);
    }
  }
  return {
    updateSets, currentId: current?.sysId || '',
    userName: user?.result?.user_name || '', truncated: records.length >= ROW_FETCH_LIMIT
  };
}

export const MANAGER_PAGE_SIZE = 40;

export async function loadManagerCounts(request, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MANAGER_PAGE_SIZE + 1 ||
      !ids.every(isSysId)) throw new Error('Invalid update set IDs.');
  const data = await request('/api/now/stats/sys_update_xml?' + new URLSearchParams({
    sysparm_query: 'update_setIN' + ids.join(','),
    sysparm_count: 'true',
    sysparm_group_by: 'update_set'
  }));
  const counts = Object.fromEntries(ids.map((id) => [id, 0]));
  for (const group of data.result || []) {
    const id = group.groupby_fields?.find(({ field }) => field === 'update_set')?.value;
    if (Object.hasOwn(counts, id)) counts[id] = Number(group.stats.count);
  }
  return counts;
}

function payloadFilter(term) {
  if (typeof term !== 'string' || term.length < 3 || term.length > 200 || /[\r\n^]/.test(term)) {
    throw new Error('Enter 3–200 characters without carets or line breaks.');
  }
  return 'payloadCONTAINS' + term;
}

export async function searchManagerContents(request, term) {
  const data = await request('/api/now/stats/sys_update_xml?' + new URLSearchParams({
    sysparm_query: 'update_set.application=global^' + payloadFilter(term),
    sysparm_count: 'true',
    sysparm_group_by: 'update_set'
  }));
  return [...new Set((data.result || []).map((group) =>
    group.groupby_fields?.find(({ field }) => field === 'update_set')?.value).filter(isSysId))];
}

export async function loadManagerContents(request, updateSetId, offset, term = '') {
  if (!isSysId(updateSetId) || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid contents request.');
  }
  const data = await request(tablePath('sys_update_xml', {
    sysparm_display_value: 'true',
    sysparm_no_count: 'true',
    sysparm_limit: MANAGER_PAGE_SIZE + 1,
    sysparm_offset: offset,
    sysparm_query: 'update_set=' + updateSetId + (term ? '^' + payloadFilter(term) : '') +
      '^ORDERBYtype^ORDERBYtarget_name^ORDERBYsys_id',
    sysparm_fields: 'sys_id,type,target_name,name,action,sys_updated_on'
  }));
  const records = data.result || [];
  return { records: records.slice(0, MANAGER_PAGE_SIZE), more: records.length > MANAGER_PAGE_SIZE };
}

export const FILE_SEARCH_LIMIT = 30;

export async function searchArtifactContents(request, updateSetId, term) {
  if (!isSysId(updateSetId)) throw new Error('Invalid update set ID.');
  const data = await request(tablePath('sys_update_xml', {
    sysparm_display_value: 'true',
    sysparm_no_count: 'true',
    sysparm_limit: FILE_SEARCH_LIMIT + 1,
    sysparm_query: 'update_set=' + updateSetId + '^action!=DELETE^' + payloadFilter(term) +
      '^ORDERBYtype^ORDERBYtarget_name^ORDERBYsys_id',
    sysparm_fields: 'sys_id,type,target_name,name,payload'
  }));
  const records = data.result || [];
  return { records: records.slice(0, FILE_SEARCH_LIMIT), truncated: records.length > FILE_SEARCH_LIMIT };
}

// The table's label, or null when the instance has no table by that name.
export async function loadTableLabel(request, tableName) {
  if (!isSafeTableName(tableName)) throw new Error('Invalid table name.');
  const data = await request(tablePath('sys_db_object', {
    sysparm_query: 'name=' + tableName,
    sysparm_fields: 'label',
    sysparm_limit: '1'
  }));
  const row = data.result?.[0];
  return row ? String(row.label || '').trim() || tableName : null;
}

// The user's current application. ServiceNow saves new records to that
// application's current update set, so a scoped app bypasses the Global set.
export async function loadCurrentScope(request, userId) {
  if (!isSysId(userId)) throw new Error('Unable to identify the signed-in ServiceNow user.');
  const data = await request(tablePath('sys_user_preference', {
    sysparm_query: 'name=apps.current_app^user=' + userId + '^ORDERBYDESCsys_updated_on',
    sysparm_fields: 'value',
    sysparm_limit: '1'
  }));
  const value = String(data.result?.[0]?.value || '').trim();
  if (!value || value.toLowerCase() === 'global') return { global: true, name: 'Global' };
  if (!isSysId(value)) throw new Error('Unable to read the current application.');
  const scope = await request(tablePath('sys_scope/' + value, { sysparm_fields: 'name,scope' }))
    .catch(() => null);
  if (scope?.result?.scope === 'global') return { global: true, name: 'Global' };
  return { global: false, name: scope?.result?.name || 'a scoped application' };
}
