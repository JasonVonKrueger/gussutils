import { isSysId } from './urls.js';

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

export async function loadUpdateSets(request) {
  const data = await request(tablePath('sys_update_set', {
    sysparm_no_count: 'true',
    sysparm_query: 'application=global^state=in progress^parent=NULL^base_update_set=NULL^ORDERBYname',
    sysparm_fields: 'sys_id,name,state',
    sysparm_limit: ROW_FETCH_LIMIT
  }));
  const records = Array.isArray(data.result) ? data.result : [];
  const updateSets = records
    .filter((record) => isSysId(record?.sys_id))
    .map((record) => ({
      sysId: record.sys_id,
      name: String(record.name || '').trim() || 'Unnamed Update Set'
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { updateSets, truncated: records.length >= ROW_FETCH_LIMIT };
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
    scopeId: field(record.application),
    scope: display(record.application),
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
      sysparm_query: 'ORDERBYDESCsys_updated_on^ORDERBYsys_id'
    })),
    request(tablePath('sys_user/' + userId, { sysparm_fields: 'user_name' }))
      .catch(() => null),
    loadCurrentUpdateSetId(request, userId).catch(() => '')
  ]);
  const records = listing.result || [];
  const updateSets = records.map(managerSet).filter((set) => isSysId(set.sysId));
  let current = updateSets.find((set) => set.sysId === currentId);
  if (currentId && !current) {
    const data = await request(tablePath('sys_update_set/' + currentId, {
      sysparm_display_value: 'all', sysparm_fields: managerFields
    })).catch(() => null);
    if (data?.result) {
      current = managerSet(data.result);
      updateSets.unshift(current);
    }
  }
  return {
    updateSets, currentId, currentScope: current?.scopeId ?? null,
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

export async function loadManagerContents(request, updateSetId, offset) {
  if (!isSysId(updateSetId) || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid contents request.');
  }
  const data = await request(tablePath('sys_update_xml', {
    sysparm_display_value: 'true',
    sysparm_no_count: 'true',
    sysparm_limit: MANAGER_PAGE_SIZE + 1,
    sysparm_offset: offset,
    sysparm_query: 'update_set=' + updateSetId + '^ORDERBYDESCsys_updated_on^ORDERBYsys_id',
    sysparm_fields: 'sys_id,type,target_name,name,action,sys_updated_on'
  }));
  const records = data.result || [];
  return { records: records.slice(0, MANAGER_PAGE_SIZE), more: records.length > MANAGER_PAGE_SIZE };
}

export const FILE_SEARCH_LIMIT = 30;

export async function searchArtifactContents(request, updateSetId, term) {
  if (!isSysId(updateSetId)) throw new Error('Invalid update set ID.');
  if (term.length < 3 || term.length > 200 || /[\r\n^]/.test(term)) {
    throw new Error('Enter 3–200 characters without carets or line breaks.');
  }
  const data = await request(tablePath('sys_update_xml', {
    sysparm_display_value: 'true',
    sysparm_no_count: 'true',
    sysparm_limit: FILE_SEARCH_LIMIT + 1,
    sysparm_query: 'update_set=' + updateSetId + '^action!=DELETE^payloadCONTAINS' + term +
      '^ORDERBYtype^ORDERBYtarget_name^ORDERBYsys_id',
    sysparm_fields: 'sys_id,type,target_name,name,payload'
  }));
  const records = data.result || [];
  return { records: records.slice(0, FILE_SEARCH_LIMIT), truncated: records.length > FILE_SEARCH_LIMIT };
}
