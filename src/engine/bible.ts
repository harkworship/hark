import { bibleActions, cueVerse } from "@/hooks/use-bible"
import { type BibleState, useBibleStore } from "@/stores/bible-store"
import { currentPreviewRevision } from "@/stores/broadcast-store"

/**
 * The Bible lists and verse navigation, for the whole window. Slide
 * references name the translation, so the lists load at startup whichever
 * desk is up. A navigation (a detection, Heard today, the quick box) loads
 * its chapter and selects the verse here, then records where it landed. The
 * Search piece follows that landing when it is on the desk, and catches up
 * when it comes back, so nothing waits on Search being mounted.
 */
export function startBible(): () => void {
  let stopped = false
  let handled: BibleState["pendingNavigation"] = null
  // Each navigation gets a number. Only the latest may select a verse.
  let latest = 0
  // The chapter the latest navigation asked for. A chapter asked for since,
  // by hand, is the newer intent.
  let navWant: ReturnType<typeof bibleActions.wantedChapter> = null
  // True while the latest navigation's chapter is loading.
  let loading = false

  function go(s: BibleState) {
    const nav = s.pendingNavigation
    if (!nav) {
      // Cleared while a chapter loads, like Escape in the quick box or a
      // passage submitted over it: the navigation is dropped and never cues.
      if (loading) latest++
      return
    }
    if (nav === handled) return
    const book = s.books.find((b) => b.book_number === nav.bookNumber)
    // The books are still loading. Their arrival runs this again.
    if (!book) return
    handled = nav
    const id = ++latest
    const { chapter, verse, cue = true, focus = false } = nav
    loading = true
    const focusedAtRequest = document.activeElement
    const previewAtRequest = currentPreviewRevision()

    const load = bibleActions.loadChapter(nav.bookNumber, chapter)
    navWant = bibleActions.wantedChapter()
    load
      .then((verses) => {
        const store = useBibleStore.getState()
        // A newer navigation, or a chapter picked by hand, owns the panel now.
        // A hand turn to the same chapter shares this load, so check what was
        // asked for last too, not only the chapter on screen.
        if (stopped || id !== latest || bibleActions.wantedChapter() !== navWant) return
        if (store.currentChapter !== verses) return
        const target = verses.find((v) => v.verse === verse) ?? null
        if (target) {
          // Anything cued or cleared meanwhile, from this panel or another, keeps Preview.
          if (cue && currentPreviewRevision() === previewAtRequest) cueVerse(target)
          else store.selectVerse(target)
        }
        // Only an explicit navigation takes focus, and only if the operator has
        // not moved focus while the chapter loaded. Otherwise a late reply could
        // pull focus off a button, so the next Space would take the verse instead
        // of pressing it. The element that had focus may have closed, like a
        // picked suggestion, which leaves focus on body.
        const active = document.activeElement
        const unmoved =
          active === focusedAtRequest ||
          (active === document.body && !focusedAtRequest?.isConnected)
        store.land({ book, chapter, verseId: target?.id ?? null, focus: focus && unmoved })
      })
      .catch(console.error)
      .finally(() => {
        if (id === latest) loading = false
        if (!stopped && id === latest) useBibleStore.getState().setPendingNavigation(null)
      })
  }

  // A new translation reloads the chapter in it, whether or not Search is on
  // the desk. That is the chapter asked for last, which can still be loading
  // when the operator has just turned to it, not the one on screen. A
  // navigation still loading starts again in the new translation instead, so
  // it lands where it was going, unless the operator turned to a chapter by
  // hand after it. The newest intent wins, so that drops the navigation.
  function retranslate(s: BibleState) {
    if (s.pendingNavigation) {
      if (bibleActions.wantedChapter() === navWant) {
        handled = null
        return
      }
      latest++
      s.setPendingNavigation(null)
    }
    const head = s.currentChapter[0]
    const want =
      bibleActions.wantedChapter() ??
      (head && {
        translationId: head.translation_id,
        bookNumber: head.book_number,
        chapter: head.chapter,
      })
    if (!want || want.translationId === s.activeTranslationId) return
    bibleActions.loadChapter(want.bookNumber, want.chapter).catch(console.error)
  }

  const off = useBibleStore.subscribe((s, prev) => {
    if (s.activeTranslationId !== prev.activeTranslationId) retranslate(s)
    go(s)
  })

  bibleActions.loadTranslations().catch(console.error)
  bibleActions
    .loadBooks()
    .then(() => {
      if (stopped) return
      const s = useBibleStore.getState()
      // Open where the operator left off, Genesis 1:1 the first time.
      if (s.pendingNavigation) return
      const last = s.selectedVerse
      s.setPendingNavigation(
        last
          ? { bookNumber: last.book_number, chapter: last.chapter, verse: last.verse, cue: false }
          : { bookNumber: 1, chapter: 1, verse: 1, cue: false },
      )
    })
    .catch(console.error)

  return () => {
    stopped = true
    off()
  }
}
