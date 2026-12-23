/**
 * The church brand kit: one logo, a few saved colours and the two fonts the
 * Theme Studio applies to the verse and the reference. Saved on its own in
 * brand-kit.json, apart from the themes.
 */
import { create } from "zustand"
import type { Store } from "@tauri-apps/plugin-store"
import { notify } from "@/engine/notify"
import { openStore, saveOrReport } from "@/lib/saved-store"

export interface BrandKit {
  /** The logo as a data URL, so it survives restarts and moves with the file. */
  logo: string | null
  /** Saved church colours, as #rrggbb. */
  colours: string[]
  fonts: { verse: string | null; reference: string | null }
}

export const EMPTY_KIT: BrandKit = {
  logo: null,
  colours: [],
  fonts: { verse: null, reference: null },
}

/** The most colours the kit keeps. */
export const MAX_BRAND_COLOURS = 8

interface BrandState extends BrandKit {
  setLogo: (logo: string | null) => void
  addColour: (hex: string) => void
  removeColour: (hex: string) => void
  setFonts: (fonts: BrandKit["fonts"]) => void
}

export const useBrandStore = create<BrandState>((set) => ({
  ...EMPTY_KIT,
  setLogo: (logo) => set({ logo }),
  addColour: (hex) =>
    set((s) => {
      const c = hex.toLowerCase()
      if (s.colours.includes(c)) return s
      return { colours: [...s.colours, c].slice(-MAX_BRAND_COLOURS) }
    }),
  removeColour: (hex) => set((s) => ({ colours: s.colours.filter((c) => c !== hex) })),
  setFonts: (fonts) => set({ fonts }),
}))

export function brandKit(): BrandKit {
  const { logo, colours, fonts } = useBrandStore.getState()
  return { logo, colours, fonts }
}

export function isKitEmpty(kit: BrandKit): boolean {
  return !kit.logo && kit.colours.length === 0 && !kit.fonts.verse && !kit.fonts.reference
}

const FILE = "brand-kit.json"
let hydration: Promise<void> | null = null
let file: Store | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingSave: Promise<void> = Promise.resolve()

/**
 * Write the kit now if a write is waiting, and wait for it. A failed write
 * reports itself. Used before the window closes.
 */
export function flushBrandKit(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    pendingSave = pendingSave.then(() =>
      saveOrReport(FILE, "brand kit", async () => {
        await file?.set("kit", brandKit())
        await file?.save()
      }),
    )
  }
  return pendingSave
}

/**
 * Load the kit once, then save it a moment after each change. A kit that
 * can't be read is left alone on disk, so nothing is saved over it.
 */
export function hydrateBrandKit(): Promise<void> {
  if (hydration) return hydration
  hydration = (async () => {
    try {
      file = await openStore(FILE)
      const saved = (await file.get("kit")) as Partial<BrandKit> | undefined
      if (saved && typeof saved === "object") {
        useBrandStore.setState({
          logo: typeof saved.logo === "string" ? saved.logo : null,
          colours: Array.isArray(saved.colours)
            ? saved.colours.filter((c) => typeof c === "string").slice(0, MAX_BRAND_COLOURS)
            : [],
          fonts: {
            verse: saved.fonts?.verse ?? null,
            reference: saved.fonts?.reference ?? null,
          },
        })
      }
    } catch (e) {
      console.error("[brand] the kit was not loaded", e)
      notify.error("The brand kit did not load", {
        detail:
          "It starts empty, and changes to it are not saved this session, so the saved copy is kept.",
      })
      return
    }
    useBrandStore.subscribe((s, prev) => {
      if (s.logo === prev.logo && s.colours === prev.colours && s.fonts === prev.fonts) return
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => void flushBrandKit(), 500)
    })
  })()
  return hydration
}
