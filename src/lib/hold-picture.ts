/**
 * Keep a clip's last picture up while the clip jumps back from its end.
 * WebKitGTK loads the clip again for that jump, and shows its very first
 * picture for up to a second. On a trimmed clip that is one the operator cut.
 */
export function holdPicture(v: HTMLVideoElement): void {
  const box = v.parentElement
  if (!box) return
  const still = document.createElement("canvas")
  still.width = v.videoWidth
  still.height = v.videoHeight
  still.getContext("2d")?.drawImage(v, 0, 0)
  still.className = v.className
  still.style.cssText = v.style.cssText
  Object.assign(still.style, { position: "absolute", inset: "0" })
  v.after(still)

  const drop = () => {
    for (const event of ["seeked", "timeupdate"]) v.removeEventListener(event, landed)
    v.removeEventListener("emptied", drop)
    left.disconnect()
    still.remove()
  }
  const landed = () => {
    if (!v.seeking) drop()
  }
  for (const event of ["seeked", "timeupdate"]) v.addEventListener(event, landed)
  // Another clip in this player, or in this place, must not start under the old picture.
  v.addEventListener("emptied", drop)
  const left = new MutationObserver(drop)
  left.observe(box, { childList: true })
}
