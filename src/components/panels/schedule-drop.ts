/**
 * What is let go over the schedule: something from the Library, which goes last,
 * or a row on its way up or down, with a line where it will land.
 */
import { useRef, useState, type DragEvent } from "react"
import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { dragged } from "@/lib/dragged"
import { addDeck, addMedia, sayAdded } from "@/search/actions"
import { usePresentationStore } from "@/stores/presentation-store"
import { useScheduleStore } from "@/stores/schedule-store"
import type { Song } from "@/types"

/** Add a song dragged from the library, which gives only its hymnal and id. */
async function addDroppedSong(hymnal: string, id: number) {
  let why = "It isn't in the library any more."
  try {
    const song = await invoke<Song | null>("get_song", { hymnal, id })
    if (song) {
      const { items, addSong } = useScheduleStore.getState()
      addSong(song)
      return sayAdded(song.title, items.length)
    }
  } catch (e) {
    why = String(e)
  }
  notify.error("Couldn't add that song", { id: "song-load", detail: why })
}

/** Files go through the Library, which keeps its own copy of them. */
function refuseFiles(files: File[]) {
  const one = files.length === 1
  notify.error(`Hark can't add ${one ? files[0]!.name : `${files.length} files`} to the schedule`, {
    id: "schedule-files",
    detail: `${one ? "" : `${files.map((f) => f.name).join(", ")}. `}Drop pictures and videos on Media in the Library, and .pptx or .harkpres decks on Slides. Then add them from there.`,
  })
}

/**
 * The gap between rows a dragged row would go into, where 0 is above the first.
 * Over another row it takes that row's place, so on the way down it goes past it.
 * Null where it would not move.
 */
function gapUnder(e: DragEvent, id: string | null): number | null {
  const from = useScheduleStore.getState().items.findIndex((i) => i.id === id)
  if (from < 0) return null
  const over = (e.target as Element).closest<HTMLElement>("[data-schedule-idx]")
  const on = Number(over?.dataset.scheduleIdx)
  const rows = () => [...e.currentTarget.querySelectorAll("[data-schedule-idx]")]
  const gap = over
    ? on + (on > from ? 1 : 0)
    : rows().filter((row) => row.getBoundingClientRect().bottom < e.clientY).length
  return gap === from || gap === from + 1 ? null : gap
}

function addDropped(e: DragEvent) {
  const what = dragged(e)
  if (!what) {
    const files = Array.from(e.dataTransfer.files ?? [])
    if (files.length === 0) return
    e.preventDefault()
    return refuseFiles(files)
  }
  e.preventDefault()
  if (what.kind === "row") {
    const { items, moveItem } = useScheduleStore.getState()
    const gap = gapUnder(e, what.id)
    if (gap === null) return
    // On the way down, the rows it passes close up behind it.
    moveItem(what.id, items.findIndex((i) => i.id === what.id) < gap ? gap - 1 : gap)
  }
  if (what.kind === "media") addMedia(what.media)
  // The library list only has a summary, so the full song is fetched.
  if (what.kind === "song") void addDroppedSong(what.hymnal, what.id)
  if (what.kind === "presentation") {
    const deck = usePresentationStore.getState().items.find((i) => i.id === what.id)
    if (deck) addDeck(deck)
  }
}

/** The gap the landing line is in, or null, and what the list needs to keep it. */
export function useScheduleDrop() {
  const [gap, setGap] = useState<number | null>(null)
  // A drag only says what it carries once it is let go, so the row is kept here for the line.
  const moving = useRef<string | null>(null)
  const end = () => {
    moving.current = null
    setGap(null)
  }
  const handlers = {
    onDragStart: (e: DragEvent) => {
      moving.current = (e.target as Element).closest<HTMLElement>("[data-row]")?.dataset.row ?? null
    },
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      setGap(gapUnder(e, moving.current))
    },
    // WebKit doesn't say what the pointer went to, so this looks where it is.
    onDragLeave: (e: DragEvent) => {
      const box = e.currentTarget.getBoundingClientRect()
      const inside =
        e.clientX > box.left &&
        e.clientX < box.right &&
        e.clientY > box.top &&
        e.clientY < box.bottom
      if (!inside) setGap(null)
    },
    onDragEnd: end,
    onDrop: (e: DragEvent) => {
      end()
      addDropped(e)
    },
  }
  return { gap, handlers }
}
