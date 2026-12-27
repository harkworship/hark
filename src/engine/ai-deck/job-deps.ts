/** What a Hark Builder job uses outside itself: Hark Cloud, the Bible, the fonts and the saved decks. */
import { Channel, invoke } from "@tauri-apps/api/core"
import { flushPresentations, usePresentationStore } from "@/stores/presentation-store"
import type { Presentation } from "@/types/presentation"
import type { BuilderPlan } from "./plan"
import type { Measurer } from "./measure"
import type { DesignRequest } from "./prompts"
import type { VerseResult } from "./verse"

/** Everything a job needs from outside, so tests can stand in for it. */
export interface Deps {
  /** Ask for the plan. Rejects with `{ kind, retryAfter? }`, or whatever the call threw. */
  design(
    request: DesignRequest,
    jobId: string,
    onEvent: (e: { kind: string; slides?: number }) => void,
  ): Promise<string>
  cancel(jobId: string): Promise<void>
  /** Look up the verse slides in the Bible Hark has open. */
  verses(plan: BuilderPlan): Promise<VerseResult>
  /** Loads the faces the kit draws with, so text is measured in them. */
  kitFonts(kit?: import("@/lib/kits").KitId): Promise<void>
  /**
   * Fit a New look deck to its slides, in the fonts the screens draw it with.
   * Null when `stopped` says so.
   */
  finish(
    deck: Presentation,
    measure: () => Promise<Measurer>,
    stopped: () => boolean,
  ): Promise<Presentation | null>
  /** Put the deck in the Presentations list. */
  save(deck: Presentation): void
  /** Null when the operator removed the deck during the write. */
  flush(deckId: string): Promise<boolean | null>
  now(): number
  newId(): string
}

export const realDeps: Deps = {
  async design(request, jobId, onEvent) {
    const channel = new Channel<{ kind: string; slides?: number }>()
    channel.onmessage = onEvent
    return invoke<string>("claude_design", { jobId, request, onEvent: channel })
  },
  async cancel(jobId) {
    await invoke("claude_cancel", { jobId })
  },
  async verses(plan) {
    const [{ useBibleStore }, { fillVerses }, { fetchChapter }] = await Promise.all([
      import("@/stores/bible-store"),
      import("./verse"),
      import("@/lib/chapters"),
    ])
    const { activeTranslationId, translations } = useBibleStore.getState()
    const books = await invoke<import("@/types/bible").Book[]>("list_books", {
      translationId: activeTranslationId,
    })
    const translation =
      translations.find((t) => t.id === activeTranslationId)?.abbreviation ?? "this Bible"
    return fillVerses(plan, {
      books,
      translation,
      getChapter: (book, chapter) => fetchChapter(activeTranslationId, book, chapter),
    })
  },
  async kitFonts(kit) {
    const { loadKitFonts } = await import("@/lib/kit-fonts")
    await loadKitFonts(kit)
  },
  async finish(deck, measure, stopped) {
    const [{ fitDeck }, { loadLookFonts }] = await Promise.all([
      import("./fit"),
      import("./look-fonts"),
    ])
    await loadLookFonts(deck)
    const measurer = await measure()
    try {
      return await fitDeck(deck, measurer, { stopped })
    } finally {
      measurer.dispose?.()
    }
  },
  save: (deck) => usePresentationStore.getState().upsert(deck),
  async flush(deckId) {
    const saved = await flushPresentations()
    return usePresentationStore.getState().items.some((deck) => deck.id === deckId) ? saved : null
  },
  now: () => Date.now(),
  newId: () => crypto.randomUUID(),
}
