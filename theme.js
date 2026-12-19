/* task-picker — early theme bootstrap (light / VS Code-like dark / navy). */
(function () {
  'use strict';

  const KEY = 'tp.theme.v1';
  const THEMES = ['light', 'dark', 'navy'];
  const LABELS = { light: 'Açık', dark: 'Koyu', navy: 'Koyu lacivert' };

  function stored() {
    try {
      const value = localStorage.getItem(KEY);
      return THEMES.includes(value) ? value : '';
    } catch (_) {
      return '';
    }
  }

  function initial() {
    return stored() || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }

  function current() {
    const t = document.documentElement.dataset.theme;
    return THEMES.includes(t) ? t : 'light';
  }

  function apply(theme) {
    document.documentElement.dataset.theme = THEMES.includes(theme) ? theme : 'light';
  }

  function set(theme) {
    apply(theme);
    try { localStorage.setItem(KEY, THEMES.includes(theme) ? theme : 'light'); } catch (_) {}
  }

  function next() {
    const idx = THEMES.indexOf(current());
    return THEMES[(idx + 1) % THEMES.length];
  }

  function updateButton() {
    const btn = document.getElementById('themeBtn');
    if (!btn) return;
    const cur = current();
    const nxt = next();
    const label = `Tema: ${LABELS[cur]} — tıkla: ${LABELS[nxt]}`;
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  apply(initial());

  window.TaskPickerTheme = { THEMES, LABELS, get: current, set, next, updateButton };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', updateButton);
  } else {
    updateButton();
  }
})();
