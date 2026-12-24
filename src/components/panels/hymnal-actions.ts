import { invoke } from "@tauri-apps/api/core"
import { notify } from "@/engine/notify"
import { useSongStore } from "@/stores/song-store"
import { useSettingsStore } from "@/stores/settings-store"
import { songActions } from "@/search/songs"
import { numberHymnalOn } from "@/lib/hymnal-visibility"
import { forgetSongs } from "@/search/data"

interface ImportResult {
  slug: string
  name: string
  imported: number
  skipped: number
  errors: string[]
}

/** Say how an import went, then browse the new hymnal. */
async function afterImport(result: ImportResult) {
  let msg = `Imported ${result.imported} ${result.imported === 1 ? "song" : "songs"} into "${result.name}"`
  if (result.skipped > 0) msg += `, ${result.skipped} skipped`

  // One notice: a second would replace the first at once. When songs were
  // skipped it is a warning that quotes the first reason. The list stops at
  // twenty, so the count comes from `skipped`.
  const [first] = result.errors
  if (first !== undefined) {
    const more = result.skipped - 1
    notify.warn(msg, { detail: more > 0 ? `${first} (+${more} more)` : first })
  } else {
    notify.success(msg)
  }

  // A re-imported hymnal has new sections. The finder reads them again.
  forgetSongs()
  // Select the new hymnal and browse it with an empty query so the song
  // list shows it right away.
  await songActions.loadHymnals(result.slug)
  await songActions.search("")
}

export async function importOpenLyrics(path: string, name: string) {
  await afterImport(await invoke<ImportResult>("import_openlyrics", { path, name }))
}

/** Import Hark's own JSON, or a folder of text files, which needs a name. */
export async function importHarkHymnal(path: string, name?: string) {
  await afterImport(await invoke<ImportResult>("import_hark_hymnal", { path, name }))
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
