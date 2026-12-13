import { loadCurrentScope, loadTableLabel } from '../lib/api.js';
import { DEFAULT_FILE_TYPES, MAX_FILE_TYPES, readFileTypes, resetFileTypes, saveFileTypes } from '../lib/file-types.js';
import { isSafeTableName } from '../lib/urls.js';

// The "New file" dialog: pick a type and GUSS opens a blank form for it in a
// new tab. ServiceNow saves the record to the current update set. "Edit types"
// switches the dialog to editing the list, which is kept in chrome.storage.sync.
export function setupNewFile() {
  const trigger = document.querySelector('#new-file');
  const dialog = document.querySelector('#new-file-dialog');
  const scope = document.querySelector('#new-file-set');
  const warning = document.querySelector('#new-file-warning');
  const filterRow = document.querySelector('#new-file-filter-row');
  const filter = document.querySelector('#new-file-filter');
  const status = document.querySelector('#new-file-status');
  const list = document.querySelector('#new-file-types');
  const addForm = document.querySelector('#new-file-add');
  const tableInput = document.querySelector('#new-file-table');
  const labelInput = document.querySelector('#new-file-label');
  const resetButton = document.querySelector('#new-file-reset');
  const editButton = document.querySelector('#new-file-edit');
  let context;
  let types;
  let editing = false;
  let busy = false;

  const storage = () => chrome.storage.sync;

  function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function pickRow({ label, tableName }) {
    const row = element('button', '', 'row');
    row.type = 'button';
    row.append(element('span', label, 'label'), element('span', tableName, 'type-table'));
    row.addEventListener('click', () => void create(tableName));
    return row;
  }

  function control(text, label, onClick, disabled = false) {
    const button = element('button', text, 'mini');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.disabled = disabled || busy;
    button.addEventListener('click', onClick);
    return button;
  }

  function editRow(type, index) {
    const row = element('div', '', 'edit-row');
    const move = (offset) => () => {
      const next = types.slice();
      [next[index], next[index + offset]] = [next[index + offset], next[index]];
      void update(next);
    };
    row.append(
      element('span', type.label, 'label'),
      element('span', type.tableName, 'type-table'),
      control('↑', 'Move ' + type.label + ' up', move(-1), index === 0),
      control('↓', 'Move ' + type.label + ' down', move(1), index === types.length - 1),
      control('×', 'Remove ' + type.label, () => void update(types.filter((_, other) => other !== index)))
    );
    return row;
  }

  function render(message = '') {
    filterRow.hidden = editing;
    addForm.hidden = !editing;
    resetButton.hidden = !editing;
    editButton.textContent = editing ? 'Done' : 'Edit types';
    editButton.disabled = !types;
    if (!types) {
      list.replaceChildren();
      status.textContent = message || 'Loading file types…';
      return;
    }
    const terms = filter.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const shown = editing ? types : types.filter(({ label, tableName }) =>
      terms.every((term) => (label + ' ' + tableName).toLowerCase().includes(term)));
    list.replaceChildren(...shown.map((type, index) => {
      const item = element('li');
      item.append(editing ? editRow(type, index) : pickRow(type));
      return item;
    }));
    status.textContent = message || (
      !types.length ? (editing ? 'No types yet. Add a table below.' : 'No file types. Choose Edit types to add some.')
        : !shown.length ? 'No file types match.' : '');
  }

  async function update(next) {
    types = next;
    render();
    try {
      await saveFileTypes(storage(), next);
    } catch (error) {
      render('Could not save the list: ' + error.message);
    }
  }

  async function create(tableName) {
    if (busy || !context) return;
    const active = context;
    busy = true;
    try {
      await active.create(tableName);
      if (active === context) dialog.close();
    } catch (error) {
      if (active === context) status.textContent = error.message;
    } finally {
      busy = false;
    }
  }

  // Needs a label and a table that exists on this instance.
  async function add(event) {
    event.preventDefault();
    if (busy || !context || !types) return;
    const tableName = tableInput.value.trim();
    const label = labelInput.value.trim();
    if (!label) {
      labelInput.focus();
      return render('Enter a label, such as Widget.');
    }
    if (!isSafeTableName(tableName)) {
      tableInput.focus();
      return render('Enter a table name, such as sp_widget.');
    }
    if (types.some((type) => type.tableName === tableName)) return render(tableName + ' is already in the list.');
    if (types.length >= MAX_FILE_TYPES) return render('The list can hold up to ' + MAX_FILE_TYPES + ' types.');

    const active = context;
    busy = true;
    render('Checking ' + tableName + '…');
    let found;
    try {
      found = await loadTableLabel(active.request, tableName);
    } catch {
      found = undefined; // Unable to check, for example without read access to sys_db_object.
    } finally {
      busy = false;
    }
    if (active !== context || !dialog.open || !editing) return;
    if (found === null) return render('This instance has no table named ' + tableName + '.');
    tableInput.value = '';
    labelInput.value = '';
    await update([...types, { label, tableName }]);
    if (found === undefined) render('Added ' + tableName + ', but GUSS could not check that the table exists.');
    labelInput.focus();
  }

  // Checked on every open: the user can switch applications at any time.
  async function checkScope(active) {
    let message = '';
    let scoped = false;
    try {
      const current = await loadCurrentScope(active.request, active.userId);
      if (!current.global) {
        scoped = true;
        message = 'Your current application is ' + current.name + '. New records go to its update set, not ' +
          active.name + '. Switch to Global in ServiceNow first.';
      }
    } catch {
      message = 'GUSS could not confirm your current application. If it is not Global, new records ' +
        'will not be saved to ' + active.name + '.';
    }
    if (active !== context || !dialog.open) return;
    warning.textContent = message;
    warning.hidden = !message;
    scope.hidden = scoped;
  }

  async function open() {
    if (!context || dialog.open) return;
    const active = context;
    scope.textContent = 'Saved to ' + active.name + ' when you submit the form.';
    scope.hidden = false;
    warning.hidden = true;
    filter.value = '';
    editing = false;
    types = undefined;
    render();
    dialog.showModal();
    void checkScope(active);
    let loaded;
    let message = '';
    try {
      loaded = await readFileTypes(storage());
    } catch (error) {
      loaded = DEFAULT_FILE_TYPES.map((type) => ({ ...type }));
      message = 'Could not read your saved types, so the built-in list is shown: ' + error.message;
    }
    if (active !== context || !dialog.open) return;
    types = loaded;
    render(message);
  }

  filter.addEventListener('input', () => render());
  filter.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    list.querySelector('button')?.click();
  });
  addForm.addEventListener('submit', (event) => void add(event));
  editButton.addEventListener('click', () => {
    editing = !editing;
    render();
    (editing ? labelInput : filter).focus();
  });
  resetButton.addEventListener('click', async () => {
    try {
      types = await resetFileTypes(storage());
      render('Restored the built-in types.');
    } catch (error) {
      render('Could not reset the list: ' + error.message);
    }
  });

  return {
    open,
    setContext(next) {
      context = next;
      trigger.disabled = !next;
      if (!next && dialog.open) dialog.close();
    }
  };
}
