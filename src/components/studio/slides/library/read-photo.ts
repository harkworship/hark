import { notify } from "@/engine/notify"
import { pictureSize } from "@/lib/picture-size"
import type { MediaItem } from "@/types"

/** The size of a photo about to go on a slide. One that can't be read is null, and the island says so. */
export async function readPhoto(m: MediaItem) {
  const size = await pictureSize(m.src)
  if (!size)
    notify.error(`Couldn't use ${m.name}`, {
      id: "photo-read",
      detail:
        "The file may be damaged or gone. Open it on this computer to check it, or add another copy.",
    })
  return size
}
