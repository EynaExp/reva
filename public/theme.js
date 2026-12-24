// Apply the saved theme before the first paint without inline script privileges.
try {
  const theme = localStorage.getItem('reva_theme') || 'light';
  document.documentElement.classList.toggle('light', theme === 'light');
  document.documentElement.classList.toggle('dark', theme !== 'light');
} catch {
  // Storage can be unavailable in private or restricted browser contexts.
}
