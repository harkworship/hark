import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import { putNewWords, useScheduleStore } from "@/stores/schedule-store"
import { closeSong, readSibling, songActions } from "@/search/songs"
import { numberHymnalOn } from "@/lib/hymnal-visibility"
import { forgetSongs } from "@/search/data"
import type { HymnalInfo, Song } from "@/types"

interface ImportResult {
  slug: string
  name: string
  imported: number
  skipped: number
  errors: string[]
}

/** The hymnal the operator chose to replace, or null to keep both of the same name. */
type SameName = { replace: string | null }

/** What an import answers. With `same`, nothing is written until the operator chooses. */
type Imported = ImportResult | { same: HymnalInfo; imported: number; skipped: number }

/** A hymnal imported before that the file could take the place of. */
export interface Replacement {
  hymnal: HymnalInfo
  /** How many songs the file has, and how many more in it can't be read. */
  imported: number
  skipped: number
  replace: () => Promise<void>
  keepBoth: () => Promise<void>
}

export const songs = (n: number) => `${n} ${n === 1 ? "song" : "songs"}`

/** Say how an import went. `kept` counts the songs in the schedule the file doesn't have. */
function sayImported(title: string, { skipped, errors }: ImportResult, note?: string, kept = 0) {
  const msg = skipped > 0 ? `${title}, ${skipped} skipped` : title
  // One notice: a second would replace the first at once. When songs were
  // skipped it is a warning that quotes the first reason. The list stops at
  // twenty, so the count comes from `skipped`.
  const [first] = errors
  const more = skipped - 1
  const why = first !== undefined && more > 0 ? `${first} (+${more} more)` : first
  const detail = [note, why].filter(Boolean).join(" ") || undefined
  const say = first !== undefined || kept > 0 ? notify.warn : notify.success
  say(msg, detail === undefined ? undefined : { detail })
}

/** Say how an import went, then browse the new hymnal. */
async function afterImport(result: ImportResult) {
  sayImported(`Imported ${songs(result.imported)} into "${result.name}"`, result)
  // The finder reads the songs again.
  forgetSongs()
  // Select the new hymnal and browse it with an empty query so the song
  // list shows it right away.
  await songActions.loadHymnals(result.slug)
  await songActions.search("")
}

/** Give the songs chosen from a hymnal its new words, then browse it and say what changed. */
async function afterReplace(result: ImportResult, old: HymnalInfo) {
  forgetSongs()
  await songActions.loadHymnals(result.slug)
  const { selectedSong, familySibling } = useSongStore.getState()
  if ([selectedSong, familySibling].some((song) => song?.hymnalSlug === old.slug)) closeSong()
  const { changed, kept } = await renewChosen(old)
  await songActions.search("")
  const note =
    kept > 0
      ? `Hark didn't find ${songs(kept)} from the schedule in the new file. ${kept === 1 ? "It keeps its" : "They keep their"} old words.`
      : changed > 0
        ? "Songs in the schedule have the new words."
        : undefined
  const title = `Replaced "${result.name}". It has ${songs(result.imported)} now`
  sayImported(title, result, note, kept)
}

/**
 * Read the songs in the schedule and Preview that use a replaced hymnal
 * again, for either language. Counts the rows that have the new words, and
 * those that keep the old ones because their song wasn't found.
 */
async function renewChosen(old: HymnalInfo): Promise<{ changed: number; kept: number }> {
  const { items, cuedItem } = useScheduleStore.getState()
  const chosen = new Map([...(cuedItem ? [cuedItem] : []), ...items].map((i) => [i.id, i]))
  const read = new Map<string, { song: Song; sibling: Song | null }>()
  let missed = 0
  await Promise.all(
    [...chosen.values()].map(async (item) => {
      if (item.kind !== "song") return
      const hymnal = item.hymnalSlug ?? "sda"
      if (hymnal !== old.slug && item.pairedLabel !== old.name) return
      const song = await invoke<Song | null>("get_song", { hymnal, id: item.songId }).catch(
        () => null,
      )
      const sibling = (song && item.displayMode && (await readSibling(hymnal, song))) || null
      if (song && (sibling || !item.displayMode)) read.set(item.id, { song, sibling })
      else if (items.includes(item)) missed++
    }),
  )
  putNewWords(read)
  return { changed: items.filter((i) => read.has(i.id)).length, kept: missed }
}

/**
 * Import a file. Null once it's in. When the operator imported a hymnal of
 * that name before, it comes back to ask about instead.
 */
async function importFile(
  send: (choice?: SameName) => Promise<Imported>,
): Promise<Replacement | null> {
  const answer = await send()
  if (!("same" in answer)) {
    await afterImport(answer)
    return null
  }
  const { same: hymnal, imported, skipped } = answer
  const choose = async (choice: SameName) => (await send(choice)) as ImportResult
  return {
    hymnal,
    imported,
    skipped,
    replace: async () => afterReplace(await choose({ replace: hymnal.slug }), hymnal),
    keepBoth: async () => afterImport(await choose({ replace: null })),
  }
}

export function importOpenLyrics(path: string, name: string) {
  return importFile((choice) => invoke<Imported>("import_openlyrics", { path, name, choice }))
}

/** Import Hark's own JSON, or a folder of text files, which needs a name. */
export function importHarkHymnal(path: string, name?: string) {
  return importFile((choice) => invoke<Imported>("import_hark_hymnal", { path, name, choice }))
}

export async function renameHymnal(slug: string, name: string) {
  await invoke("rename_hymnal", { slug, name })
  forgetSongs()
  notify.success(`Renamed to "${name}"`)
  await songActions.loadHymnals()
  // With all hymnals chosen, the rows name the hymnal each song is from.
  await songActions.refresh()
}

export async function deleteHymnal(slug: string, name: string) {
  const wasSelected = useSongStore.getState().selectedHymnal === slug
  await invoke("delete_hymnal", { slug })
  forgetSongs()
  notify.success(`Deleted "${name}"`)
  // A deleted hymnal is no longer off.
  const settings = useSettingsStore.getState()
  if (settings.hymnalsOff.includes(slug)) {
    await settings.setHymnalsOff(settings.hymnalsOff.filter((s) => s !== slug))
  }
  // Loading moves the selection off a deleted hymnal. Browse the new one with
  // an empty query. With all of them chosen, its songs leave the list.
  await songActions.loadHymnals()
  await (wasSelected ? songActions.search("") : songActions.refresh())
}

/**
 * Off hymnals leave song lists, searches and detection at once. Things
 * already chosen (schedule, Preview, On screen) keep working.
 */
export function switchHymnal(slug: string, on: boolean) {
  const settings = useSettingsStore.getState()
  const { hymnalsOff: before, numberHymnal: preferred } = settings
  const after = on ? before.filter((s) => s !== slug) : [...before, slug]
  const list = useSongStore.getState().hymnals
  const nameOf = (s: string) => list.find((h) => h.slug === s)?.name ?? s

  void settings.setHymnalsOff(after).then(
    () => {
      forgetSongs()
      const from = numberHymnalOn(list, preferred, before)
      const to = numberHymnalOn(list, preferred, after)
      if (to === null) {
        notify.info("Every hymnal is off", {
          detail: "Hark won't hear hymn numbers or titles. Turn a hymnal on to search its songs.",
        })
      } else if (to !== from) {
        notify.info(
          to === preferred
            ? `Hymn numbers go to ${nameOf(to)} again`
            : `Hymn numbers now go to ${nameOf(to)}`,
          from !== null && to !== preferred
            ? { detail: `${nameOf(from)} is turned off.` }
            : undefined,
        )
      }
      // Move the song list off a hymnal that just went, then search again.
      return songActions.loadHymnals().then(() => songActions.refresh())
    },
    (err: unknown) => {
      // Put the switch back the way detection still has it.
      useSettingsStore.setState((s) => ({
        hymnalsOff: on
          ? [...s.hymnalsOff.filter((x) => x !== slug), slug]
          : s.hymnalsOff.filter((x) => x !== slug),
      }))
      notify.error(`Couldn't turn ${nameOf(slug)} ${on ? "on" : "off"}`, {
        detail: `${String(err)}. Try the switch again.`,
      })
    },
  )
}
