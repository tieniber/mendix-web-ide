// Light or dark (dark.css), set before the page draws: ?theme=light|dark on the address (the Studio
// Pro extension, kept for the tab's later pages), else the computer's setting, followed as it changes.
(() => {
  let theme = new URLSearchParams(location.search).get('theme');
  try {
    if (theme) sessionStorage.setItem('mxr-theme', theme);
    else theme = sessionStorage.getItem('mxr-theme');
  } catch { /* no storage: this page only */ }
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const set = () => { document.documentElement.dataset.theme = theme === 'light' || theme === 'dark' ? theme : dark.matches ? 'dark' : 'light'; };
  set();
  dark.addEventListener('change', set);
})();
