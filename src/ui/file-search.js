import { FILE_SEARCH_LIMIT, searchArtifactContents } from '../lib/api.js';
import { buildTree, searchTreeFiles } from '../lib/tree.js';
import { isSysId } from '../lib/urls.js';

function excerpt(payload, term) {
  const position = payload.toLowerCase().indexOf(term.toLowerCase());
  if (position < 0) return '';
  const start = Math.max(0, position - 48);
  const end = Math.min(payload.length, position + term.length + 72);
  return (start ? '…' : '') + payload.slice(start, end).replace(/\s+/g, ' ') +
    (end < payload.length ? '…' : '');
}

export function setupFileSearch() {
  const quickForm = document.querySelector('#quick-file-search');
  const quickQuery = document.querySelector('#quick-file-query');
  const quickMode = document.querySelector('#quick-file-mode');
  const trigger = document.querySelector('#search-files');
  const dialog = document.querySelector('#file-search-dialog');
  const scope = document.querySelector('#file-search-set');
  const input = document.querySelector('#file-search-input');
  const mode = document.querySelector('#file-search-mode');
  const status = document.querySelector('#file-search-status');
  const results = document.querySelector('#file-search-results');
  let context;
  let timer;
  let revision = 0;
  let opening = false;

  function cancelSearch() {
    clearTimeout(timer);
    return ++revision;
  }

  function render(matches, truncated) {
    status.textContent = matches.length
      ? (truncated ? 'Showing first ' : '') + matches.length + (matches.length === 1 ? ' match' : ' matches')
      : 'No matches in this update set.';
    for (const file of matches) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'row file-match';
      const title = document.createElement('strong');
      title.textContent = file.name;
      const type = document.createElement('small');
      type.textContent = file.typeName;
      button.append(title, type);
      if (file.snippet) {
        const snippet = document.createElement('code');
        snippet.textContent = file.snippet;
        button.append(snippet);
      }
      const tableName = file.tableName || 'sys_update_xml';
      const targetSysId = file.targetSysId || file.updateXmlSysId;
      button.disabled = !isSysId(targetSysId);
      button.addEventListener('click', async () => {
        if (opening) return;
        const source = context;
        const run = revision;
        opening = true;
        try {
          await source.open({ tableName, targetSysId });
          if (run === revision) dialog.close();
        } catch (error) {
          if (run === revision) status.textContent = error.message;
        } finally {
          opening = false;
        }
      });
      item.append(button);
      results.append(item);
    }
  }

  function search() {
    const run = cancelSearch();
    results.replaceChildren();
    if (!context || !dialog.open) return;
    const term = input.value.trim();
    if (mode.value === 'name') {
      if (!term) {
        status.textContent = 'Enter a file name or type.';
        return;
      }
      const matches = searchTreeFiles(context.nodes, term);
      render(matches.slice(0, FILE_SEARCH_LIMIT), matches.length > FILE_SEARCH_LIMIT);
      if (context.truncated) status.append(' The loaded file list may be incomplete.');
      return;
    }
    if (term.length < 3) {
      status.textContent = 'Enter at least 3 characters to search file contents.';
      return;
    }
    status.textContent = 'Searching file contents…';
    const { request, updateSetId } = context;
    timer = setTimeout(async () => {
      try {
        const { records, truncated } = await searchArtifactContents(request, updateSetId, term);
        if (run !== revision || !dialog.open) return;
        const snippets = new Map(records.map((record) =>
          [record.sys_id, excerpt(String(record.payload || ''), term)]));
        const matches = searchTreeFiles(buildTree(records), '').map((file) =>
          ({ ...file, snippet: snippets.get(file.updateXmlSysId) }));
        render(matches, truncated);
      } catch (error) {
        if (run === revision && dialog.open) status.textContent = error.message;
      }
    }, 250);
  }

  quickForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!context || dialog.open) return;
    scope.textContent = context.name;
    input.value = quickQuery.value.trim();
    mode.value = quickMode.value;
    dialog.showModal();
    search();
  });
  quickMode.addEventListener('change', () => {
    quickQuery.placeholder = quickMode.value === 'content' ? 'Search file contents…' : 'Search file names…';
  });
  input.addEventListener('input', search);
  mode.addEventListener('change', search);
  dialog.addEventListener('close', () => {
    if (!dialog.open) cancelSearch();
  });

  return {
    setContext(next) {
      context = next;
      trigger.disabled = !next;
      quickQuery.disabled = !next;
      quickMode.disabled = !next;
      if (!next) {
        cancelSearch();
        if (dialog.open) dialog.close();
      }
    }
  };
}
