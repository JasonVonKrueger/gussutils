// ── Server-provided context ─────────────────────────────────────────────────
// The HTML field renders a JSON data island (#guss-context-data) via Jelly so
// the server can hand off the current update set, session token, and the
// create-artifacts property. Everything else lives here in Client Script.
(function() {
  var contextEl = document.getElementById('guss-context-data');
  var parsed = {};
  if (contextEl) {
    try {
      parsed = JSON.parse(contextEl.textContent || contextEl.innerText || '{}');
    } 
	catch(e) {
      parsed = {};
    }
  }

  window.GUSS_CONTEXT = {
    updateSetId:         parsed.updateSetId || '',
    userToken:           parsed.userToken || '',
    createArtifactsJson: parsed.createArtifactsJson || ''
  };
})();

(function() {
  // ── DOM references ──────────────────────────────────────────────────────────
  const appEl             = document.getElementById('guss-app');
  const treeEl            = document.getElementById('guss-tree');
  const metaEl            = document.getElementById('guss-meta');
  const noticeEl          = document.getElementById('guss-notice');
  const reloadBtn         = document.getElementById('guss-reload');
  const tabsEl            = document.getElementById('guss-tabs');
  const viewerEl          = document.getElementById('guss-viewer');
  const workspaceEl       = document.querySelector('.guss-workspace');
  const collapseBtn       = document.getElementById('guss-collapse-btn');

  // ── Application state ───────────────────────────────────────────────────────
  let treeData                 = [];   // Parsed artifact tree nodes
  let openTabs                 = [];   // Tabs currently open in the viewer
  let activeTabKey             = '';   // Key of the currently visible tab
  let currentUpdateSetId       = '';   // sys_id of the update set actually loaded into the tree
  let currentUpdateSetName     = '';
  let currentUpdateSetState    = '';
  let currentContextUpdateSetId   = '';   // Update set that was active on load
  // Separate from the above: what the landing-page dropdown has picked, for
  // the "Make current set" action. These can legitimately differ from the
  // loaded tree's update set (that's the whole point of the dropdown), so
  // they're tracked separately rather than reusing currentUpdateSetId - a
  // previous version of this code reused it for both, which meant an empty
  // dropdown (e.g. no in-progress global update sets) blanked out the
  // already-loaded tree's update set info as a side effect.
  let selectedLandingUpdateSetId    = '';
  let selectedLandingUpdateSetName  = '';
  let selectedLandingUpdateSetState = '';
  let isLoadingEmptyState      = true; // True while initial data fetch is running
  let availableUpdateSets      = [];   // All update sets fetched from server
  let tabsRestored             = false; // Open tabs are saved only after the first restore
  let selectedNodeKey          = '';   // updateXmlSysId of the highlighted tree file
  let treeLoadCounter          = 0;    // Discards results from an older loadTree()

  // ── File types for the Add and Open dialogs ─────────────────────────────────
  // Loaded from sys_properties; falls back to hardcoded defaults.
  const CREATE_ARTIFACTS_PROPERTY_NAME = 'global_update_set_studio.create_artifacts';
  const DEFAULT_CREATE_ARTIFACTS = [
    { label: 'Business Rule',  icon: '⚙️',   tableName: 'sys_script' },
    { label: 'Script Include', icon: '📦',   tableName: 'sys_script_include' },
    { label: 'Client Script',  icon: '🖥️', tableName: 'sys_script_client' },
    { label: 'UI Policy',      icon: '📋',   tableName: 'sys_ui_policy' },
    { label: 'UI Action',      icon: '▶️',   tableName: 'sys_ui_action' },
    { label: 'Scheduled Job',  icon: '⏰',         tableName: 'sysauto_script' },
    { label: 'Fix Script',     icon: '🔧',   tableName: 'sys_script_fix' },
    { label: 'UI Page',        icon: '📄',   tableName: 'sys_ui_page' },
    { label: 'REST Message',   icon: '🌐',   tableName: 'sys_rest_message' },
    { label: 'Table',          icon: '🗃️', tableName: 'sys_db_object' }
  ];
  let createArtifacts = DEFAULT_CREATE_ARTIFACTS.slice();

  // ── Tab limit: each open tab keeps its iframe loaded, so cap how many ─────
  const MAX_OPEN_TABS     = 10;
  const TAB_LIMIT_MESSAGE = 'You can have up to ' + MAX_OPEN_TABS + ' tabs open. Close a tab to open another.';

  // ── Utility: inline notice bar above the tree ───────────────────────────────
  function setNotice(text) {
    if (!text) {
      noticeEl.style.display = 'none';
      noticeEl.textContent = '';
      return;
    }
    noticeEl.style.display = 'block';
    noticeEl.textContent = text;
  }

  // ── Sidebar collapse: toggle between full width and a narrow 60px rail ─────
  function toggleSidebarCollapsed() {
    const collapsed = appEl.classList.toggle('guss-sidebar-collapsed');
    const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseBtn.textContent = collapsed ? '»' : '«';
    collapseBtn.setAttribute('aria-label', label);
    collapseBtn.title = label;
  }

  // ── Sidebar resize: drag the divider, or use arrow keys while it has focus ──
  function setupSidebarResize() {
    const resizer = document.getElementById('guss-sidebar-resizer');
    if (!resizer) return;
    const DEFAULT_WIDTH = 360;
    const MIN_WIDTH = 260;
    const KEY_STEP = 16;
    const STORAGE_KEY = 'guss.sidebarWidth';
    let width = DEFAULT_WIDTH;
    let drag = null;

    function maxWidth() {
      return Math.max(MIN_WIDTH, Math.min(720, Math.floor(window.innerWidth * 0.6)));
    }
    function applyWidth(next) {
      const value = Number(next);
      width = Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, Number.isFinite(value) ? value : DEFAULT_WIDTH)));
      appEl.style.setProperty('--guss-sidebar-width', width + 'px');
      resizer.setAttribute('aria-valuemin', String(MIN_WIDTH));
      resizer.setAttribute('aria-valuemax', String(maxWidth()));
      resizer.setAttribute('aria-valuenow', String(width));
    }
    function saveWidth() {
      try { window.localStorage.setItem(STORAGE_KEY, String(width)); } catch (e) { /* optional */ }
    }
    function endDrag() {
      if (!drag) return;
      drag = null;
      document.body.classList.remove('guss-resizing');
      saveWidth();
    }

    let saved = null;
    try { saved = window.localStorage.getItem(STORAGE_KEY); } catch (e) { /* optional */ }
    applyWidth(saved === null ? DEFAULT_WIDTH : saved);

    resizer.addEventListener('pointerdown', function(event) {
      if (event.button !== 0) return;
      event.preventDefault();
      drag = { x: event.clientX, width: width };
      resizer.setPointerCapture(event.pointerId);
      document.body.classList.add('guss-resizing');
    });
    resizer.addEventListener('pointermove', function(event) {
      if (drag) applyWidth(drag.width + event.clientX - drag.x);
    });
    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
    resizer.addEventListener('lostpointercapture', endDrag);
    resizer.addEventListener('dblclick', function() {
      applyWidth(DEFAULT_WIDTH);
      saveWidth();
    });
    resizer.addEventListener('keydown', function(event) {
      const targets = {
        ArrowLeft: width - KEY_STEP,
        ArrowRight: width + KEY_STEP,
        Home: MIN_WIDTH,
        End: maxWidth()
      };
      if (!(event.key in targets)) return;
      event.preventDefault();
      applyWidth(targets[event.key]);
      saveWidth();
    });
    window.addEventListener('resize', function() { applyWidth(width); });
  }

  // ── Theme: dark is the default; the choice is remembered in this browser ────
  function setupThemeToggle() {
    const toggle = document.getElementById('guss-theme-toggle');
    if (!toggle) return;
    const STORAGE_KEY = 'guss.theme';
    const root = document.documentElement;

    function applyTheme(theme) {
      const light = theme === 'light';
      if (light) root.setAttribute('data-guss-theme', 'light');
      else root.removeAttribute('data-guss-theme');
      toggle.textContent = light ? 'Dark theme' : 'Light theme';
      toggle.title = light ? 'Switch to dark theme' : 'Switch to light theme';
    }

    let saved = null;
    try { saved = window.localStorage.getItem(STORAGE_KEY); } catch (e) { /* optional */ }
    applyTheme(saved);

    toggle.addEventListener('click', function() {
      const next = root.getAttribute('data-guss-theme') === 'light' ? 'dark' : 'light';
      applyTheme(next);
      try { window.localStorage.setItem(STORAGE_KEY, next); } catch (e) { /* optional */ }
    });
  }

  // Returns false (and tells the user) when no more tabs can be opened.
  // The notice bar is hidden while the sidebar is collapsed, so alert instead.
  function canOpenAnotherTab() {
    if (openTabs.length < MAX_OPEN_TABS) return true;
    if (appEl.classList.contains('guss-sidebar-collapsed')) window.alert(TAB_LIMIT_MESSAGE);
    else setNotice(TAB_LIMIT_MESSAGE);
    return false;
  }

  // ── Utility: HTML-escape a value for safe interpolation into innerHTML ───────
  function esc(value) {
    return String(value || '').replace(/[&<>"']/g, function(ch) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
    });
  }

  // Returns a folder or file icon span for a tree node
  function iconFor(node) {
    return node.kind === 'folder'
      ? '<span class="guss-folder-icon">📁</span>'
      : '<span class="guss-file-icon">📄</span>';
  }

  // Remove the .guss-selected highlight from all tree rows
  function clearSelected() {
    document.querySelectorAll('.guss-node-row.guss-selected').forEach(function(el) {
      el.classList.remove('guss-selected');
    });
  }

  // ── Record URL helpers ──────────────────────────────────────────────────────

  // A real ServiceNow table name: starts with a letter, then letters/digits/
  // underscores only (covers core "sys_*", custom "u_*", and scoped "x_*"
  // tables). tableName ends up in a URL path segment (iframe src / link
  // href), so anything that doesn't match this is rejected rather than
  // trusted verbatim.
  const SAFE_TABLE_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/;

  function isSafeTableName(tableName) {
    return SAFE_TABLE_NAME_PATTERN.test(String(tableName || ''));
  }

  // Split a sys_update_xml.name (e.g. "sys_script_abc123...") into table + sys_id.
  // The name field comes from update-set data, which can originate from an
  // imported/applied XML file rather than this instance, so the table portion
  // is validated the same as a hand-typed value would be.
  function parseTargetFromName(nameValue) {
    const raw = String(nameValue || '').trim();
    const idx = raw.lastIndexOf('_');
    if (idx <= 0 || idx >= raw.length - 1) return { tableName: '', targetSysId: '' };
    const suffix = raw.substring(idx + 1);
    if (!/^[0-9a-fA-F]{32}$/.test(suffix)) return { tableName: '', targetSysId: '' };
    const tableName = raw.substring(0, idx);
    if (!isSafeTableName(tableName)) return { tableName: '', targetSysId: '' };
    return { tableName: tableName, targetSysId: suffix };
  }

  // URL to open an existing record in a frameless view
  function buildRecordUrl(tableName, targetSysId) {
    if (!isSafeTableName(tableName) || !targetSysId) return '';
    return '/' + tableName + '.do?sys_id=' + encodeURIComponent(targetSysId) + '&sysparm_stack=no';
  }

  // URL to open a new (blank) record form
  function buildNewRecordUrl(tableName) {
    if (!isSafeTableName(tableName)) return '';
    return '/' + tableName + '.do?sys_id=-1&sysparm_stack=no';
  }

  // ── "Add New File" tab creation ─────────────────────────────────────────────

  // Open a tab for creating a brand-new artifact of the chosen type
  function openCreateArtifactTab(item) {
    const key = 'new:' + item.tableName;
    const existing = openTabs.find(function(t) { return t.key === key; });

    if (!existing) {
      if (!canOpenAnotherTab()) return;
      openTabs.push({ key: key, label: item.label, url: buildNewRecordUrl(item.tableName) });
    }

    activeTabKey = key;
    renderTabs();
  }

  // Used by the shared dialog (the guss_add_file page), mirroring
  // GUSS_OPEN_RECORD_TAB below.
  window.GUSS_OPEN_NEW_ARTIFACT_TAB = function(item) {
    if (!item || !item.tableName) return;
    openCreateArtifactTab({
      tableName: String(item.tableName),
      label: String(item.label || item.tableName)
    });
  };

  // ── Application / update-set helpers ───────────────────────────────────────

  // Normalise an app key for case-insensitive comparison ("Global" vs "global")

  // Show/hide the "Make current set" button depending on whether the selected
  // update set differs from the context that was active on page load
  function setMakeCurrentButtonVisibility() {
    const makeCurrentBtn = document.getElementById('guss-empty-make-current');
    if (!makeCurrentBtn) return;

    if (!currentContextUpdateSetId) {
      makeCurrentBtn.style.display = 'none';
      return;
    }

    const isCurrentSelection = selectedLandingUpdateSetId === currentContextUpdateSetId;
    makeCurrentBtn.style.display = isCurrentSelection ? 'none' : 'inline-block';
  }

  // ── Empty / landing state controls ─────────────────────────────────────────
  // Wires up the Update Set dropdown rendered in the empty state view (no tabs open).
  function renderEmptyStateControls() {
    const updateSetSelectEl   = document.getElementById('guss-empty-update-set');
    const stateEl             = document.getElementById('guss-empty-state-value');
    if (!updateSetSelectEl) return;

    // Populate the update-set <select> and pre-select the current update set
    function populateUpdateSetSelect(preferredUpdateSetId) {
      updateSetSelectEl.innerHTML = '';

      if (!availableUpdateSets.length) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'No update sets available';
        updateSetSelectEl.appendChild(option);
        updateSetSelectEl.disabled = true;
        selectedLandingUpdateSetId    = '';
        selectedLandingUpdateSetName  = '';
        selectedLandingUpdateSetState = '';
        if (stateEl) stateEl.textContent = 'Unknown';
        setMakeCurrentButtonVisibility();
        return;
      }

      updateSetSelectEl.disabled = false;
      availableUpdateSets.forEach(function(updateSet) {
        const option = document.createElement('option');
        option.value = updateSet.sysId;
        option.textContent = updateSet.name;
        updateSetSelectEl.appendChild(option);
      });

      // Keep preferred selection if it exists in the list
      let selectedId = preferredUpdateSetId;
      if (!selectedId || !availableUpdateSets.some(function(updateSet) { return updateSet.sysId === selectedId; })) {
        selectedId = availableUpdateSets[0].sysId;
      }
      updateSetSelectEl.value = selectedId;

      const selectedUpdateSet = availableUpdateSets.find(function(updateSet) { return updateSet.sysId === selectedId; }) || availableUpdateSets[0];
      selectedLandingUpdateSetId    = selectedUpdateSet.sysId;
      selectedLandingUpdateSetName  = selectedUpdateSet.name;
      selectedLandingUpdateSetState = selectedUpdateSet.state || 'Unknown';
      if (stateEl) stateEl.textContent = selectedLandingUpdateSetState || 'Unknown';
      setMakeCurrentButtonVisibility();
    }

    // Wire up the update-set select
    updateSetSelectEl.addEventListener('change', function() {
      const selectedUpdateSet = availableUpdateSets.find(function(updateSet) {
        return updateSet.sysId === updateSetSelectEl.value;
      });

      if (!selectedUpdateSet) return;

      selectedLandingUpdateSetId    = selectedUpdateSet.sysId;
      selectedLandingUpdateSetName  = selectedUpdateSet.name;
      selectedLandingUpdateSetState = selectedUpdateSet.state || 'Unknown';
      if (stateEl) stateEl.textContent = selectedLandingUpdateSetState || 'Unknown';
      setMakeCurrentButtonVisibility();
    });

    populateUpdateSetSelect(currentUpdateSetId);
    setMakeCurrentButtonVisibility();
  }

  // An artifact tab's iframe points at the classic record form. There's no
  // direct "record was saved" signal available, but a *second* load event on
  // that same iframe (its first load was just opening the form) means the
  // user navigated inside it - most commonly by saving, which redirects back
  // to itself or to the record list. Treat that as a cue to quietly refresh
  // the sidebar tree/search index in the background, without touching the
  // open tabs. This is a heuristic, not a precise "did it save" detector -
  // other in-form navigation (e.g. opening a related list) also triggers it,
  // which just means an occasional unnecessary refresh rather than stale data
  // silently going unnoticed.
  function watchArtifactIframeForSave(iframeEl, tab) {
    if (!iframeEl) return;
    let hasLoadedOnce = false;
    iframeEl.addEventListener('load', function() {
      if (!hasLoadedOnce) {
        hasLoadedOnce = true;
        return;
      }
      adoptSavedNewRecord(tab, iframeEl);
      loadTree();
    });
  }

  // A "new record" tab becomes a normal record tab once its form is saved
  // (the iframe then shows /<table>.do?sys_id=<real id>), so it is
  // deduplicated and remembered like any other open file.
  function adoptSavedNewRecord(tab, iframeEl) {
    if (!tab || String(tab.key).indexOf('new:') !== 0) return;
    let win = null;
    let loc = null;
    try {
      win = iframeEl.contentWindow;
      loc = win.location;
    }
    catch (e) {
      return;
    }
    const match = /^\/([a-zA-Z][a-zA-Z0-9_]{0,79})\.do$/.exec(loc.pathname || '');
    const sysId = new URLSearchParams(loc.search || '').get('sys_id') || '';
    if (!match || !/^[0-9a-fA-F]{32}$/.test(sysId)) return;
    const newKey = match[1] + ':' + sysId;
    if (openTabs.some(function(t) { return t.key === newKey; })) return;

    let name = '';
    try { name = String((win.g_form && win.g_form.getValue('name')) || '').trim(); } catch (e) { name = ''; }
    if (activeTabKey === tab.key) activeTabKey = newKey;
    tab.key = newKey;
    tab.url = buildRecordUrl(match[1], sysId);
    if (name) tab.label = name;
    renderTabs();
  }

  // ── Unsaved-changes marker ─────────────────────────────────────────────────
  // Record forms load same-origin, so each tab's g_form can be asked whether
  // it has unsaved edits. Polled, because GlideForm has no change event the
  // parent page can listen to.
  const DIRTY_POLL_MS = 1000;

  function isTabDirty(tab) {
    const iframe = tab.paneEl && tab.paneEl.querySelector('iframe.guss-iframe');
    if (!iframe) return false;
    try {
      const form = iframe.contentWindow && iframe.contentWindow.g_form;
      if (!form) return false;
      return form.modified === true;
    }
    catch (e) {
      return false;
    }
  }

  function refreshDirtyMarkers() {
    openTabs.forEach(function(tab) {
      const dirty = isTabDirty(tab);
      if (dirty === !!tab.dirty) return;
      tab.dirty = dirty;
      if (!tab.tabEl) return;
      tab.tabEl.classList.toggle('guss-tab-dirty', dirty);
      const closeEl = tab.tabEl.querySelector('.guss-tab-close');
      if (closeEl) closeEl.title = dirty ? 'Unsaved changes - close' : 'Close';
    });
  }

  // ── Remember open tabs ─────────────────────────────────────────────────────
  // Saved per update set in localStorage: only each tab's key and label plus
  // which tab is active. Record URLs are rebuilt from the key on restore, so
  // a stored value can never point an iframe anywhere unexpected.
  const OPEN_TABS_STORAGE_PREFIX = 'guss.openTabs.';
  const RECORD_TAB_KEY_PATTERN   = /^([a-zA-Z][a-zA-Z0-9_]{0,79}):([0-9a-fA-F]{32})$/;

  function parseRecordTabKey(key) {
    const match = RECORD_TAB_KEY_PATTERN.exec(String(key || ''));
    return match ? { tableName: match[1], targetSysId: match[2] } : null;
  }

  function openTabsStorageKey() {
    return currentUpdateSetId ? OPEN_TABS_STORAGE_PREFIX + currentUpdateSetId : '';
  }

  function persistTabs() {
    const storageKey = openTabsStorageKey();
    if (!tabsRestored || !storageKey) return;
    const saved = openTabs
      .filter(function(t) { return parseRecordTabKey(t.key); })
      .map(function(t) { return { key: t.key, label: t.label }; });
    try {
      if (saved.length) window.localStorage.setItem(storageKey, JSON.stringify({ tabs: saved, active: activeTabKey }));
      else window.localStorage.removeItem(storageKey);
    }
    catch (e) { /* optional */ }
  }

  function restoreTabs() {
    if (tabsRestored) return;
    tabsRestored = true;
    const storageKey = openTabsStorageKey();
    if (!storageKey) return;

    let saved = null;
    try { saved = JSON.parse(window.localStorage.getItem(storageKey) || 'null'); } catch (e) { saved = null; }
    if (!saved || !Array.isArray(saved.tabs)) return;

    saved.tabs.forEach(function(entry) {
      const target = parseRecordTabKey(entry && entry.key);
      if (!target || openTabs.length >= MAX_OPEN_TABS) return;
      if (openTabs.some(function(t) { return t.key === entry.key; })) return;
      openTabs.push({
        key: entry.key,
        label: String(entry.label || target.targetSysId).slice(0, 200),
        url: buildRecordUrl(target.tableName, target.targetSysId)
      });
    });
    if (!openTabs.length) return;
    if (openTabs.some(function(t) { return t.key === saved.active; })) activeTabKey = String(saved.active);
    renderTabs();
  }

  // ── Tab bar and viewer ──────────────────────────────────────────────────────
  // Renders the tab strip and the active tab's content (iframe or inline HTML).
  // Also handles the empty/loading state when no tabs are open.
  function renderTabs() {
    tabsEl.innerHTML = '';
    persistTabs();

    if (!openTabs.length) {
      tabsEl.style.display = 'none';
      if (workspaceEl) workspaceEl.style.gridTemplateRows = '1fr';

      // Show spinner while the initial data fetch is still running
      if (isLoadingEmptyState) {
        viewerEl.innerHTML = '<div class="guss-empty guss-loading-wrap"><div class="guss-loading"><div class="guss-spinner" aria-hidden="true"></div><div class="guss-loading-text">Loading update set workspace...</div></div></div>';
        return;
      }

      // Landing state: GUSS branding + update-set dropdown
      viewerEl.innerHTML =
        '<div class="guss-empty" style="display:flex; align-items:center; justify-content:center;">' +
          '<div class="guss-empty-intro">' +
            '<div class="guss-empty-title">GUSS</div>' +
            '<div class="guss-empty-subtitle">Global Update Set Studio</div>' +
            '<div class="guss-empty-divider"></div>' +
            '<div class="guss-empty-meta">' +
              '<div class="guss-empty-label" title="Only showing open global update sets">Update set:</div>' +
              '<div class="guss-empty-select-wrap">' +
                '<select id="guss-empty-update-set" class="guss-empty-select" aria-label="Choose update set"></select>' +
              '</div>' +
            '</div>' +
            '<div class="guss-empty-action-cell">' +
              '<button id="guss-empty-make-current" class="guss-empty-action" type="button">Make current set</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      renderEmptyStateControls();
      return;
    }

    tabsEl.style.display = 'flex';
    if (workspaceEl) workspaceEl.style.gridTemplateRows = '52px 1fr';

    // Build one tab element per open tab
    openTabs.forEach(function(tab) {
      const tabEl = document.createElement('div');
      tabEl.className = 'guss-tab' + (tab.key === activeTabKey ? ' active' : '') + (tab.dirty ? ' guss-tab-dirty' : '');
      tabEl.innerHTML =
        '<span class="guss-tab-label" title="' + esc(tab.label) + '">' + esc(tab.label) + '</span>' +
        '<span class="guss-tab-close" title="' + (tab.dirty ? 'Unsaved changes - close' : 'Close') + '">×</span>';
      tab.tabEl = tabEl;

      tabEl.addEventListener('click', function(event) {
        const closeClicked = event.target && event.target.classList && event.target.classList.contains('guss-tab-close');
        if (closeClicked) {
          event.stopPropagation();
          closeTab(tab.key);
          return;
        }
        activeTabKey = tab.key;
        renderTabs();
      });

      tabsEl.appendChild(tabEl);
    });

    // Ensure activeTabKey points at a real tab
    const active = openTabs.find(function(t) { return t.key === activeTabKey; }) || openTabs[0];
    activeTabKey = active.key;

    // Each tab keeps its own pane, so switching tabs only toggles visibility
    // instead of reloading the iframe. Drop anything else (e.g. the empty state).
    Array.prototype.slice.call(viewerEl.children).forEach(function(child) {
      if (!child.classList.contains('guss-tab-pane')) viewerEl.removeChild(child);
    });
    openTabs.forEach(function(tab) {
      if (!tab.paneEl) {
        tab.paneEl = buildTabPane(tab);
        viewerEl.appendChild(tab.paneEl);
      }
      tab.paneEl.style.display = tab.key === activeTabKey ? '' : 'none';
    });
  }

  // Build the content pane for a tab (iframe or inline HTML); created once per tab
  function buildTabPane(tab) {
    const paneEl = document.createElement('div');
    paneEl.className = 'guss-tab-pane';
    if (tab.url) {
      paneEl.innerHTML = '<iframe class="guss-iframe" src="' + esc(tab.url) + '"></iframe>';
      watchArtifactIframeForSave(paneEl.querySelector('iframe.guss-iframe'), tab);
    }
    else if (tab.html) {
      paneEl.innerHTML = tab.html;
    }
    else {
      paneEl.innerHTML =
        '<div class="guss-empty"><div class="guss-panel">' +
          '<div style="font-weight:600; margin-bottom:10px;">' + esc(tab.label) + '</div>' +
          '<pre class="guss-muted" style="white-space:pre-wrap; margin:0;">Unable to derive target table/sys_id from this update XML record.</pre>' +
        '</div></div>';
    }
    return paneEl;
  }

  // ── Tab management ──────────────────────────────────────────────────────────

  // Open (or switch to) a tab for an artifact file node
  function openArtifactTab(node) {
    const keyBase = node.tableName && node.targetSysId
      ? (node.tableName + ':' + node.targetSysId)
      : ('update_xml:' + node.updateXmlSysId);
    const existing = openTabs.find(function(t) { return t.key === keyBase; });
    if (!existing) {
      if (!canOpenAnotherTab()) return;
      openTabs.push({ key: keyBase, label: node.name, url: buildRecordUrl(node.tableName, node.targetSysId) });
    }

    activeTabKey = keyBase;
    renderTabs();
  }

  window.GUSS_OPEN_RECORD_TAB = function(record) {
    if (!record || !record.tableName || !record.targetSysId) return;
    openArtifactTab({
      tableName: String(record.tableName),
      targetSysId: String(record.targetSysId),
      name: String(record.name || record.label || record.targetSysId)
    });
  };

  // Close a tab by key; activate the most-recently-opened remaining tab
  function closeTab(tabKey) {
    const idx = openTabs.findIndex(function(t) { return t.key === tabKey; });
    if (idx < 0) return;
    refreshDirtyMarkers();
    if (openTabs[idx].dirty && !window.confirm('"' + openTabs[idx].label + '" has unsaved changes. Close it anyway?')) return;
    const closed = openTabs.splice(idx, 1)[0];
    if (closed.paneEl && closed.paneEl.parentNode) closed.paneEl.parentNode.removeChild(closed.paneEl);
    if (noticeEl.textContent === TAB_LIMIT_MESSAGE) setNotice('');
    if (activeTabKey === tabKey) {
      activeTabKey = openTabs.length ? openTabs[openTabs.length - 1].key : '';
    }
    renderTabs();
  }

  // ── Tree rendering ──────────────────────────────────────────────────────────

  // Recursively build a <li> element for a single tree node (folder or file)
  function renderNode(node, parentPath) {
    const li = document.createElement('li');
    li.className = 'guss-node';

    const row = document.createElement('div');
    row.className = 'guss-node-row';
    const path = parentPath ? (parentPath + '/' + node.name) : node.name;
    row.dataset.path = path;

    row.innerHTML =
      '<span class="guss-caret">' + (node.kind === 'folder' ? '▸' : '') + '</span>' +
      iconFor(node) +
      '<span class="guss-name" title="' + esc(node.name) + '">' + esc(node.name) + '</span>' +
      otherSetsBadge(node);
    if (node.kind === 'file' && node.updateXmlSysId && node.updateXmlSysId === selectedNodeKey) {
      row.classList.add('guss-selected');
    }

    li.appendChild(row);

    // Render child nodes inside a collapsible <ul>
    let childrenEl = null;

    if (node.children && node.children.length) {
      childrenEl = document.createElement('ul');
      childrenEl.className = 'guss-children';
      childrenEl.style.display = 'none';
      node.children.forEach(function(child) {
        childrenEl.appendChild(renderNode(child, path));
      });
      li.appendChild(childrenEl);
    }

    // Toggle open/closed state of a folder node
    function setFolderOpen(isOpen) {
      node.open = !!isOpen;
      if (node.kind === 'folder') {
        const caret = row.querySelector('.guss-caret');
        if (caret) caret.textContent = node.open ? '▾' : '▸';
      }

      if (childrenEl) childrenEl.style.display = node.open ? 'block' : 'none';
    }

    if (node.kind === 'folder') setFolderOpen(!!node.open);

    // Clicking a folder row expands/collapses it; clicking a file opens its record
    row.addEventListener('click', function(event) {
      event.stopPropagation();

      if (node.kind === 'folder') {
        setFolderOpen(!node.open);
        return;
      }

      clearSelected();
      row.classList.add('guss-selected');
      selectedNodeKey = node.updateXmlSysId || '';
      openArtifactTab(node);
    });

    return li;
  }

  // Warning badge for files that are also in other open update sets; folders
  // show how many of their files are affected.
  function otherSetsBadge(node) {
    if (node.kind === 'file' && node.otherSets && node.otherSets.length) {
      const names = node.otherSets.map(function(set) { return set.name; }).join(', ');
      return '<span class="guss-other-sets" title="' + esc('Also in other open update sets: ' + names) + '">⚠</span>';
    }
    if (node.kind === 'folder' && node.otherSetCount) {
      return '<span class="guss-other-sets" title="' + esc(node.otherSetCount + ' file(s) here are also in other open update sets') + '">⚠ ' + node.otherSetCount + '</span>';
    }
    return '';
  }

  // ── Files also captured in other update sets ───────────────────────────────
  // Looks up this set's sys_update_xml names in every other in-progress update
  // set. The same file in two open sets is a common way for one set to
  // silently overwrite the other when they are committed out of order.
  const OTHER_SETS_BATCH_SIZE  = 40;  // names per request, keeps URLs short
  const OTHER_SETS_PARALLEL    = 4;   // requests in flight at once

  async function loadOtherSetMatches(updateSetId, records) {
    const names = Array.from(new Set(records
      .map(function(rec) { return String(rec.name || '').trim(); })
      .filter(function(name) { return name && name.indexOf(',') < 0 && name.indexOf('^') < 0; })));
    const batches = [];
    for (let i = 0; i < names.length; i += OTHER_SETS_BATCH_SIZE) batches.push(names.slice(i, i + OTHER_SETS_BATCH_SIZE));

    const fields = encodeURIComponent('name,update_set,update_set.name');
    const rows = [];
    for (let i = 0; i < batches.length; i += OTHER_SETS_PARALLEL) {
      const group = await Promise.all(batches.slice(i, i + OTHER_SETS_PARALLEL).map(function(batch) {
        const query = encodeURIComponent('nameIN' + batch.join(',') + '^update_set!=' + updateSetId + '^update_set.state=in progress');
        const url = '/api/now/table/sys_update_xml?sysparm_display_value=false&sysparm_exclude_reference_link=true&sysparm_no_count=true&sysparm_limit=' + ROW_FETCH_LIMIT + '&sysparm_query=' + query + '&sysparm_fields=' + fields;
        return fetchJson(url).then(function(data) { return Array.isArray(data.result) ? data.result : []; });
      }));
      group.forEach(function(result) { Array.prototype.push.apply(rows, result); });
    }

    const matches = {};
    rows.forEach(function(row) {
      const name  = String(row.name || '');
      const setId = String(row.update_set || '');
      if (!name || !setId) return;
      const list = matches[name] || (matches[name] = []);
      if (!list.some(function(set) { return set.id === setId; })) {
        list.push({ id: setId, name: String(row['update_set.name'] || setId) });
      }
    });
    return matches;
  }

  // Attach lookup results to the tree; returns how many files are affected
  function applyOtherSetMatches(matches) {
    let total = 0;
    treeData.forEach(function(folder) {
      folder.otherSetCount = 0;
      (folder.children || []).forEach(function(file) {
        file.otherSets = matches[file.xmlName] || [];
        if (file.otherSets.length) folder.otherSetCount++;
      });
      total += folder.otherSetCount;
    });
    return total;
  }

  // Clear and re-render the entire sidebar tree from treeData
  function renderTree() {
    treeEl.innerHTML = '';
    if (!treeData.length) {
      const empty = document.createElement('li');
      empty.className = 'guss-node';
      empty.innerHTML = '<div class="guss-node-row"><span class="guss-name guss-muted">No artifacts found in current update set.</span></div>';
      treeEl.appendChild(empty);
      return;
    }

    treeData.forEach(function(node) {
      treeEl.appendChild(renderNode(node, ''));
    });
  }

  // ── Data fetching ───────────────────────────────────────────────────────────

  // Thin fetch wrapper that attaches the SN user token and parses JSON
  async function fetchJson(url) {
    const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
    if (window.GUSS_CONTEXT.userToken) headers['X-UserToken'] = window.GUSS_CONTEXT.userToken;
    const response = await fetch(url, { method: 'GET', headers: headers, credentials: 'same-origin' });
    if (!response.ok) {
      const text = await response.text();
      throw new Error('HTTP ' + response.status + ' while reading ' + url + ': ' + text);
    }
    return response.json();
  }

  // Parse and validate the JSON array stored in the sys_properties artifact config.
  // Falls back to DEFAULT_CREATE_ARTIFACTS if the value is missing or malformed.
  function normalizeCreateArtifacts(configValue) {
    if (!configValue) return DEFAULT_CREATE_ARTIFACTS.slice();

    let parsed;
    try {
      parsed = JSON.parse(configValue);
    } 
	catch (error) {
      return DEFAULT_CREATE_ARTIFACTS.slice();
    }

    if (!Array.isArray(parsed)) return DEFAULT_CREATE_ARTIFACTS.slice();

    const normalized = parsed
      .map(function(item) {
        if (!item || typeof item !== 'object') return null;
        const label     = String(item.label     || '').trim();
        const tableName = String(item.tableName || '').trim();
        const icon      = String(item.icon      || '').trim();
        if (!label || !tableName) return null;
        return { label: label, tableName: tableName, icon: icon || '📄' };
      })
      .filter(function(item) { return !!item; });

    return normalized.length ? normalized : DEFAULT_CREATE_ARTIFACTS.slice();
  }

  // Fetch the artifact menu config from sys_properties
  async function loadCreateArtifactsConfig() {
    const query  = encodeURIComponent('name=' + CREATE_ARTIFACTS_PROPERTY_NAME + '^ORDERBYDESCsys_updated_on');
    const fields = encodeURIComponent('value');
    const url = '/api/now/table/sys_properties?sysparm_display_value=false&sysparm_exclude_reference_link=true&sysparm_query=' + query + '&sysparm_fields=' + fields + '&sysparm_limit=1';

    try {
      const data    = await fetchJson(url);
      const records = Array.isArray(data.result) ? data.result : [];
      const rawValue = records.length ? String(records[0].value || '') : '';
      createArtifacts = normalizeCreateArtifacts(rawValue);
    } 
	catch (error) {
      createArtifacts = DEFAULT_CREATE_ARTIFACTS.slice();
    }

	window.GUSS_CREATE_ARTIFACTS = createArtifacts;
  }

  // Fetch name, state, and application for a single update set
  async function loadUpdateSetInfo(updateSetId) {
    const url = '/api/now/table/sys_update_set/' + encodeURIComponent(updateSetId) + '?sysparm_display_value=false&sysparm_exclude_reference_link=true&sysparm_fields=name,state,application';
    const data = await fetchJson(url);
    const result = data.result || {};
    const applicationRef  = String(result.application || '').trim();
    let applicationName   = applicationRef || 'Global';
    let applicationScope  = 'Unknown';

    // If the application field looks like a sys_id, resolve its display name
    function looksLikeSysId(value) {
      return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/.test(value) ||
             /^[0-9a-fA-F]{32}$/.test(value);
    }

    if (looksLikeSysId(applicationRef)) {
      try {
        const appUrl  = '/api/now/table/sys_scope/' + encodeURIComponent(applicationRef) + '?sysparm_display_value=false&sysparm_exclude_reference_link=true&sysparm_fields=name,scope';
        const appData = await fetchJson(appUrl);
        const appResult = appData.result || {};
        applicationName  = appResult.name  || applicationName;
        applicationScope = appResult.scope || applicationScope;
      } catch (error) {
        applicationName  = applicationName || 'Global';
        applicationScope = 'Unknown';
      }
    }

    return {
      applicationId: applicationRef,
      application:   applicationName,
      scope:         applicationScope,
      updateSetId:   updateSetId,
      name:          result.name  || updateSetId,
      state:         result.state || 'Unknown'
    };
  }

  // Fetch all global-scope applications from sys_scope

  // Row cap for the update-set and artifact list fetches below. There's no
  // pagination past this - a table with more rows than this silently comes
  // back truncated, so both callers report a `truncated` flag rather than
  // just handing back the raw array.
  const ROW_FETCH_LIMIT = 10000;

  // Fetch all update sets (every state) from sys_update_set
  async function loadUpdateSets() {
    const query  = encodeURIComponent('application=global^state=in progress^parent=NULL^base_update_set=NULL^ORDERBYname');
    const fields = encodeURIComponent('sys_id,name,state');
    const url = '/api/now/table/sys_update_set?sysparm_display_value=false&sysparm_exclude_reference_link=true&sysparm_no_count=true&sysparm_query=' + query + '&sysparm_fields=' + fields + '&sysparm_limit=' + ROW_FETCH_LIMIT;
    const data = await fetchJson(url);
    const rawRecords = Array.isArray(data.result) ? data.result : [];
    const updateSets = rawRecords
      .map(function(record) {
        return {
          sysId: String(record.sys_id || '').trim(),
          name:  String(record.name   || '').trim() || 'Unnamed Update Set',
          state: String(record.state  || '').trim() || 'Unknown'
        };
      })
      .filter(function(record) { return record.sysId; })
      .sort(function(a, b) { return a.name.localeCompare(b.name); });

    return { updateSets: updateSets, truncated: rawRecords.length >= ROW_FETCH_LIMIT };
  }

  // Fetch sys_update_xml records for a given update set. Records with
  // action=DELETE represent artifacts removed from the instance, so they are
  // excluded; a type whose updates are all deletions gets no folder at all.
  async function loadArtifacts(updateSetId) {
    const query  = encodeURIComponent('update_set=' + updateSetId + '^action!=DELETE^ORDERBYtype^ORDERBYtarget_name');
    const fields = encodeURIComponent('sys_id,type,target_name,name,action');
    const url = '/api/now/table/sys_update_xml?sysparm_display_value=true&sysparm_exclude_reference_link=true&sysparm_no_count=true&sysparm_limit=' + ROW_FETCH_LIMIT + '&sysparm_query=' + query + '&sysparm_fields=' + fields;
    const data = await fetchJson(url);
    const records = Array.isArray(data.result) ? data.result : [];

    return { records: records, truncated: records.length >= ROW_FETCH_LIMIT };
  }

  // ── Tree data model ─────────────────────────────────────────────────────────

  // Determine a human-readable label for an artifact: prefer target_name, then
  // strip the leading table prefix from the sys_update_xml name
  function normalizeLabel(record) {
    const target = String(record.target_name || '').trim();
    if (target) return target;
    const name = String(record.name || '').trim();
    if (!name) return String(record.sys_id || 'Unnamed Artifact');
    const segments = name.split('_');

    return segments.length > 1 ? segments.slice(1).join('_') : name;
  }

  // Flatten the folder-per-type tree into a single list of files for the
  // search dialog (guss_search_files), tagging each entry with its owning
  // folder's type name.
  function flattenSearchIndex(nodes) {
    const out = [];
    (nodes || []).forEach(function(node) {
      if (node.kind === 'file') {
        out.push({
          name: node.name,
          typeName: '',
          tableName: node.tableName,
          targetSysId: node.targetSysId,
          updateXmlSysId: node.updateXmlSysId
        });
        return;
      }

      if (node.kind === 'folder' && node.children) {
        node.children.forEach(function(child) {
          out.push({
            name: child.name,
            typeName: node.typeName || node.name,
            tableName: child.tableName,
            targetSysId: child.targetSysId,
            updateXmlSysId: child.updateXmlSysId
          });
        });
      }
    });
    return out;
  }

  // Group raw artifact records into a folder-per-type tree structure
  function buildTree(records) {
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

  // ── Main load orchestration ─────────────────────────────────────────────────
  // Fetches all data in parallel and rebuilds the tree and meta bar.
  // Called on initial load and whenever the user clicks Reload.
  async function loadTree() {
    const loadToken = ++treeLoadCounter;
    try {
      setNotice('');
      isLoadingEmptyState = true;
      if (!openTabs.length) renderTabs(); // Show spinner immediately

      await loadCreateArtifactsConfig();

      const updateSetId = String(window.GUSS_CONTEXT.updateSetId || '').trim();
      if (!updateSetId) {
        metaEl.textContent = 'No current update set selected.';
        currentUpdateSetId    = '';
        currentUpdateSetName  = '';
        currentUpdateSetState = '';
        availableUpdateSets   = [];
        treeData = [];
        window.GUSS_SEARCH_INDEX = [];
        window.GUSS_CURRENT_UPDATE_SET_ID = '';
        renderTree();
        isLoadingEmptyState = false;
        if (!openTabs.length) renderTabs();
        setNotice('Unable to resolve current update set.');
        return;
      }

      metaEl.textContent = 'Loading update set ' + updateSetId + '...';

      // Kick off all three fetches in parallel
      const loaded = await Promise.all([
        loadUpdateSetInfo(updateSetId),
        loadArtifacts(updateSetId),
        loadUpdateSets()
      ]);
      const updateSetInfo    = loaded[0];
      const artifactsResult  = loaded[1];
      const updateSetsResult = loaded[2];
      const artifacts        = artifactsResult.records;

      availableUpdateSets = updateSetsResult.updateSets;

      currentUpdateSetId    = updateSetInfo.updateSetId;
      currentUpdateSetName  = updateSetInfo.name;
      currentUpdateSetState = updateSetInfo.state;

      // Snapshot context so "Make current set" can detect divergence
      currentContextUpdateSetId = currentUpdateSetId;

      if (loadToken !== treeLoadCounter) return;

      // Keep folders open across reloads (every save in a tab reloads the tree)
      const openFolders = new Set(treeData.filter(function(n) { return n.open; }).map(function(n) { return n.typeName; }));
      treeData = buildTree(artifacts);
      treeData.forEach(function(n) { if (openFolders.has(n.typeName)) n.open = true; });
      window.GUSS_SEARCH_INDEX = flattenSearchIndex(treeData);
      window.GUSS_CURRENT_UPDATE_SET_ID = currentUpdateSetId;
      renderTree();

      metaEl.innerHTML =
        '<a class="guss-meta-link" href="' + esc(buildRecordUrl('sys_update_set', updateSetInfo.updateSetId)) + '" target="_blank" rel="noopener noreferrer">' + esc(updateSetInfo.name) + '</a>' +
        ' • ' + artifacts.length + ' artifact(s)';
      isLoadingEmptyState = false;
      restoreTabs();
      if (!openTabs.length) renderTabs();

      // Flag it when either fetch hit its row cap, since the tree/dropdown
      // then silently shows a partial list rather than everything that exists.
      const truncationNotices = [];
      if (artifactsResult.truncated) truncationNotices.push('this update set has ' + ROW_FETCH_LIMIT + '+ artifacts - the file list below may be incomplete');
      if (updateSetsResult.truncated) truncationNotices.push('there are ' + ROW_FETCH_LIMIT + '+ open update sets - the update set list may be incomplete');
      if (truncationNotices.length) setNotice('Note: ' + truncationNotices.join('; ') + '.');

      // Runs after the tree is shown; a failure here only skips the badges
      try {
        const matches = await loadOtherSetMatches(currentUpdateSetId, artifacts);
        if (loadToken !== treeLoadCounter) return;
        const affected = applyOtherSetMatches(matches);
        renderTree();
        if (affected) {
          metaEl.insertAdjacentHTML('beforeend',
            ' • <span class="guss-meta-warn" title="These files are also captured in other open update sets. Hover the ⚠ in the tree for details.">⚠ ' + affected + ' also in other sets</span>');
        }
      }
      catch (lookupError) {
        if (window.console) console.warn('GUSS: other update set lookup failed', lookupError);
      }

    } 
	catch (error) {
      currentUpdateSetId    = '';
      currentUpdateSetName  = '';
      currentUpdateSetState = '';
      availableUpdateSets   = [];
      treeData = [];
      window.GUSS_SEARCH_INDEX = [];
      window.GUSS_CURRENT_UPDATE_SET_ID = '';
      renderTree();
      metaEl.textContent = 'Failed to load update set artifacts';
      isLoadingEmptyState = false;
      if (!openTabs.length) renderTabs();
      setNotice('Failed to load artifacts. Check ACLs for sys_update_set and sys_update_xml.');
    }
  }

  // ── Event listeners and startup ─────────────────────────────────────────────

  function init() {
    if (!appEl || !treeEl || !metaEl || !noticeEl || !tabsEl || !viewerEl || !reloadBtn) return;

    if (reloadBtn) reloadBtn.addEventListener('click', loadTree);
    if (collapseBtn) collapseBtn.addEventListener('click', toggleSidebarCollapsed);
    setupSidebarResize();
    setupThemeToggle();
    renderTabs();
    loadTree();
    window.setInterval(refreshDirtyMarkers, DIRTY_POLL_MS);

    // Handle "Make Current Set" button click
    document.addEventListener('click', function(event) {
      if (event.target && event.target.id === 'guss-empty-make-current') {
        event.preventDefault();
        makeCurrentSet();
      }
    });
  }

  // Make the update set selected in the landing-page dropdown the current
  // set for this user (deliberately the dropdown's selection, not whatever
  // is loaded into the tree - that's the whole point of this action).
  function makeCurrentSet() {
    if (!selectedLandingUpdateSetId) {
      alert('No update set selected');
      return;
    }

    var sessionToken = window.GUSS_CONTEXT && window.GUSS_CONTEXT.userToken;
    if (!sessionToken) {
      alert('Unable to load the ServiceNow session token.');
      return;
    }

    var body = [
      'sysparm_processor=UpdateSetAjax',
      'sysparm_type=changeUpdateSet',
      'sysparm_value=' + encodeURIComponent(selectedLandingUpdateSetId),
      'sysparm_ck=' + encodeURIComponent(sessionToken)
    ].join('&');

    fetch('/xmlhttp.do', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-UserToken': sessionToken
      },
      body: body
    })
      .then(function(response) {
        if (!response.ok) {
          throw new Error('HTTP ' + response.status);
        }
        return response.text();
      })
      .then(function() {
        var nav = (window.parent && window.parent.g_navigation) || (window.top && window.top.g_navigation) || window.g_navigation;
        if (nav && typeof nav.reloadWindow === 'function') {
          nav.reloadWindow();
        } else {
          window.location.reload();
        }
      })
      .catch(function(error) {
        alert('Failed to set current update set: ' + error.message);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  }
  else {
    init();
  }
})();

// ── Dialogs ─────────────────────────────────────────────────────────────────
// The "+", folder and search buttons each open a UI page (guss_add_file,
// guss_open_file, guss_search_files) in one shared dialog, styled like the ECS
// exception request dialog. Each page loads once in its own frame and is
// reused. Pages talk to this script with postMessage ({ gussDialog: type }):
//   page -> GUSS: 'ready', 'resize' (height, used by auto-height dialogs),
//                 'close', 'openRecord' (tableName, targetSysId, name),
//                 'newRecord' (tableName, label)
//   GUSS -> page: 'show' (data, on 'ready' and on every later open), 'hide'
(function () {
  function byId(id) { return document.getElementById(id); }

  // File types for the Add and Open dialogs: the live list from
  // loadCreateArtifactsConfig(), or the property from the page context while
  // that is still loading.
  function artifactTypes() {
    var live = window.GUSS_CREATE_ARTIFACTS;
    var raw = Array.isArray(live) && live.length ? live : null;
    if (!raw) {
      try {
        raw = JSON.parse((window.GUSS_CONTEXT || {}).createArtifactsJson || '[]');
      }
      catch (e) {
        raw = [];
      }
    }
    if (!Array.isArray(raw)) return [];

    var seen = {};
    var types = [];
    raw.forEach(function(item) {
      if (!item || typeof item !== 'object') return;
      var label = String(item.label || '').trim();
      var tableName = String(item.tableName || '').trim();
      if (!label || !tableName || seen[label + '|' + tableName]) return;
      seen[label + '|' + tableName] = true;
      types.push({ label: label, tableName: tableName, icon: String(item.icon || '').trim() });
    });
    return types;
  }

  function sessionToken() {
    return (window.GUSS_CONTEXT || {}).userToken || window.g_ck || '';
  }

  var DIALOGS = {
    add: {
      button: 'guss-add-btn', page: 'guss_add_file.do', title: 'Add new file', width: 560, autoHeight: true,
      data: function() { return { items: artifactTypes() }; }
    },
    open: {
      button: 'guss-open-btn', page: 'guss_open_file.do', title: 'Open file', width: 560, autoHeight: false,
      data: function() { return { items: artifactTypes(), userToken: sessionToken() }; }
    },
    search: {
      button: 'guss-search-btn', page: 'guss_search_files.do', title: 'Search files', width: 680, autoHeight: false,
      data: function() {
        return {
          index: Array.isArray(window.GUSS_SEARCH_INDEX) ? window.GUSS_SEARCH_INDEX : [],
          updateSetId: window.GUSS_CURRENT_UPDATE_SET_ID || '',
          userToken: sessionToken()
        };
      }
    }
  };

  var frames = {};          // dialog key -> its iframe, created on first open
  var ready = {};           // dialog key -> its page has sent 'ready'
  var currentKey = '';      // dialog that is open, '' when closed
  var returnFocusEl = null;

  function post(key, message) {
    var frame = frames[key];
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(message, window.location.origin);
  }

  function showDialog(key) {
    var dialog = DIALOGS[key];
    var overlay = byId('guss-dialog-overlay');
    var body = byId('guss-dialog-body');
    var loading = byId('guss-dialog-loading');
    if (!dialog || !overlay || !body || !loading) return;
    if (currentKey) hideDialog();

    byId('guss-dialog').style.maxWidth = dialog.width + 'px';
    byId('guss-dialog-title').textContent = dialog.title;

    if (!frames[key]) {
      var frame = document.createElement('iframe');
      frame.className = 'guss-dialog-frame' + (dialog.autoHeight ? '' : ' guss-dialog-frame-fixed');
      frame.title = dialog.title;
      frame.src = dialog.page;
      body.insertBefore(frame, loading);
      frames[key] = frame;
    }
    Object.keys(frames).forEach(function(k) {
      frames[k].style.display = k === key ? 'block' : 'none';
    });
    loading.style.display = ready[key] ? 'none' : 'flex';

    currentKey = key;
    returnFocusEl = document.activeElement;
    overlay.style.display = 'flex';
    if (ready[key]) post(key, { gussDialog: 'show', data: dialog.data() });
  }

  function hideDialog() {
    var overlay = byId('guss-dialog-overlay');
    if (!overlay || !currentKey) return;
    post(currentKey, { gussDialog: 'hide' });
    currentKey = '';
    overlay.style.display = 'none';
    if (returnFocusEl && returnFocusEl.focus) returnFocusEl.focus();
    returnFocusEl = null;
  }

  function onMessage(event) {
    var data = event.data || {};
    if (event.origin !== window.location.origin || !data.gussDialog) return;
    var key = Object.keys(frames).filter(function(k) {
      return frames[k].contentWindow === event.source;
    })[0];
    if (!key) return;

    if (data.gussDialog === 'ready') {
      ready[key] = true;
      if (key !== currentKey) return;
      byId('guss-dialog-loading').style.display = 'none';
      post(key, { gussDialog: 'show', data: DIALOGS[key].data() });
    }
    else if (data.gussDialog === 'resize') {
      if (DIALOGS[key].autoHeight) frames[key].style.height = Math.max(120, Math.ceil(Number(data.height) || 0)) + 'px';
    }
    else if (key !== currentKey) {
      return;
    }
    else if (data.gussDialog === 'close') {
      hideDialog();
    }
    else if (data.gussDialog === 'openRecord') {
      hideDialog();
      if (typeof window.GUSS_OPEN_RECORD_TAB === 'function') {
        window.GUSS_OPEN_RECORD_TAB({
          tableName: String(data.tableName || ''),
          targetSysId: String(data.targetSysId || ''),
          name: String(data.name || '')
        });
      }
    }
    else if (data.gussDialog === 'newRecord') {
      hideDialog();
      if (data.tableName && typeof window.GUSS_OPEN_NEW_ARTIFACT_TAB === 'function') {
        window.GUSS_OPEN_NEW_ARTIFACT_TAB({ tableName: String(data.tableName), label: String(data.label || data.tableName) });
      }
    }
  }

  // No MutationObserver here: the buttons and dialog are static markup from
  // the page's HTML field, never destroyed/recreated by any other script on
  // this page, so a one-time bind is all that's ever needed.
  function init() {
    Object.keys(DIALOGS).forEach(function(key) {
      var button = byId(DIALOGS[key].button);
      if (!button) return;
      button.addEventListener('click', function(evt) {
        evt.preventDefault();
        evt.stopPropagation();
        showDialog(key);
      });
    });

    var overlay = byId('guss-dialog-overlay');
    var closeButton = byId('guss-dialog-close');
    if (closeButton) closeButton.addEventListener('click', hideDialog);
    if (overlay) {
      overlay.addEventListener('mousedown', function(evt) {
        if (evt.target === overlay) hideDialog();
      });
    }
    document.addEventListener('keydown', function(evt) {
      if (evt.key === 'Escape') hideDialog();
    });
    window.addEventListener('message', onMessage);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  }
  else {
    init();
  }
})();

