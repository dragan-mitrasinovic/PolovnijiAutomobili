// Applies the saved or system theme before first paint, so the page never flashes the wrong theme.
// External file rather than inline, so a strict CSP never has to allow inline scripts. Keep in sync with web/src/lib/theme.ts.
(function () {
  var pref = null;
  try {
    pref = localStorage.getItem('polovnijiautomobili.theme');
  } catch (e) {}
  var dark = pref === 'dark' || (pref !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0f1222' : '#f3f4f9');
})();
