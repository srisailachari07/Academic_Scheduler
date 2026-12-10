// Loaded in <head> so the right theme is applied before the page paints (no white flash in dark mode).
(function () {
  var t = null;
  try { t = localStorage.getItem('unisched_theme'); } catch (e) { /* storage blocked */ }
  if (t !== 'light' && t !== 'dark') t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  try { if (localStorage.getItem('unisched_sidebar') === 'collapsed') document.documentElement.classList.add('pre-collapsed'); } catch (e) { /* ignore */ }
})();
