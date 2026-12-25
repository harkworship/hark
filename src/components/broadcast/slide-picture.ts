import type { Slide } from "@/types"
import { mediaUrl } from "@/lib/media-ref"
import { coveringPicture } from "@/lib/slide-frame"

/** The longest a slide waits for its picture, so a slow disk never holds up the room. */
export const PICTURE_WAIT_MS = 300

interface Picture {
  src: string
  /** Kept so the picture stays in memory while its slide is up. */
  img: HTMLImageElement
  /** The newest frame that asked for it. */
  frame: string
  state: "waiting" | "ready" | "broken"
  /** Puts up the newest frame that waits for it. */
  show?: () => void
}

/** The picture that fills a slide, whether set as its background or laid over it. */
function fillingPicture(slide: Slide): string {
  const { type, image } = slide.background
  return mediaUrl(type === "image" ? image?.src : coveringPicture(slide)?.src)
}

/**
 * Gets the picture that fills a slide ready before the slide goes up, so the
 * room sees one slide fade into the next and never a moment of black. Calls
 * `show` at once when there is nothing to wait for, and drops one that still
 * waits when something newer comes. `broken` hears of a picture that won't
 * load, once per frame: it is drawn by CSS, so the page never sees it fail.
 */
export function slidePictures(broken: (src: string) => void) {
  let picture: Picture | undefined
  let up = ""

  const load = (src: string, frame: string): Picture => {
    const mine: Picture = { src, img: new Image(), frame, state: "waiting" }
    const done = (state: Picture["state"]) => {
      clearTimeout(timer)
      mine.state = state
      const { show } = mine
      mine.show = undefined
      show?.()
    }
    const timer = setTimeout(() => done("ready"), PICTURE_WAIT_MS)
    mine.img.onload = () => {
      // Drawn from the file only when first painted, unless asked for now.
      const decoded = mine.img.decode?.() ?? Promise.resolve()
      void decoded.catch(() => {}).then(() => done("ready"))
    }
    mine.img.onerror = () => {
      done("broken")
      if (picture === mine && up === mine.frame) broken(src)
    }
    mine.img.src = src
    return mine
  }

  return (slide: Slide | null | undefined, frame: string, show: () => void) => {
    const src = slide ? fillingPicture(slide) : ""
    const fresh = frame !== up
    up = frame
    if (picture) picture.show = undefined
    if (!src) return show()
    if (picture?.src !== src || (picture.state === "broken" && fresh)) picture = load(src, frame)
    picture.frame = frame
    if (picture.state === "waiting") picture.show = show
    else show()
  }
}
