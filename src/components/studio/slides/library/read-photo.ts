import { notify } from "@/engine/notify"
import { pictureSize } from "@/lib/picture-size"
import type { MediaItem } from "@/types"

const NOTICE = "photo-read"

/** Another photo or video was picked, so the last one's notice has done its work. */
export const forgetUnreadable = () => notify.clear(NOTICE)

/** Say that a photo or video can't go on the slide, since its file can't be read. */
export function sayUnreadable(m: MediaItem) {
  notify.error(`Couldn't use ${m.name}`, {
    id: NOTICE,
    detail:
      "The file may be damaged or gone. Open it on this computer to check it, or add another copy.",
  })
}

/** The size of a photo about to go on a slide. One that can't be read is null, and the island says so. */
export async function readPhoto(m: MediaItem) {
  const size = await pictureSize(m.src)
  if (!size) sayUnreadable(m)
  return size
}
