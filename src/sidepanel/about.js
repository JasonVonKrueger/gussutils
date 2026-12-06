document.querySelector('#about-version').textContent = 'Version ' + chrome.runtime.getManifest().version;
document.querySelector('#close-about').addEventListener('click', () => window.close());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});
