// Paints the saved Light or Booth mode before the stylesheet and app load,
// so a Booth room never sees a flash of the grey canvas. It is a file and
// not inline because the CSP only allows scripts from 'self'.
try {
  document.documentElement.dataset.mode =
    localStorage.getItem("hark.mode") === "booth" ? "booth" : "light"
} catch {
  document.documentElement.dataset.mode = "light"
}
