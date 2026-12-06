// Client script of the guss_open_file UI page. Runs in the "Open file" dialog
// of the GUSS page and talks to it with postMessage ({ gussDialog: type }): it
// sends 'ready', gets 'show' (the file types and session token) on every open
// and 'hide' on close, and sends 'openRecord' (the chosen record) or 'close'.
// Records are fetched per table (global scope only) and cached for the
// lifetime of the page, which GUSS keeps loaded between opens.
(function () {
    var MAX_SUGGESTIONS = 50;
    var FETCH_LIMIT = 1000;

    var inModal = window.parent !== window;
    var userToken = '';
    var recordCache = {};       // tableName -> [{ sys_id, display_value }]
    var activeTableName = '';   // table currently selected
    var activeRecords = [];     // records backing the typeahead for that table
    var selectedRecord = null;  // record picked from the suggestions

    function $(id) {
        return document.getElementById(id);
    }

    function post(message) {
        if (inModal) {
            window.parent.postMessage(message, window.location.origin);
        }
    }

    function setHelp(message) {
        $('guss_open_help').textContent = message || '';
    }

    function setSelected(record) {
        selectedRecord = record;
        $('guss_open_submit').disabled = !record;
    }

    // Clear the typeahead input, suggestions and any prior pick
    function resetRecordInput(placeholder, visible, disabled) {
        var input = $('guss_open_record');
        setSelected(null);
        input.value = '';
        input.placeholder = placeholder || 'Type to search records…';
        input.disabled = !!disabled;
        $('guss_open_suggestions').hidden = true;
        $('guss_open_record_group').hidden = !visible;
    }

    function fillTypes(items) {
        var select = $('guss_open_type');
        select.innerHTML = '';
        activeTableName = '';
        activeRecords = [];

        if (!items.length) {
            var none = document.createElement('option');
            none.value = '';
            none.textContent = 'No file types configured';
            select.appendChild(none);
            select.disabled = true;
            resetRecordInput('', false);
            setHelp('Add types to the global_update_set_studio.create_artifacts system property.');
            return;
        }

        var first = document.createElement('option');
        first.value = '';
        first.textContent = 'Select a file type';
        select.appendChild(first);
        items.forEach(function (item) {
            var option = document.createElement('option');
            option.value = item.tableName;
            option.textContent = item.label;
            select.appendChild(option);
        });
        select.disabled = false;
        resetRecordInput('', false);
        setHelp('');
    }

    function pick(record, button) {
        var list = $('guss_open_suggestions');
        Array.prototype.forEach.call(list.querySelectorAll('.guss-picked'), function (el) {
            el.classList.remove('guss-picked');
        });
        button.classList.add('guss-picked');
        $('guss_open_record').value = record.display_value;
        setSelected(record);
    }

    // List the records of the current table whose name contains the query
    function renderSuggestions(query) {
        var list = $('guss_open_suggestions');
        var trimmed = String(query || '').trim().toLowerCase();
        list.innerHTML = '';

        var matches = [];
        for (var i = 0; i < activeRecords.length && matches.length < MAX_SUGGESTIONS; i++) {
            if (!trimmed || activeRecords[i].display_value.toLowerCase().indexOf(trimmed) !== -1) {
                matches.push(activeRecords[i]);
            }
        }

        matches.forEach(function (record) {
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'guss-suggestion';
            button.setAttribute('role', 'option');
            button.textContent = record.display_value;
            button.addEventListener('click', function () {
                pick(record, button);
            });
            button.addEventListener('dblclick', function () {
                pick(record, button);
                openSelected();
            });
            list.appendChild(button);
        });
        list.hidden = !matches.length;

        if (activeRecords.length) {
            setHelp(trimmed && !matches.length
                ? 'No records match.'
                : (matches.length === MAX_SUGGESTIONS ? 'Showing the first ' + MAX_SUGGESTIONS + ' matches. Keep typing to narrow them down.' : ''));
        }
    }

    // Point the typeahead at a record list (fresh or cached) for a table
    function applyRecords(tableName, records) {
        activeRecords = records;
        if (!records.length) {
            resetRecordInput('No global records found', true, true);
            setHelp('No global records found in ' + tableName + '.');
            return;
        }
        resetRecordInput('Type to search ' + records.length + ' record' + (records.length === 1 ? '' : 's') + '…', true);
        setHelp('');
        renderSuggestions('');
    }

    function loadRecordsForTable(tableName) {
        activeTableName = tableName;
        activeRecords = [];

        if (!tableName) {
            resetRecordInput('', false);
            setHelp('');
            return;
        }
        if (recordCache[tableName]) {
            applyRecords(tableName, recordCache[tableName]);
            return;
        }

        resetRecordInput('Loading records…', true, true);
        setHelp('');

        var query = encodeURIComponent('sys_scope=global');
        var fields = encodeURIComponent('sys_id,name,sys_name,number,title');
        var url = '/api/now/table/' + encodeURIComponent(tableName) + '?sysparm_limit=' + FETCH_LIMIT + '&sysparm_query=' + query +
            '&sysparm_fields=' + fields + '&sysparm_exclude_reference_link=true';

        fetch(url, {
            method: 'GET',
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json', 'X-UserToken': userToken, 'X-Requested-With': 'XMLHttpRequest' }
        })
            .then(function (response) {
                if (!response.ok) {
                    throw new Error('Record query failed with status ' + response.status);
                }
                return response.json();
            })
            .then(function (payload) {
                var rows = Array.isArray(payload.result) ? payload.result : [];
                var records = [];
                rows.forEach(function (row) {
                    if (row && row.sys_id) {
                        records.push({
                            sys_id: row.sys_id,
                            display_value: String(row.name || row.sys_name || row.number || row.title || row.sys_id)
                        });
                    }
                });
                records.sort(function (a, b) {
                    return a.display_value.localeCompare(b.display_value);
                });
                recordCache[tableName] = records;

                // A stale response for a table the user has already moved away
                // from still warms the cache, but must not replace the current view
                if (activeTableName === tableName) {
                    applyRecords(tableName, records);
                }
            })
            .catch(function (error) {
                if (activeTableName !== tableName) {
                    return;
                }
                resetRecordInput('Unable to load records', true, true);
                setHelp(String(error && error.message ? error.message : error));
            });
    }

    function openSelected() {
        var tableName = $('guss_open_type').value;
        if (!selectedRecord || !tableName) {
            return;
        }
        post({ gussDialog: 'openRecord', tableName: tableName, targetSysId: selectedRecord.sys_id, name: selectedRecord.display_value });
    }

    function onShow(data) {
        userToken = String(data.userToken || '');
        fillTypes(Array.isArray(data.items) ? data.items : []);
        $('guss_open_form').hidden = false;
        $('guss_open_actions').hidden = false;
        $('guss_open_type').focus();
    }

    function onMessage(event) {
        var data = event.data || {};
        if (event.origin !== window.location.origin || event.source !== window.parent) {
            return;
        }
        if (data.gussDialog === 'show') {
            onShow(data.data || {});
        }
    }

    function init() {
        if (!inModal) {
            $('guss_open_standalone').hidden = false;
            return;
        }
        document.documentElement.className += ' guss-in-modal';

        $('guss_open_type').addEventListener('change', function () {
            loadRecordsForTable(this.value);
        });
        $('guss_open_record').addEventListener('input', function () {
            // Editing drops any prior pick until a suggestion is chosen again
            setSelected(null);
            renderSuggestions(this.value);
        });
        $('guss_open_record').addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                if (selectedRecord) {
                    openSelected();
                    return;
                }
                var first = $('guss_open_suggestions').querySelector('.guss-suggestion');
                if (first) {
                    first.click();
                }
            }
        });
        $('guss_open_submit').addEventListener('click', openSelected);
        $('guss_open_cancel').addEventListener('click', function () {
            post({ gussDialog: 'close' });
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
