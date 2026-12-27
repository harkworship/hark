/**
 * The logo: one item from the Library, kept in the settings by its id. Only
 * `toggleLogo` and `showNewLogo` change what the room sees.
 */
import { exists } from "@tauri-apps/plugin-fs"
import { outputSlides } from "@/lib/flatten-slide"
import { newLogo, type Logo, type LogoUp } from "@/lib/logo"
import { visibleSlides } from "@/lib/presentation-migrate"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useMediaStore } from "@/stores/media-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import type { MediaItem, Presentation } from "@/types"
import { notify } from "./notify"
import { UNDO_MS } from "./sermon-timer"

/** What can be the logo: a presentation, or a picture or video. */
export type LogoItem =
  | { deck: Presentation; media?: undefined }
  | { media: MediaItem; deck?: undefined }

export const idOf = (item: LogoItem) => (item.deck ?? item.media).id
export const nameOf = (item: LogoItem) => (item.deck ? item.deck.title : item.media.name)

/** The Library item a logo points at. Null when there is no logo, or its item has left the Library. */
export function logoItem(logo = useSettingsStore.getState().logo): LogoItem | null {
  if (!logo) return null
  if (logo.kind === "media") {
    const media = useMediaStore.getState().items.find((m) => m.id === logo.id)
    return media ? { media } : null
  }
  const deck = usePresentationStore.getState().items.find((d) => d.id === logo.id)
  return deck ? { deck } : null
}

/** Why an item can't be shown: its file is gone, or it is a deck with every slide hidden. */
export type LogoTrouble = "missing" | "empty"

const loads = (src: string) =>
  new Promise<boolean>((done) => {
    const picture = new Image()
    picture.onload = () => done(true)
    picture.onerror = () => done(false)
    picture.src = src
  })

/** What stops an item from being shown now, or null when nothing does. It looks at the disk. */
export async function logoTrouble({ deck, media }: LogoItem): Promise<LogoTrouble | null> {
  if (media) return (await exists(media.path).catch(() => false)) ? null : "missing"
  const first = visibleSlides(deck.slides)[0]
  if (!first) return "empty"
  // PowerPoint's slides are pictures in a folder that can go. Hark may only look for media files
  // by path, so it asks for the picture itself.
  const picture = deck.source?.kind === "pptx" ? first.background.image?.src : undefined
  return !picture || (await loads(picture)) ? null : "missing"
}

const NOTICE = "logo"

/** Keep this item as the logo. Picking the one in use again keeps how it plays. */
export function chooseLogo(item: LogoItem): void {
  const { logo, setLogo } = useSettingsStore.getState()
  notify.clear(NOTICE)
  if (logo?.id !== idOf(item)) setLogo(newLogo(item.deck ? "presentation" : "media", idOf(item)))
}

const undoTo = (was: Logo | null) => ({
  label: "Undo",
  run: () => useSettingsStore.getState().setLogo(was),
})

/** The same from a menu in the Library, where the island says what happened. */
export function setAsLogo(item: LogoItem): void {
  const was = useSettingsStore.getState().logo
  chooseLogo(item)
  notify.success(`${nameOf(item)} is now your logo`, {
    id: NOTICE,
    detail: "The room hasn't changed.",
    ms: UNDO_MS,
    action: undoTo(was),
  })
}

/** Stop using the logo. Its item stays in the Library. */
export function removeLogo(): void {
  const { logo, setLogo } = useSettingsStore.getState()
  const item = logoItem(logo)
  setLogo(null)
  notify.success("Logo removed", {
    id: NOTICE,
    detail: item ? `${nameOf(item)} is still in your Library.` : undefined,
    ms: UNDO_MS,
    action: undoTo(logo),
  })
}

/** The logo as the room gets it. */
export function logoToShow(logo: Logo, { deck, media }: LogoItem): LogoUp {
  const { id, slideSeconds, sound } = logo
  const up = { id, slideSeconds, sound, index: 0, slides: [], media: null }
  if (deck) {
    return { ...up, name: deck.title, slides: outputSlides(deck.slides, deck.master, deck.size) }
  }
  const { fit, volume, inPoint, outPoint, frame, kind, src, path, name } = media
  const plays = { fit, volume, inPoint, outPoint, frame, kind, src, path, name }
  // Its own id, so the same clip on screen from the schedule is never taken for this one.
  return {
    ...up,
    name,
    media: { ...plays, id: `logo:${media.id}`, loop: true, mute: !sound },
  }
}

const chooseIt = (label: string) => ({
  label,
  primary: true,
  run: () => useUiStore.getState().openLogo(),
})

function sayNotShown(item: LogoItem | null, trouble: LogoTrouble | null) {
  if (!item) {
    return notify.info("No logo chosen yet", {
      id: NOTICE,
      detail:
        "The room hasn't changed. Pick a picture, video or presentation, and it will show here next time.",
      action: chooseIt("Choose logo"),
    })
  }
  const empty = trouble === "empty"
  notify.warn(empty ? `${nameOf(item)} has no slides to show` : `Can't find ${nameOf(item)}`, {
    id: NOTICE,
    detail: empty
      ? "Every slide in your logo is hidden, or it has none yet. The room hasn't changed."
      : "Your logo was moved or deleted on this computer. The room hasn't changed.",
    action: chooseIt("Choose another"),
  })
}

/** A drive that is gone can take far longer than this to say so, and the operator is waiting. */
const LOOK_MS = 1500
let looking = false

/** Why the logo didn't go up. `late` is a press the screen or an earlier press overtook. */
type NotUp = "late" | { item: LogoItem | null; trouble: LogoTrouble | null }

/** Show the logo, unless its file is gone or the screen was given something else meanwhile. */
async function putUp(): Promise<NotUp | null> {
  if (looking) return "late"
  const { logo } = useSettingsStore.getState()
  const item = logoItem(logo)
  if (!logo || !item) return { item: null, trouble: null }
  const { programRev } = useBroadcastStore.getState()
  looking = true
  const tooLong = new Promise<"missing">((done) => setTimeout(done, LOOK_MS, "missing"))
  const trouble = await Promise.race([logoTrouble(item), tooLong])
  looking = false
  const now = useBroadcastStore.getState()
  if (now.programRev !== programRev) return "late"
  if (trouble) return { item, trouble }
  notify.clear(NOTICE)
  now.showLogo(logoToShow(logo, item))
  return null
}

async function show(): Promise<void> {
  const not = await putUp()
  if (not && not !== "late") sayNotShown(not.item, not.trouble)
}

/** The same from a phone or a pad. It answers in words, since nobody there sees the island. */
export async function showLogoFromAfar(): Promise<string | null> {
  const not = await putUp()
  if (!not) return null
  if (not === "late") return "The screen changed. Look at it, then try again."
  if (!not.item) return "No logo chosen yet. Choose one on the computer."
  return not.trouble === "empty"
    ? "Your logo has no slides to show. Choose another on the computer."
    : "Hark can't find your logo's file. Choose another on the computer."
}

/** The Logo button and its key: the logo over what is on screen, or that back again. */
export async function toggleLogo(): Promise<void> {
  const { logoUp, hideLogo } = useBroadcastStore.getState()
  return logoUp ? hideLogo() : show()
}

/** The Clear button and its key. Over a picture, which has no words, it offers the logo instead. */
export const pressClear = () => useBroadcastStore.getState().toggleClear(() => void toggleLogo())

/** Put the logo chosen now in place of the one that is up. */
export async function showNewLogo(): Promise<void> {
  if (useBroadcastStore.getState().logoUp) await show()
}

/** Whether the logo chosen now, or how it plays, is not what the room sees while a logo is up. */
export const logoWaits = (up: LogoUp | null, logo: Logo): boolean =>
  !!up &&
  (up.id !== logo.id ||
    (up.slides.length > 1 && up.slideSeconds !== logo.slideSeconds) ||
    (up.media?.kind === "video" && up.sound !== logo.sound))

/** Move a presentation's slides on while it is up as the logo. */
export function startLogoSlides(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let was: LogoUp | null = null
  const off = useBroadcastStore.subscribe(({ logoUp, nextLogoSlide }) => {
    if (logoUp === was) return
    was = logoUp
    clearTimeout(timer)
    if (logoUp && logoUp.slides.length > 1) {
      timer = setTimeout(nextLogoSlide, logoUp.slideSeconds * 1000)
    }
  })
  return () => {
    clearTimeout(timer)
    off()
  }
}

/** What the question before an item leaves the Library says when it is the logo. Else empty. */
export const logoGoes = (id: string) =>
  useSettingsStore.getState().logo?.id === id
    ? "It's your logo, so you'll have none to show until you choose another."
    : ""
