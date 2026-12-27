/** Reads the main colours of a background picture. */
import { mediaUrl } from "@/lib/media-ref"
import { pictureColours } from "@/lib/sound-colours"

const WIDTH = 16
const HEIGHT = 9

/** None when the picture won't load, or is from a site that doesn't let Hark read it. */
export async function readPictureColours(picture: string): Promise<string[]> {
  try {
    const url = mediaUrl(picture)
    const img = new Image()
    // WebKit won't read a canvas after it draws one of Hark's own files that didn't ask.
    if (/^(asset:|https?:\/\/asset\.localhost\/)/.test(url)) img.crossOrigin = "anonymous"
    img.src = url
    await img.decode()
    const canvas = document.createElement("canvas")
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const ctx = canvas.getContext("2d", { willReadFrequently: true })
    if (!ctx) return []
    ctx.drawImage(img, 0, 0, WIDTH, HEIGHT)
    return pictureColours(ctx.getImageData(0, 0, WIDTH, HEIGHT).data)
  } catch (e) {
    console.warn("[sound] a background picture could not be read", e)
    return []
  }
}
