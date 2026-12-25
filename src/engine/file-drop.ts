/** Whether a drag carries files, as one from the file manager does. */
function hasFiles(e: DragEvent): boolean {
  return e.dataTransfer?.types.includes("Files") ?? false
}

/** Whether the drop would only put words in a field that can be typed in. */
function fillsField(e: DragEvent): boolean {
  return !hasFiles(e) && e.target instanceof Element && e.target.matches(":read-write")
}

/**
 * Keep a drop on the wrong spot from replacing Hark. The main window takes
 * HTML5 drops (`dragDropEnabled` is off), so a file or a link nothing handles
 * would get the webview's own action and open in the window. Runs after the
 * page's handlers, which mark the drops they take with preventDefault. Words
 * and links can still be dropped in a field.
 */
export function startFileDropGuard(target: Window = window): () => void {
  const dragover = (e: DragEvent) => {
    if (e.defaultPrevented || fillsField(e)) return
    // Not a drop target, so say so, and the drop is not delivered.
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none"
  }
  const drop = (e: DragEvent) => {
    if (e.defaultPrevented || fillsField(e)) return
    e.preventDefault()
  }
  target.addEventListener("dragover", dragover)
  target.addEventListener("drop", drop)
  return () => {
    target.removeEventListener("dragover", dragover)
    target.removeEventListener("drop", drop)
  }
}
