// Client script of the guss_search_files UI page. Runs in the "Search files"
// dialog of the GUSS page and talks to it with postMessage ({ gussDialog: type }):
// it sends 'ready', gets 'show' (the file-name index, update set and session
// token) on every open and 'hide' on close, and sends 'openRecord' or 'close'.
// Two search modes, both scoped to the update set loaded in GUSS:
//   1. File names   - instant, filters the index as the user types.
//   2. File content - debounced server query against sys_update_xml.payload
//      (...^payloadCONTAINS<term>) so text inside scripts/XML bodies is
//      searchable too, not just artifact names.
(function () {
    var CONTENT_FETCH_LIMIT = 25;
    var CONTENT_DEBOUNCE_MS = 300;
    var CONTENT_MIN_CHARS = 3;
    var NAME_RESULT_LIMIT = 100;
    var SAFE_TABLE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/;

    var inModal = window.parent !== window;
    var searchIndex = [];
    var updateSetId = '';
    var userToken = '';
    var contentSearchTimer = null;
    var contentSearchToken = 0;

    function $(id) {
        return document.getElementById(id);
    }

    function post(message) {
        if (inModal) {
            window.parent.postMessage(message, window.location.origin);
        }
    }

    function esc(value) {
        return String(value || '').replace(/[&<>"']/g, function (ch) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
        });
    }

    // Split a sys_update_xml.name (e.g. "sys_script_<sys_id>") into table + sys_id.
    // The name comes from update-set data, which can originate from an imported
    // XML file, and the table ends up in a URL, so its shape is checked.
    function parseTargetFromName(nameValue) {
        var raw = String(nameValue || '').trim();
        var idx = raw.lastIndexOf('_');
        var none = { tableName: '', targetSysId: '' };
        if (idx <= 0 || idx >= raw.length - 1) {
            return none;
        }
        var suffix = raw.substring(idx + 1);
        var tableName = raw.substring(0, idx);
        if (!/^[0-9a-fA-F]{32}$/.test(suffix) || !SAFE_TABLE_NAME_PATTERN.test(tableName)) {
            return none;
        }
        return { tableName: tableName, targetSysId: suffix };
    }

    // Same label the GUSS tree shows for a sys_update_xml record
    function normalizeLabel(record) {
        var target = String(record.target_name || '').trim();
        if (target) {
            return target;
        }
        var name = String(record.name || '').trim();
        if (!name) {
            return String(record.sys_id || 'Unnamed Artifact');
        }
        var segments = name.split('_');
        return segments.length > 1 ? segments.slice(1).join('_') : name;
    }

    // sys_update_xml.payload is the raw serialized XML of the target record, so
    // plain-text values can show up entity-escaped. Decode "&amp;" last so a
    // literal "&amp;lt;" in the source is not double-unescaped into "<".
    function decodeXmlEntities(text) {
        return String(text || '')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, '&');
    }

    // A short escaped snippet centered on the first match, with the match in
    // <mark>. Every piece is escaped before assembly, so it is safe as innerHTML.
    function buildSnippetHtml(payload, term) {
        var text = decodeXmlEntities(payload);
        var idx = text.toLowerCase().indexOf(term.toLowerCase());
        if (idx === -1) {
            return '';
        }
        var radius = 40;
        var start = Math.max(0, idx - radius);
        var end = Math.min(text.length, idx + term.length + radius);
        return (start > 0 ? '…' : '') + esc(text.slice(start, idx)) + '<mark>' + esc(text.slice(idx, idx + term.length)) + '</mark>' +
            esc(text.slice(idx + term.length, end)) + (end < text.length ? '…' : '');
    }

    function setStatus(text) {
        $('guss_search_status').textContent = text || '';
    }

    function openResult(item) {
        if (item && item.tableName && item.targetSysId) {
            post({ gussDialog: 'openRecord', tableName: item.tableName, targetSysId: item.targetSysId, name: item.name });
        }
    }

    function resultButton(item, isActive, snippetHtml) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'guss-result' + (isActive ? ' guss-active' : '');
        button.setAttribute('role', 'option');

        var head = document.createElement('span');
        head.className = 'guss-result-head';
        var name = document.createElement('span');
        name.className = 'guss-result-name';
        name.textContent = item.name;
        head.appendChild(name);
        if (item.typeName) {
            var type = document.createElement('span');
            type.className = 'guss-result-type';
            type.textContent = item.typeName;
            head.appendChild(type);
        }
        button.appendChild(head);

        if (snippetHtml) {
            var snippet = document.createElement('span');
            snippet.className = 'guss-result-snippet';
            snippet.innerHTML = snippetHtml;
            button.appendChild(snippet);
        }

        button.addEventListener('click', function () {
            openResult(item);
        });
        return button;
    }

    function sectionTitle(text) {
        var title = document.createElement('div');
        title.className = 'guss-section-title';
        title.textContent = text;
        return title;
    }

    function emptyMessage(text) {
        var empty = document.createElement('p');
        empty.className = 'guss-empty-msg';
        empty.textContent = text;
        return empty;
    }

    // Render file-name matches into `container`. Returns the full match list
    // so content results can be deduped against it.
    function renderNameSection(container, query) {
        container.innerHTML = '';
        if (!searchIndex.length) {
            container.appendChild(emptyMessage('No files loaded for the current update set.'));
            return [];
        }

        var trimmed = String(query || '').trim().toLowerCase();
        var matches = !trimmed ? searchIndex : searchIndex.filter(function (item) {
            return String(item.name || '').toLowerCase().indexOf(trimmed) !== -1;
        });

        if (trimmed) {
            container.appendChild(sectionTitle('File names'));
        }
        if (!matches.length) {
            container.appendChild(emptyMessage('No file name matches.'));
            return matches;
        }
        matches.slice(0, NAME_RESULT_LIMIT).forEach(function (item, idx) {
            container.appendChild(resultButton(item, idx === 0, null));
        });
        return matches;
    }

    function renderContentSection(container, matches, excludeIds) {
        container.innerHTML = '';
        container.appendChild(sectionTitle('File content'));

        var filtered = matches.filter(function (item) {
            return !excludeIds[item.updateXmlSysId];
        });
        if (!filtered.length) {
            container.appendChild(emptyMessage('No content matches.'));
            return;
        }
        filtered.forEach(function (item) {
            container.appendChild(resultButton(item, false, item.snippetHtml));
        });
    }

    // Query sys_update_xml for payload text containing `term`, in the update set
    // loaded in GUSS.
    function fetchContentMatches(term) {
        // The encoded-query format uses "^" as its separator with no escape for a
        // literal one, so a "^" in the term could add conditions (widen the scope
        // past this update set, or drop action!=DELETE). Strip it.
        var safeTerm = term.replace(/\^/g, '');
        if (!updateSetId || !safeTerm) {
            return Promise.resolve([]);
        }

        var query = encodeURIComponent('update_set=' + updateSetId + '^action!=DELETE^payloadCONTAINS' + safeTerm);
        var fields = encodeURIComponent('sys_id,type,target_name,name,action,payload');
        // sysparm_no_count skips the total row count, which is wasted work on a
        // CONTAINS scan of an unindexed long-text column.
        var url = '/api/now/table/sys_update_xml?sysparm_display_value=true&sysparm_exclude_reference_link=true&sysparm_no_count=true' +
            '&sysparm_limit=' + CONTENT_FETCH_LIMIT + '&sysparm_query=' + query + '&sysparm_fields=' + fields;

        return fetch(url, {
            method: 'GET',
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json', 'X-UserToken': userToken, 'X-Requested-With': 'XMLHttpRequest' }
        })
            .then(function (response) {
                if (!response.ok) {
                    throw new Error('Content search failed with status ' + response.status);
                }
                return response.json();
            })
            .then(function (payload) {
                var rows = Array.isArray(payload.result) ? payload.result : [];
                return rows.map(function (row) {
                    var target = parseTargetFromName(row.name || '');
                    return {
                        name: normalizeLabel(row),
                        typeName: String(row.type || '').trim(),
                        tableName: target.tableName,
                        targetSysId: target.targetSysId,
                        updateXmlSysId: row.sys_id || '',
                        snippetHtml: buildSnippetHtml(row.payload, safeTerm)
                    };
                });
            });
    }

    function cancelContentSearch() {
        if (contentSearchTimer) {
            clearTimeout(contentSearchTimer);
            contentSearchTimer = null;
        }
        contentSearchToken += 1; // ignore any response still in flight
    }

    // Renders name matches immediately, then debounces a content search once
    // the query is long enough.
    function performSearch(query) {
        var results = $('guss_search_results');
        results.innerHTML = '';
        var nameSection = document.createElement('div');
        var contentSection = document.createElement('div');
        results.appendChild(nameSection);
        results.appendChild(contentSection);

        var nameMatches = renderNameSection(nameSection, query);
        var nameIds = {};
        nameMatches.forEach(function (m) {
            if (m.updateXmlSysId) {
                nameIds[m.updateXmlSysId] = true;
            }
        });

        cancelContentSearch();
        var trimmed = String(query || '').trim();
        setStatus('');
        if (trimmed.length < CONTENT_MIN_CHARS) {
            if (trimmed.length > 0) {
                setStatus('Type at least ' + CONTENT_MIN_CHARS + ' characters to search file content.');
            }
            return;
        }

        var requestId = contentSearchToken;
        setStatus('Searching content…');
        contentSearchTimer = setTimeout(function () {
            fetchContentMatches(trimmed)
                .then(function (matches) {
                    if (requestId !== contentSearchToken) {
                        return; // superseded by a newer query
                    }
                    setStatus(matches.length
                        ? matches.length + ' content match' + (matches.length === 1 ? '' : 'es') +
                            (matches.length === CONTENT_FETCH_LIMIT ? ' (showing the first ' + CONTENT_FETCH_LIMIT + ')' : '')
                        : 'No content matches.');
                    renderContentSection(contentSection, matches, nameIds);
                    if (!nameMatches.length) {
                        var first = contentSection.querySelector('.guss-result');
                        if (first) {
                            first.classList.add('guss-active');
                        }
                    }
                })
                .catch(function (error) {
                    if (requestId === contentSearchToken) {
                        setStatus('Content search failed: ' + (error && error.message ? error.message : error));
                    }
                });
        }, CONTENT_DEBOUNCE_MS);
    }

    function onShow(data) {
        searchIndex = Array.isArray(data.index) ? data.index : [];
        updateSetId = String(data.updateSetId || '');
        userToken = String(data.userToken || '');
        $('guss_search_head').hidden = false;
        $('guss_search_results').hidden = false;
        var input = $('guss_search_input');
        input.value = '';
        performSearch('');
        input.focus();
    }

    function onMessage(event) {
        var data = event.data || {};
        if (event.origin !== window.location.origin || event.source !== window.parent) {
            return;
        }
        if (data.gussDialog === 'show') {
            onShow(data.data || {});
        } else if (data.gussDialog === 'hide') {
            cancelContentSearch();
        }
    }

    function init() {
        if (!inModal) {
            $('guss_search_standalone').hidden = false;
            return;
        }
        document.documentElement.className += ' guss-in-modal';

        var input = $('guss_search_input');
        input.addEventListener('input', function () {
            performSearch(this.value);
        });
        input.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                var active = $('guss_search_results').querySelector('.guss-active') || $('guss_search_results').querySelector('.guss-result');
                if (active) {
                    active.click();
                }
            }
        });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') {
                post({ gussDialog: 'close' });
            }
        });
        window.addEventListener('message', onMessage);
        post({ gussDialog: 'ready' });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
