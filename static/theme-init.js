(function () {
  try {
    var savedTheme = localStorage.getItem('mochi-theme');
    if (savedTheme !== 'light') {
      document.documentElement.classList.add('dark');
    }
    if (localStorage.getItem('mochi-workspace-panel') === 'closed') {
      document.documentElement.setAttribute('data-workspace-panel', 'closed');
    }
    if (localStorage.getItem('mochi-sidebar-collapsed') === 'true') {
      document.documentElement.setAttribute('data-sidebar-collapsed', 'true');
    }
  } catch (e) {
    /* ignore */
  }
})();
