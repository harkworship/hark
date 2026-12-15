/**
 * What the operator has put into the Hark Builder so far: the words, the
 * slide count, the photos and the notes file. The bar above the grid and the
 * big composer in the empty view both read it, so a half-typed brief survives
 * the grid appearing and the view changing. It is kept in memory only. A
 * failed job leaves it alone, so Try again and a second Build keep the prompt.
 */
import { create } from "zustand"
import type { KitChoice } from "./plan"
import type { JobSpec } from "./run"

export interface DraftPhoto {
  /** The library item's id. */
  id: string
  /** The asset URL the webview shows it with. */
  src: string
  /** The file in the media library folder. */
  path: string
  name: string
}

export interface DraftNotes {
  /** A real path on this computer: picked, or a copy kept of a dropped file. */
  path: string
  /** The file name the operator knows it by. */
  name: string
}

/** The most photos one deck may use. The Hark Builder lists them as Y1, Y2, and so on. */
export const MAX_PHOTOS = 12

/** The slide counts the Slides menu offers besides Auto. */
export const SLIDE_COUNTS = [4, 6, 8, 10, 12, 16, 20] as const

export interface Draft {
  brief: string
  kit: KitChoice
  /** Null means Auto. */
  slides: number | null
  photos: DraftPhoto[]
  notes: DraftNotes | null
}

const EMPTY: Draft = { brief: "", kit: "auto", slides: null, photos: [], notes: null }

export const useDraft = create<Draft>(() => EMPTY)

export const draft = {
  setBrief: (brief: string) => useDraft.setState({ brief }),
  setKit: (kit: KitChoice) => useDraft.setState({ kit }),
  setSlides: (slides: number | null) => useDraft.setState({ slides }),
  setNotes: (notes: DraftNotes | null) => useDraft.setState({ notes }),
  removePhotos: () => useDraft.setState({ photos: [] }),
  /** Replace the photos with the ones picked, up to the limit. */
  setPhotos: (photos: DraftPhoto[]) => useDraft.setState({ photos: photos.slice(0, MAX_PHOTOS) }),
  clear: () => useDraft.setState(EMPTY),
}

/** Build can start: there is something to build from. */
export function canBuild(d: Draft): boolean {
  return d.brief.trim().length > 0 || d.notes !== null
}

/**
 * The job for this draft. `pictures` are the refs the photos were stored
 * under, in the same order as `d.photos`, with null where Hark couldn't keep
 * a photo. Those are left out.
 */
export function specFrom(d: Draft, refs: (string | null)[]): Extract<JobSpec, { kind: "builder" }> {
  const pictures = d.photos.flatMap((_p, i) => {
    const src = refs[i]
    return src ? [{ id: `Y${i + 1}`, src }] : []
  })
  return {
    kind: "builder",
    brief: d.brief,
    ...(d.kit === "auto" ? {} : { kit: d.kit }),
    ...(d.slides ? { slides: d.slides } : {}),
    pictures,
    ...(d.notes ? { notes: d.notes.path } : {}),
  }
}
