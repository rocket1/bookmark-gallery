"use strict";

// Runs in <head>, before the page paints: applies the saved color theme from a
// localStorage mirror (storage.local is async and would arrive too late).
// bookmarks.js owns the setting (prefs.theme) and keeps this mirror in sync.
try {
  const theme = localStorage.getItem("bmgallery::theme");
  if (theme) document.documentElement.dataset.theme = theme;
} catch (e) {
  // No localStorage: the default theme shows until prefs load.
}
