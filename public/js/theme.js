(function () {
  const STORAGE_KEY = 'ptk_theme';

  function getPreferredTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage errors
    }
    return 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent('ptk-theme-changed', { detail: { theme } }));
  }

  // Apply immediately before paint
  applyTheme(getPreferredTheme());

  window.ptkTheme = {
    get: () => document.documentElement.getAttribute('data-theme') || 'light',
    toggle: () => {
      const next = window.ptkTheme.get() === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      return next;
    },
    bindToggleButton: (btn) => {
      if (!btn) return;
      function syncIcon() {
        const isDark = window.ptkTheme.get() === 'dark';
        btn.setAttribute('aria-label', isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode');
        btn.setAttribute('title', isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode');
        btn.innerHTML = isDark
          ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg><span>Light</span>'
          : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg><span>Dark</span>';
      }
      syncIcon();
      btn.addEventListener('click', () => {
        window.ptkTheme.toggle();
        syncIcon();
      });
      window.addEventListener('ptk-theme-changed', syncIcon);
    },
  };
})();
