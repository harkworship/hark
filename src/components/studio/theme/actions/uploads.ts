/** Pictures and videos picked for a theme, and forgetting the ones not kept. */
import { notify } from "@/engine/notify"
import { pickThemeBackgroundVideo, pickThemeBackgroundImage } from "@/lib/theme-designer-files"
import { collectThemeImageUrls } from "@/lib/theme-images"
import { themeUi } from "../studio-ui"
import { stageImages, tileImages } from "../photo-caches"
import { readCache } from "./readability"
import { bs, draft } from "./edit"
import type { Background } from "./background"
import { sameBackdrop } from "./background"

/** The theme each pick still going on is for. A save can move it to a copy with a new id. */
const picks = new Set<{ theme: string | null }>()

/** A save gave the open theme a new id, or a failed one gave the old id back. */
export function followPicks(from: string | null, to: string | null) {
  for (const pick of picks) if (pick.theme === from) pick.theme = to
}

/**
 * The theme was left: for another one, for another kind of theme, or because
 * the editor closed. What was picked in it no longer lands by itself, even
 * when the same theme opens again. It can be on air, where each edit shows.
 */
export function dropPicks(): void {
  for (const pick of picks) pick.theme = "closed"
}

/**
 * Pick a file for the theme that is open. A long video takes a while to copy,
 * and by then another theme can be open, even the one on air. The file must
 * not land on that one, so it is held back and `late` says where it went.
 */
async function forOpenTheme(
  pick: () => Promise<string | null>,
  late: { title: string; detail: string },
): Promise<string | null> {
  const going = { theme: bs().editingThemeId }
  picks.add(going)
  const src = await pick().finally(() => picks.delete(going))
  if (!src || bs().editingThemeId === going.theme) return src
  notify.info(late.title, { id: "background-pick", detail: late.detail })
  return null
}

/** The uploads still going on, oldest first, each with the files older ones put up meanwhile. */
const uploading: { landed: string[] }[] = []

/** Take an upload that ended out of the list, and return the ones asked for after it. */
function endUpload(going: (typeof uploading)[number]) {
  const at = uploading.indexOf(going)
  uploading.splice(at, 1)
  return uploading.slice(at)
}

/** The photo or video a background shows. */
function fileOf(b: Background | undefined): string | undefined {
  return b?.type === "video" ? b.video?.path : b?.type === "image" ? b.image?.url : undefined
}

/**
 * Pick a file for the background, and keep it in this session's uploads,
 * whichever theme is open by then. A background chosen while it copied is
 * newer, and can be on air, so it stays. A file asked for before this one and
 * ready first is older, so it gives way.
 */
async function pickUpload(kind: "image" | "video"): Promise<string | null> {
  const title = `Your ${kind === "video" ? "video" : "photo"} is ready`
  const before = draft()?.background
  const going = { landed: [] as string[] }
  uploading.push(going)
  let newer: typeof uploading = []
  const src = await forOpenTheme(
    async () => {
      const src = await (kind === "video" ? pickThemeBackgroundVideo : pickThemeBackgroundImage)()
      if (src) {
        const { uploads } = themeUi.get()
        themeUi.set({ uploads: [{ kind, src }, ...uploads].slice(0, 24) })
      }
      return src
    },
    {
      title,
      detail:
        "You left the theme before it was. Find it in Background, under Your photos and videos.",
    },
  ).finally(() => (newer = endUpload(going)))
  if (!src) return null
  const now = draft()?.background
  if (sameBackdrop(before, now) || going.landed.includes(fileOf(now) ?? "")) {
    for (const upload of newer) upload.landed.push(src)
    return src
  }
  notify.info(title, {
    id: "background-pick",
    detail:
      "You chose another background since. Find this one in Background, under Your photos and videos.",
  })
  return null
}

/** Pick a photo from disk for the open theme. */
export const pickPhoto = () => pickUpload("image")

/** Pick a video from disk for the open theme, and copy it into Hark. */
export const pickVideo = () => pickUpload("video")

/** Pick a logo from disk for the open theme. */
export function pickLogo(): Promise<string | null> {
  return forOpenTheme(pickThemeBackgroundImage, {
    title: "The logo wasn't added",
    detail: "You left the theme before it was ready. Open the theme and add the logo again.",
  })
}

/**
 * The Studio closed, so its photos go: the ones its canvases loaded, those in
 * the undo steps, and uploads no saved theme uses. Each is a whole file. An
 * uploaded video is only a path, so it stays on offer.
 */
export function releasePhotos(): void {
  for (const photos of [stageImages, tileImages, readCache]) photos.clear()
  const saved = new Set(bs().themes.flatMap((t) => collectThemeImageUrls(t)))
  const { uploads } = themeUi.get()
  themeUi.set({
    past: [],
    future: [],
    uploads: uploads.filter((u) => u.kind === "video" || saved.has(u.src)),
  })
}
