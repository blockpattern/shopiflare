// Admin colour theme: "auto" follows the device, or the person picks "light" or "dark" (remembered in this browser).
// Loaded as a plain script in <head> so the theme is set before the page paints (no flash of the wrong colours).
(function () {
  var KEY = "admin-theme";
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function read() {
    try { var v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : "auto"; } catch (e) { return "auto"; }
  }
  function apply(mode) {
    var dark = mode === "dark" || (mode === "auto" && media && media.matches);
    root.setAttribute("data-theme", dark ? "dark" : "light");
    root.setAttribute("data-theme-mode", mode);
  }
  var printed = null;
  window.addEventListener("beforeprint", function () { printed = root.getAttribute("data-theme"); root.setAttribute("data-theme", "light"); });
  window.addEventListener("afterprint", function () { if (printed) root.setAttribute("data-theme", printed); printed = null; });
  if (media && media.addEventListener) media.addEventListener("change", function () { if (read() === "auto") apply("auto"); });
  window.adminTheme = {
    mode: read,
    set: function (mode) {
      try { if (mode === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, mode); } catch (e) { /* private mode: the choice lasts until reload */ }
      apply(mode);
      window.dispatchEvent(new CustomEvent("admin:theme", { detail: mode }));
    },
  };
  apply(read());
})();
