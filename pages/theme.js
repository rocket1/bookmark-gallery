"use strict";

// Runs in <head>, before the page paints: applies the saved color theme and text size from
// localStorage mirrors (storage.local is async and would arrive too late).
// bookmarks.js owns the settings (prefs.theme, prefs.fontSize) and keeps these mirrors in sync.
try {
  const theme = localStorage.getItem("bmgallery::theme");
  if (theme) document.documentElement.dataset.theme = theme;
  const fontSize = localStorage.getItem("bmgallery::fontSize");
  if (fontSize) document.documentElement.dataset.fontSize = fontSize;
} catch (e) {
  // No localStorage: the default theme shows until prefs load.
}
