/** Whether a drag carries files, as one from the file manager does. */
function hasFiles(e: DragEvent): boolean {
  return e.dataTransfer?.types.includes("Files") ?? false
}

/**
 * Keep a file dropped on the wrong spot from replacing Hark. The main window
 * takes HTML5 drops (`dragDropEnabled` is off), so a file nothing handles
 * would get the webview's own action and open in the window. Runs after the
 * page's handlers, which mark the drops they take with preventDefault. Text
 * drags carry no files, so they are left alone.
 */
export function startFileDropGuard(target: Window = window): () => void {
  const dragover = (e: DragEvent) => {
    if (e.defaultPrevented || !hasFiles(e)) return
    // Not a drop target, so say so, and the drop is not delivered.
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none"
  }
  const drop = (e: DragEvent) => {
    if (e.defaultPrevented || !hasFiles(e)) return
    e.preventDefault()
  }
  target.addEventListener("dragover", dragover)
  target.addEventListener("drop", drop)
  return () => {
    target.removeEventListener("dragover", dragover)
    target.removeEventListener("drop", drop)
  }
}
