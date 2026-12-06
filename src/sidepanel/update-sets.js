const search = document.querySelector('#search');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const results = document.querySelector('#results');
const params = new URLSearchParams(location.search);
const tabId = Number(params.get('tabId'));
const origin = params.get('origin');
let listing;
let changing = false;

async function request(type, fields) {
  const response = await chrome.runtime.sendMessage({ type, tabId, origin, ...fields });
  if (response?.error) throw new Error(response.error);
  if (!response) throw new Error('GUSS did not respond.');
  return response.data;
}

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

function render() {
  if (!listing) return;
  const term = search.value.trim().toLowerCase();
  const matches = listing.updateSets.filter((set) => set.name.toLowerCase().includes(term));
  status.textContent = matches.length
    ? matches.length + (matches.length === 1 ? ' matching update set' : ' matching update sets')
    : 'No matching Global update sets.';
  if (listing.truncated) status.append(' Results may be incomplete.');
  results.replaceChildren();

  const rows = document.createDocumentFragment();
  for (const set of matches) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const name = document.createElement('span');
    const action = document.createElement('span');
    name.textContent = set.name;
    action.textContent = 'Make current';
    button.type = 'button';
    button.className = 'row';
    button.append(name, action);
    button.addEventListener('click', async () => {
      if (changing) return;
      changing = true;
      showError('');
      action.textContent = 'Changing…';
      try {
        await request('guss:change-update-set', { updateSetId: set.sysId });
        window.close();
      } catch (failure) {
        showError(failure.message);
      } finally {
        changing = false;
        action.textContent = 'Make current';
      }
    });
    item.append(button);
    rows.append(item);
  }
  results.append(rows);
}

search.addEventListener('input', render);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});

status.textContent = 'Loading update sets…';
try {
  listing = await request('guss:list-update-sets');
  render();
} catch (failure) {
  status.textContent = '';
  showError(failure.message);
}
