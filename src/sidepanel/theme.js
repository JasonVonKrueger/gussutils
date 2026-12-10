export const themeKey = 'fileTreeTheme';

export function applyTheme(theme) {
  const active = theme === 'light' ? 'light' : 'dark';
  document.documentElement.classList.toggle('light', active === 'light');
  for (const button of document.querySelectorAll('#about-dialog [data-theme]')) {
    button.setAttribute('aria-pressed', String(button.dataset.theme === active));
  }
}

export async function watchTheme() {
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[themeKey]) return;
    changed = true;
    applyTheme(changes[themeKey].newValue);
  });
  const saved = await chrome.storage.local.get(themeKey).catch(() => ({}));
  if (!changed) applyTheme(saved[themeKey]);
}
