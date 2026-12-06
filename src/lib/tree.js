import { parseTargetFromName, recordFromUrl } from './urls.js';

export function normalizeLabel(record) {
  const target = String(record.target_name || '').trim();
  if (target) return target;
  const name = String(record.name || '').trim();
  if (!name) return String(record.sys_id || 'Unnamed Artifact');
  const segments = name.split('_');

  return segments.length > 1 ? segments.slice(1).join('_') : name;
}

export function buildTree(records) {
  const byType = new Map();
  records.forEach(function(rec) {
    const typeName = String(rec.type || 'Unknown Type').trim() || 'Unknown Type';
    if (!byType.has(typeName)) byType.set(typeName, []);
    const parsed = parseTargetFromName(rec.name || '');
    byType.get(typeName).push({
      kind:          'file',
      name:          normalizeLabel(rec),
      tableName:     parsed.tableName,
      targetSysId:   parsed.targetSysId,
      updateXmlSysId: rec.sys_id || '',
      xmlName:       String(rec.name || '').trim(),
      action:        rec.action || ''
    });
  });

  return Array.from(byType.entries())
    .sort(function(a, b) { return a[0].localeCompare(b[0]); })
    .map(function(entry) {
      const typeName = entry[0];
      const children = entry[1].sort(function(a, b) { return a.name.localeCompare(b.name); });
      return {
        kind:      'folder',
        name:      typeName + ' (' + children.length + ')',
        typeName:  typeName,
        fileCount: children.length,
        open:      false,
        children:  children
      };
    });
}

export function findTreeFile(nodes, address) {
  const record = recordFromUrl(address);
  if (!record) return null;

  for (const folder of nodes) {
    const file = folder.children.find(({ tableName, targetSysId }) =>
      tableName === record.tableName && targetSysId.toLowerCase() === record.targetSysId);
    if (file) return { folder, file };
  }
  return null;
}

export function searchTreeFiles(nodes, query) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return nodes.flatMap(({ typeName, children }) => children
    .filter(({ name, xmlName, tableName }) => {
      const text = [name, typeName, xmlName, tableName].join(' ').toLowerCase();
      return terms.every((term) => text.includes(term));
    })
    .map((file) => ({ typeName, ...file })));
}
