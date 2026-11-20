import { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { invoke } from "@tauri-apps/api/core"
// Lists use native overflow-y-auto. Radix ScrollArea doesn't scroll reliably in flex layouts.
import { Button } from "@/components/ui/button"
import { getAutocompleteSuggestion, getTabNavigationResult } from "@/lib/quick-search"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn, REVEAL_IN_ROW } from "@/lib/utils"
import {
  BookOpenIcon,
  SparklesIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  PlusIcon,
  MusicIcon,
  ImageIcon,
  MonitorPlayIcon,
} from "lucide-react"
import { SongsTab } from "@/components/panels/songs-tab"
import { pickFocus } from "@/engine/keymap"
import { MediaTab } from "@/components/panels/media-tab"
import { PresentationsTab } from "@/components/panels/presentations-tab"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useBible, bibleActions, cueVerse, panelCued } from "@/hooks/use-bible"
import { songActions } from "@/hooks/use-songs"
import { useBibleStore, useBroadcastStore, useScheduleStore, scheduleActions } from "@/stores"
import { currentPreviewRevision } from "@/stores/broadcast-store"
import type { ActiveTranslation, Landing } from "@/stores/bible-store"
import type { Book, Verse, SemanticSearchResult } from "@/types"
import { Input } from "@/components/ui/input"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { searchContextWithFuse } from "@/lib/context-search"
import { formatPassageReference, parseReference } from "@/lib/reference-parser"

type SearchTab = "book" | "context" | "songs" | "media" | "presentations"

const SEGMENTS: { tab: SearchTab; label: string; Icon: typeof BookOpenIcon }[] = [
  { tab: "book", label: "Book search", Icon: BookOpenIcon },
  { tab: "context", label: "Context search", Icon: SparklesIcon },
  { tab: "songs", label: "Hymns", Icon: MusicIcon },
  { tab: "media", label: "Media", Icon: ImageIcon },
  { tab: "presentations", label: "Slides", Icon: MonitorPlayIcon },
]

// One look for every segment. An unselected one is edged with control-line,
// which reaches 3:1 on the card in both modes.
const SEGMENT =
  "flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:shadow-focus"
const SEGMENT_ON = "border-sel-edge bg-sel text-sel-text"
const SEGMENT_OFF = "border-control-line text-muted-foreground hover:text-foreground"

/** Highlights words from the query that appear in the text. */
function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query || query.length < 2) return <>{text}</>

  const queryWords = new Set(
    query
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 2),
  )
  if (queryWords.size === 0) return <>{text}</>

  // Split into words but keep whitespace and punctuation as tokens.
  const parts = text.split(/(\s+)/)
  return (
    <>
      {parts.map((part, i) => {
        const cleaned = part.toLowerCase().replace(/[^a-z']/g, "")
        if (cleaned.length >= 2 && queryWords.has(cleaned)) {
          return (
            <mark key={i} className="rounded-[2px] bg-action/25 px-0.5 text-foreground">
              {part}
            </mark>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

/** Stable empty selection set so an unselected chapter doesn't churn renders. */
const NO_VERSES = new Set<number>()

/**
 * The field and translation picker. They want 224 px and wrap onto their own
 * line when the row can not give it. In a piece narrower than 16 rem, such as
 * a two-column Search at 1024x600, the picker goes under the field instead of
 * being cut off.
 */
const FIELD_ROW =
  "flex min-w-0 flex-1 basis-56 items-center gap-2 px-3 py-1.5 @max-3xs:flex-col @max-3xs:items-stretch"

/**
 * The desk hides a piece in an Activity, which hides the piece but not a
 * portal from it. Refs detach when the piece is hidden, so the quick list
 * hides with it here.
 */
function hideWithPiece(el: HTMLDivElement) {
  el.style.display = ""
  return () => {
    el.style.display = "none"
  }
}

/** A Context tab result as a verse in the translation it was searched in. */
function contextVerse(result: SemanticSearchResult, translationId: number): Verse {
  return {
    id: 0,
    translation_id: translationId,
    book_number: result.book_number,
    book_name: result.book_name,
    book_abbreviation: "",
    chapter: result.chapter,
    verse: result.verse,
    text: result.verse_text,
  }
}

function isTextField(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  )
}

/**
 * Switch the translation from a picker. Radix Select reports "" when Search
 * comes back to the desk after the translation changed while it was hidden,
 * so only a translation in the list is taken.
 */
async function pickTranslation(value: string) {
  const id = Number(value)
  if (!useBibleStore.getState().translations.some((t) => t.id === id)) return
  try {
    useBibleStore
      .getState()
      .followTranslation(
        await invoke<ActiveTranslation>("set_active_translation", { translationId: id }),
      )
  } catch (err) {
    console.error(err)
  }
}

/** True while Preview still holds this panel's own cue of this one verse. */
function previewHolds(verse: Verse): boolean {
  const cued = useScheduleStore.getState().cuedItem
  return (
    useBroadcastStore.getState().preview !== null &&
    cued !== null &&
    cued === panelCued() &&
    cued.kind === "scripture" &&
    cued.verses.length === 1 &&
    cued.verses[0]!.id === verse.id
  )
}

export function SearchPanel() {
  const [activeTab, setActiveTab] = useState<SearchTab>("book")
  const [selectedBook, setSelectedBook] = useState<Book | null>(null)
  const [chapter, setChapter] = useState(1)
  const [selectedVerseId, setSelectedVerseId] = useState<number | null>(null)
  const [contextQuery, setContextQuery] = useState("")

  // Quick reference box with EasyWorship-style autocomplete
  const [quickInput, setQuickInput] = useState("")
  const [showQuickVerses, setShowQuickVerses] = useState(false)
  // The chapter under the quick box, with the request it was loaded for.
  const [quickVerses, setQuickVerses] = useState<{
    translationId: number
    book: number
    chapter: number
    verses: Verse[]
  } | null>(null)

  const quickInputRef = useRef<HTMLInputElement>(null)
  // The Bible and Context tabs each have a version select; one shows at a time.
  const [translationPick] = useState(pickFocus)

  const {
    translations,
    books,
    currentChapter,
    semanticResults,
    activeTranslationId,
    selectedVerse,
  } = useBible()

  const scheduleItems = useScheduleStore((s) => s.items)
  const queuedVerseKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const item of scheduleItems) {
      if (item.kind === "scripture") {
        for (const v of item.verses ?? []) keys.add(`${v.book_number}:${v.chapter}:${v.verse}`)
      }
    }
    return keys
  }, [scheduleItems])

  const selectedBookNumber = selectedBook?.book_number

  // Multi-verse selection in the Book tab. It is keyed to the current chapter,
  // so navigating elsewhere clears it without an effect.
  const chapterKey = `${selectedBookNumber ?? ""}:${chapter}`
  const [selection, setSelection] = useState<{
    key: string
    verses: Set<number>
    anchor: number | null
  }>({
    key: "",
    verses: new Set(),
    anchor: null,
  })
  const selectedVerses = selection.key === chapterKey ? selection.verses : NO_VERSES
  const selectionAnchor = selection.key === chapterKey ? selection.anchor : null
  const setSelectedVerses = useCallback(
    (verses: Set<number>, anchor: number | null) =>
      setSelection({ key: chapterKey, verses, anchor }),
    [chapterKey],
  )

  // Chapters load when the operator turns one here, or when a navigation
  // lands (src/engine/bible.ts, which also reloads on a translation change).
  // Never on a return to the desk, which would load the chapter this panel
  // last showed over a navigation still in flight.
  const turnChapter = useCallback(
    (delta: 1 | -1) => {
      const next = chapter + delta
      if (!selectedBookNumber || next < 1) return
      setChapter(next)
      setSelectedVerseId(null)
      bibleActions.loadChapter(selectedBookNumber, next).catch(console.error)
    },
    [chapter, selectedBookNumber],
  )

  // The rows act only once the chapter asked for has loaded. Until then they
  // still show the old chapter or translation, and a click or double-click
  // would cue or take a verse the operator has moved away from.
  const shownVerse = currentChapter[0]
  const chapterLoaded =
    shownVerse !== undefined &&
    shownVerse.book_number === selectedBookNumber &&
    shownVerse.chapter === chapter &&
    shownVerse.translation_id === activeTranslationId

  // The selected verse in the chapter on screen. After a translation change
  // the ids differ, so it is found again by reference. Another chapter never
  // matches: John 3:16 selected does not select John 4:16.
  const sameReference = useCallback(
    (v: Verse) =>
      selectedVerse !== null &&
      v.book_number === selectedVerse.book_number &&
      v.chapter === selectedVerse.chapter &&
      v.verse === selectedVerse.verse,
    [selectedVerse],
  )
  const effectiveSelectedVerseId = useMemo(() => {
    if (!selectedVerseId || currentChapter.length === 0) return null
    if (currentChapter.some((v) => v.id === selectedVerseId)) return selectedVerseId
    return currentChapter.find(sameReference)?.id ?? null
  }, [currentChapter, selectedVerseId, sameReference])

  // The chapter came back in another translation, so the verse selected in
  // it follows. This also runs when Search comes back to the desk, after
  // Preview may have moved on, so it cues the new wording only while Preview
  // still holds this panel's own cue of the old. A heard card, a song, or an
  // empty Preview is left alone.
  useEffect(() => {
    const head = currentChapter[0]
    if (!selectedVerse || !head) return
    if (
      head.translation_id === selectedVerse.translation_id ||
      head.book_number !== selectedVerse.book_number ||
      head.chapter !== selectedVerse.chapter
    )
      return
    const match = currentChapter.find(sameReference)
    if (!match) return
    if (previewHolds(selectedVerse)) cueVerse(match)
    else useBibleStore.getState().selectVerse(match)
  }, [currentChapter, selectedVerse, sameReference])

  // Follow navigations the engine resolved (src/engine/bible.ts). One that
  // landed while Search was off the desk is caught up when it comes back,
  // without taking focus. The ref is kept while hidden, so a return with
  // nothing new leaves the panel as it was.
  const applied = useRef<Landing | null>(null)
  const follow = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const apply = (landing: Landing | null, fresh: boolean) => {
      if (!landing || landing === applied.current) return
      applied.current = landing
      setActiveTab("book")
      setSelectedBook(landing.book)
      setChapter(landing.chapter)
      if (landing.verseId !== null) setSelectedVerseId(landing.verseId)
      requestAnimationFrame(() => {
        if (landing.verseId !== null) {
          document
            .getElementById(`verse-${landing.verseId}`)
            ?.scrollIntoView({ behavior: "smooth", block: "center" })
        }
        // Only the operator's own navigation takes focus, and never out of a
        // field being typed in. The quick box navigates while the operator is
        // still typing, and a slow chapter load would otherwise move focus
        // mid-word so the next Enter takes the half-typed verse.
        if (fresh && landing.focus && !isTextField(document.activeElement)) el.focus()
      })
    }
    apply(useBibleStore.getState().landed, false)
    return useBibleStore.subscribe((s) => apply(s.landed, true))
  }, [])

  // Each passage cued from the quick box gets an id. Only the latest may cue
  // when its chapter arrives, so a late reply never replaces something the
  // operator submitted after it.
  const cueRequestRef = useRef(0)

  const handleVerseClick = useCallback((verse: Verse) => {
    setSelectedVerseId(verse.id)
    cueVerse(verse)
  }, [])

  /** Cue the selection into Preview. Several verses cue as one passage. */
  const cueSelection = useCallback(
    (numbers: Set<number>) => {
      const verses = currentChapter.filter((v) => numbers.has(v.verse))
      if (verses.length === 0) return
      if (verses.length === 1) handleVerseClick(verses[0])
      else scheduleActions.cuePassage(verses, formatPassageReference(verses))
    },
    [currentChapter, handleVerseClick],
  )

  /** Shift-click selects a range from the anchor. Ctrl or Cmd-click toggles one verse. */
  const handleVerseRowClick = useCallback(
    (e: React.MouseEvent, verse: Verse) => {
      if (e.shiftKey && selectionAnchor != null) {
        const lo = Math.min(selectionAnchor, verse.verse)
        const hi = Math.max(selectionAnchor, verse.verse)
        const range = new Set<number>()
        for (const v of currentChapter) if (v.verse >= lo && v.verse <= hi) range.add(v.verse)
        setSelectedVerses(range, selectionAnchor)
        cueSelection(range)
        return
      }
      if (e.ctrlKey || e.metaKey) {
        const next = new Set(selectedVerses)
        if (next.has(verse.verse)) next.delete(verse.verse)
        else next.add(verse.verse)
        setSelectedVerses(next, verse.verse)
        cueSelection(next)
        return
      }
      setSelectedVerses(new Set([verse.verse]), verse.verse)
      handleVerseClick(verse)
    },
    [
      currentChapter,
      selectedVerses,
      selectionAnchor,
      setSelectedVerses,
      cueSelection,
      handleVerseClick,
    ],
  )

  /** Add the selected verses to the schedule as one reflowing passage. */
  const addSelectedPassage = useCallback(() => {
    const verses = currentChapter.filter((v) => selectedVerses.has(v.verse))
    if (verses.length === 0) return
    useScheduleStore.getState().addScripture(verses, formatPassageReference(verses), {
      source: "manual",
      confidence: 1,
    })
    setSelectedVerses(new Set(), null)
  }, [currentChapter, selectedVerses, setSelectedVerses])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault()
        turnChapter(-1)
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        turnChapter(1)
      } else if (e.key === "ArrowDown") {
        e.preventDefault()
        if (!chapterLoaded) return
        const currentIdx = effectiveSelectedVerseId
          ? currentChapter.findIndex((v) => v.id === effectiveSelectedVerseId)
          : -1
        const nextIdx = Math.min(currentIdx + 1, currentChapter.length - 1)
        const next = currentChapter[nextIdx]
        if (next) {
          setSelectedVerseId(next.id)
          cueVerse(next)
          document
            .getElementById(`verse-${next.id}`)
            ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        if (!chapterLoaded) return
        const currentIdx = effectiveSelectedVerseId
          ? currentChapter.findIndex((v) => v.id === effectiveSelectedVerseId)
          : currentChapter.length
        const prevIdx = Math.max(currentIdx - 1, 0)
        const prev = currentChapter[prevIdx]
        if (prev) {
          setSelectedVerseId(prev.id)
          cueVerse(prev)
          document
            .getElementById(`verse-${prev.id}`)
            ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
        }
      }
    },
    [turnChapter, chapterLoaded, currentChapter, effectiveSelectedVerseId],
  )

  // Context search uses the hybrid backend of vectors plus FTS5 BM25. It falls
  // back to Fuse.js when the semantic model isn't loaded.
  const contextSearchRequestIdRef = useRef(0)
  // The translation the shown results were searched in. The rows act only
  // while it is the active one, so a row never pairs one translation's text
  // with another's id.
  const [contextTranslationId, setContextTranslationId] = useState<number | null>(null)
  const contextCurrent = contextTranslationId === activeTranslationId

  const runContextSearch = useCallback(async (query: string, translationId: number) => {
    const requestId = ++contextSearchRequestIdRef.current
    const isStale = () => requestId !== contextSearchRequestIdRef.current

    // Rust reads the hits in this translation, so a Bible switch during the
    // search cannot put another translation's text under this id.
    const hybridResults = await invoke<SemanticSearchResult[]>("semantic_search", {
      query,
      limit: 15,
      translationId,
    }).catch(() => null)

    if (isStale()) return

    if (hybridResults && hybridResults.length > 0) {
      setContextTranslationId(translationId)
      useBibleStore.getState().setSemanticResults(hybridResults)
      return
    }

    const fuseResults = await searchContextWithFuse(query, translationId, 15).catch(() => [])
    if (isStale()) return
    setContextTranslationId(translationId)
    useBibleStore.getState().setSemanticResults(fuseResults)
  }, [])

  // The last query and translation searched. A hidden piece stays mounted and
  // its effects run again when it comes back, so this keeps a return to the
  // desk from searching again for the same thing. Typing clears it.
  const lastContextSearch = useRef<string | null>(null)

  const handleContextSearch = useCallback((query: string) => {
    setContextQuery(query)
    lastContextSearch.current = null
    if (query.length < 5) {
      contextSearchRequestIdRef.current += 1
      useBibleStore.getState().setSemanticResults([])
    }
  }, [])

  // One debounced search per settled query, tab or translation.
  useEffect(() => {
    if (activeTab !== "context" || contextQuery.length < 5) return
    const key = `${activeTranslationId}:${contextQuery}`
    if (lastContextSearch.current === key) return
    const timer = setTimeout(() => {
      lastContextSearch.current = key
      runContextSearch(contextQuery, activeTranslationId).catch(console.error)
    }, 280)
    return () => clearTimeout(timer)
  }, [activeTranslationId, activeTab, contextQuery, runContextSearch])

  // Derived during render to avoid a setState cascade.
  const autocompleteResult = useMemo(
    () => getAutocompleteSuggestion(quickInput, books),
    [quickInput, books],
  )
  const quickSuggestion = autocompleteResult.suggestion

  // A complete reference jumps the Bible panel there. This runs on typing
  // only, so a translation change never re-navigates to stale input.
  const quickNavigationRef = useRef<object | null>(null)
  const changeQuickInput = useCallback(
    (next: string) => {
      setQuickInput(next)
      const result = getAutocompleteSuggestion(next, books)
      if (!result.matchedBook || !result.chapter || !result.verse) return
      const navigation = {
        bookNumber: result.matchedBook.book_number,
        chapter: result.chapter,
        verse: result.verse,
      }
      quickNavigationRef.current = navigation
      useBibleStore.getState().setPendingNavigation(navigation)
    },
    [books],
  )

  // The verse list under the box follows the typed chapter and the translation.
  const quickBook = autocompleteResult.matchedBook?.book_number
  const quickChapter = autocompleteResult.chapter
  const quickStage = autocompleteResult.stage
  // The chapter the list holds, so a return to the desk does not load it again.
  // Cleared when the list closes.
  const quickLoaded = useRef<string | null>(null)
  // The last chapter asked for, so a return to the desk while it is still
  // loading waits on the same request instead of sending another.
  const quickRequest = useRef<{ key: string; verses: Promise<Verse[]> } | null>(null)
  useEffect(() => {
    if ((quickStage !== "chapter" && quickStage !== "verse") || !quickBook || !quickChapter) return
    const key = `${activeTranslationId}:${quickBook}:${quickChapter}`
    if (quickLoaded.current === key) return
    if (quickRequest.current?.key !== key) {
      const request = {
        key,
        verses: invoke<Verse[]>("get_chapter", {
          translationId: activeTranslationId,
          bookNumber: quickBook,
          chapter: quickChapter,
        }),
      }
      quickRequest.current = request
      // A failed request is not kept, so the next try asks again.
      request.verses.catch(() => {
        if (quickRequest.current === request) quickRequest.current = null
      })
    }
    let stale = false
    quickRequest.current.verses
      .then((verses) => {
        if (stale) return
        quickLoaded.current = key
        setQuickVerses({
          translationId: activeTranslationId,
          book: quickBook,
          chapter: quickChapter,
          verses,
        })
        setShowQuickVerses(true)
      })
      .catch(console.error)
    return () => {
      stale = true
    }
  }, [quickBook, quickChapter, quickStage, activeTranslationId])

  // The list shows only for the chapter and translation now asked for, so an
  // older chapter still on screen while the next one loads cannot be picked.
  const quickVersesList =
    quickVerses?.translationId === activeTranslationId &&
    quickVerses.book === quickBook &&
    quickVerses.chapter === quickChapter
      ? quickVerses.verses
      : []

  // The verse dropdown only shows at the chapter and verse stages.
  const shouldShowVerseDropdown =
    showQuickVerses &&
    (autocompleteResult.stage === "chapter" || autocompleteResult.stage === "verse")

  const handleQuickKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // Tab or the right arrow accepts the suggestion and moves to the next stage.
      if (
        (e.key === "Tab" || e.key === "ArrowRight") &&
        quickSuggestion &&
        quickSuggestion !== quickInput
      ) {
        e.preventDefault()
        const nextInput = getTabNavigationResult(quickInput, quickSuggestion)
        changeQuickInput(nextInput)
        return
      }

      // Enter on a range like "John 3:16-21" presents the whole passage. The
      // navigation effect has already staged a single verse, or is still
      // loading it. The passage takes the next request id, so that late
      // single verse cannot replace it.
      if (e.key === "Enter") {
        e.preventDefault()
        const parsed = parseReference(quickInput, books)
        if (
          parsed?.startVerse != null &&
          parsed.endVerse != null &&
          parsed.endVerse > parsed.startVerse
        ) {
          const id = ++cueRequestRef.current
          const previewAtRequest = currentPreviewRevision()
          useBibleStore.getState().setPendingNavigation(null)
          const present = (chapterVerses: Verse[]) => {
            if (id !== cueRequestRef.current) return
            if (currentPreviewRevision() !== previewAtRequest) return
            const verses = chapterVerses.filter(
              (v) => v.verse >= parsed.startVerse! && v.verse <= parsed.endVerse!,
            )
            if (verses.length > 0)
              scheduleActions.cuePassage(verses, formatPassageReference(verses))
          }
          // The list can still hold another chapter or translation while the
          // one asked for loads.
          const haveChapter =
            quickVerses?.translationId === activeTranslationId &&
            quickVerses.book === parsed.book.book_number &&
            quickVerses.chapter === parsed.chapter
          if (haveChapter) present(quickVerses.verses)
          else
            invoke<Verse[]>("get_chapter", {
              translationId: activeTranslationId,
              bookNumber: parsed.book.book_number,
              chapter: parsed.chapter,
            })
              .then(present)
              .catch(console.error)
        }
        setQuickInput("")
        setShowQuickVerses(false)
        quickLoaded.current = null
        return
      }

      // Escape also drops the typed reference's navigation while its chapter
      // loads, so it cannot cue the verse later. A navigation from elsewhere
      // has replaced the pending one and keeps going.
      if (e.key === "Escape") {
        e.preventDefault()
        const bible = useBibleStore.getState()
        if (bible.pendingNavigation && bible.pendingNavigation === quickNavigationRef.current) {
          cueRequestRef.current++
          bible.setPendingNavigation(null)
        }
        setQuickInput("")
        setShowQuickVerses(false)
        quickLoaded.current = null
        return
      }
    },
    [quickInput, quickSuggestion, books, quickVerses, activeTranslationId, changeQuickInput],
  )

  const handleQuickVerseClick = useCallback((verse: Verse) => {
    useBibleStore.getState().setPendingNavigation({
      bookNumber: verse.book_number,
      chapter: verse.chapter,
      verse: verse.verse,
      focus: true,
    })
    setQuickInput("")
    setShowQuickVerses(false)
    quickLoaded.current = null
  }, [])

  return (
    <div
      ref={follow}
      data-slot="search-panel"
      className="flex min-h-min flex-1 flex-col overflow-hidden rounded-lg border border-card-edge bg-card outline-none"
      onKeyDown={activeTab === "book" ? handleKeyDown : undefined}
      tabIndex={-1}
    >
      {/* Below 48 rem the tabs show only their icons, so in a six-column piece at
          1024x600 the tabs and the field share one line. Narrower, they wrap
          rather than clip. The panel is never shorter than its header and a
          48 px list, and a shorter piece scrolls as a whole (desk-view.tsx). */}
      <div className="@container flex min-h-11 shrink-0 flex-wrap items-center border-b border-border">
        <div className="flex flex-wrap items-center gap-1 py-1.5 pl-3">
          {SEGMENTS.map(({ tab, label, Icon }) => {
            const on = activeTab === tab
            return (
              <button
                key={tab}
                title={label}
                aria-pressed={on}
                onClick={() => {
                  // The Hymns tab opens with an empty field, so show the browse list.
                  if (tab === "songs" && activeTab !== "songs") void songActions.search("")
                  setActiveTab(tab)
                  if (tab === "context") setContextQuery("")
                }}
                className={cn(SEGMENT, on ? SEGMENT_ON : SEGMENT_OFF)}
              >
                <Icon className={cn("size-3.5", on ? "text-sel-text" : "text-muted-foreground")} />
                <span className="@max-3xl:sr-only">{label}</span>
              </button>
            )
          })}
        </div>

        {activeTab === "book" ? (
          <div className={FIELD_ROW}>
            <Popover open={shouldShowVerseDropdown && quickVersesList.length > 0}>
              <PopoverAnchor asChild>
                <div className="relative flex-1">
                  {/* Ghost text for the suggestion, drawn over a transparent input */}
                  {quickSuggestion && quickSuggestion !== quickInput && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center px-3">
                      <span className="text-xs font-normal">
                        <span className="text-foreground">{quickInput}</span>
                        <span className="text-text-dim">
                          {quickSuggestion.slice(quickInput.length)}
                        </span>
                      </span>
                    </div>
                  )}

                  <Input
                    ref={quickInputRef}
                    value={quickInput}
                    onChange={(e) => changeQuickInput(e.target.value)}
                    onKeyDown={handleQuickKeyDown}
                    placeholder="Type: J → John 3:16"
                    className={cn(
                      "relative h-7 bg-background text-xs",
                      quickSuggestion && quickSuggestion !== quickInput ? "text-transparent" : "",
                    )}
                    style={
                      quickSuggestion && quickSuggestion !== quickInput
                        ? {
                            caretColor: "var(--foreground)",
                          }
                        : undefined
                    }
                  />
                </div>
              </PopoverAnchor>
              {/* In a portal, so a short piece does not clip it, and never taller
                  than the room left in the window. */}
              <PopoverContent
                ref={hideWithPiece}
                data-slot="quick-verses"
                side="bottom"
                align="start"
                collisionPadding={8}
                onOpenAutoFocus={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => e.preventDefault()}
                // It stays up until the field's Enter or Esc or a pick closes
                // it, as it did inline.
                onEscapeKeyDown={(e) => e.preventDefault()}
                onInteractOutside={(e) => e.preventDefault()}
                className="max-h-[min(16rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) gap-0 overflow-y-auto border border-border p-1 shadow-lg ring-0"
              >
                {quickVersesList.map((verse) => (
                  <button
                    key={verse.id}
                    onClick={() => handleQuickVerseClick(verse)}
                    className="flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                  >
                    <span className="w-6 shrink-0 text-right font-semibold text-text-3">
                      {verse.verse}
                    </span>
                    <span className="line-clamp-1 flex-1 text-muted-foreground">{verse.text}</span>
                  </button>
                ))}
              </PopoverContent>
            </Popover>

            <Select value={String(activeTranslationId)} onValueChange={pickTranslation}>
              <SelectTrigger
                {...translationPick.trigger}
                size="sm"
                className="h-7 w-[72px] shrink-0 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent {...translationPick.content}>
                {translations.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)}>
                    {t.abbreviation}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : activeTab === "context" ? (
          <div className={FIELD_ROW}>
            <Input
              placeholder="Search verse text..."
              value={contextQuery}
              onChange={(e) => handleContextSearch(e.target.value)}
              className="h-7 flex-1 text-xs"
            />
            <Select value={String(activeTranslationId)} onValueChange={pickTranslation}>
              <SelectTrigger
                {...translationPick.trigger}
                size="sm"
                className="h-7 w-[72px] shrink-0 text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent {...translationPick.content}>
                {translations.map((t) => (
                  <SelectItem key={t.id} value={String(t.id)}>
                    {t.abbreviation}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {activeTab === "book" && (
        <>
          <div className="flex min-h-9 shrink-0 items-center justify-between border-b border-border px-3 py-2">
            {selectedBook ? (
              <h3 className="text-sm font-semibold text-foreground">
                {selectedBook.name} {chapter}
              </h3>
            ) : null}
            {selectedBook ? (
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => turnChapter(-1)}
                  disabled={chapter <= 1}
                >
                  <ArrowLeftIcon className="size-3" />
                </Button>
                <Button variant="ghost" size="icon-xs" onClick={() => turnChapter(1)}>
                  <ArrowRightIcon className="size-3" />
                </Button>
              </div>
            ) : null}
          </div>

          {selectedVerses.size > 1 && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-sel-edge/30 bg-sel/10 px-3 py-2">
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {formatPassageReference(currentChapter.filter((v) => selectedVerses.has(v.verse)))}
                <span className="ml-1.5 text-muted-foreground">· {selectedVerses.size} verses</span>
              </span>
              <Button size="sm" className="h-7 shrink-0 gap-1 text-xs" onClick={addSelectedPassage}>
                <PlusIcon className="size-3" /> Add passage
              </Button>
            </div>
          )}

          <div className="min-h-0 grow basis-12 overflow-y-auto">
            <div
              className="flex flex-col gap-0 p-2"
              inert={!chapterLoaded}
              aria-busy={!chapterLoaded}
            >
              {currentChapter.map((verse) => (
                <div
                  key={verse.id}
                  id={`verse-${verse.id}`}
                  draggable={chapterLoaded}
                  onDragStart={(e) =>
                    e.dataTransfer.setData(
                      "application/json",
                      JSON.stringify({
                        kind: "scripture",
                        verse,
                        reference: `${verse.book_name} ${verse.chapter}:${verse.verse}`,
                      }),
                    )
                  }
                  onClick={chapterLoaded ? (e) => handleVerseRowClick(e, verse) : undefined}
                  onDoubleClick={
                    chapterLoaded
                      ? () => {
                          handleVerseClick(verse)
                          scheduleActions.commitLive()
                        }
                      : undefined
                  }
                  className={cn(
                    "group flex cursor-pointer items-center gap-3 rounded-lg p-3 transition-colors",
                    (
                      selectedVerses.size > 0
                        ? selectedVerses.has(verse.verse)
                        : verse.id === effectiveSelectedVerseId
                    )
                      ? "border border-sel-edge/50 bg-sel/10"
                      : "border border-transparent hover:bg-control-hover",
                  )}
                >
                  <span className="w-6 shrink-0 text-right text-sm font-semibold text-text-3">
                    {verse.verse}
                  </span>
                  <p className="flex-1 text-sm leading-relaxed text-foreground/80">{verse.text}</p>
                  {queuedVerseKeys.has(`${verse.book_number}:${verse.chapter}:${verse.verse}`) ? (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className="flex size-6 shrink-0 cursor-pointer items-center justify-center"
                            onClick={(e) => {
                              e.stopPropagation()
                              const store = useScheduleStore.getState()
                              const idx = store.findDuplicateScripture(
                                verse.book_number,
                                verse.chapter,
                                verse.verse,
                              )
                              if (idx !== -1) {
                                store.flashItem(store.items[idx].id)
                                document
                                  .querySelector(
                                    `[data-slot="schedule-panel"] [data-schedule-idx="${idx}"]`,
                                  )
                                  ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                              }
                            }}
                          >
                            <CheckIcon className="size-4 text-ai-direct" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="left">Already in schedule</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  ) : (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className={cn(
                              "shrink-0",
                              REVEAL_IN_ROW,
                              verse.id === effectiveSelectedVerseId
                                ? "hover:bg-action/20 hover:text-action"
                                : "bg-action! text-on-action hover:bg-action-hover!",
                            )}
                            onClick={(e) => {
                              e.stopPropagation()
                              useScheduleStore
                                .getState()
                                .addScripture(
                                  [verse],
                                  `${verse.book_name} ${verse.chapter}:${verse.verse}`,
                                  { source: "manual", confidence: 1 },
                                )
                            }}
                          >
                            <PlusIcon className="size-3" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="left">Add to schedule</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {activeTab === "context" && (
        <div className="min-h-0 grow basis-12 overflow-y-auto">
          <div className="flex flex-col gap-0 p-2">
            {contextQuery.length < 5 && (
              <p className="p-4 text-center text-xs text-muted-foreground">
                Search by meaning. Type a phrase or topic.
              </p>
            )}
            {contextQuery.length >= 5 && semanticResults.length === 0 && (
              <p className="p-4 text-center text-xs text-muted-foreground">No results found</p>
            )}
            {semanticResults.map((result, idx) => (
              <div
                key={`${result.book_number}-${result.chapter}-${result.verse}-${idx}`}
                inert={!contextCurrent}
                aria-busy={!contextCurrent}
                draggable={contextCurrent}
                onDragStart={(e) =>
                  e.dataTransfer.setData(
                    "application/json",
                    JSON.stringify({
                      kind: "scripture",
                      verse: contextVerse(result, activeTranslationId),
                      reference: `${result.book_name} ${result.chapter}:${result.verse}`,
                    }),
                  )
                }
                onClick={
                  contextCurrent
                    ? () => cueVerse(contextVerse(result, activeTranslationId))
                    : undefined
                }
                onDoubleClick={
                  contextCurrent
                    ? () => {
                        cueVerse(contextVerse(result, activeTranslationId))
                        scheduleActions.commitLive()
                      }
                    : undefined
                }
                className="group relative flex cursor-pointer flex-col gap-1 rounded-lg p-3 transition-colors hover:bg-control-hover"
              >
                <div className="flex shrink-0 flex-row items-start gap-2">
                  <span className="text-xs font-semibold">
                    {result.book_name} {result.chapter}:{result.verse}
                  </span>
                  <span className="mt-0.5 text-[0.5rem] text-muted-foreground">
                    {Math.round(result.similarity * 100)}%
                  </span>
                </div>
                <p className="flex-1 text-xs leading-relaxed text-muted-foreground">
                  <HighlightedText text={result.verse_text} query={contextQuery} />
                </p>
                {queuedVerseKeys.has(`${result.book_number}:${result.chapter}:${result.verse}`) ? (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span
                          className="absolute top-1/2 right-2 flex size-6 shrink-0 -translate-y-1/2 cursor-pointer items-center justify-center"
                          onClick={(e) => {
                            e.stopPropagation()
                            const store = useScheduleStore.getState()
                            const idx = store.findDuplicateScripture(
                              result.book_number,
                              result.chapter,
                              result.verse,
                            )
                            if (idx !== -1) {
                              store.flashItem(store.items[idx].id)
                              document
                                .querySelector(
                                  `[data-slot="schedule-panel"] [data-schedule-idx="${idx}"]`,
                                )
                                ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                            }
                          }}
                        >
                          <CheckIcon className="size-4 text-ai-direct" />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="left">Already in schedule</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className={cn(
                            "absolute top-1/2 right-2 shrink-0 -translate-y-1/2 bg-primary text-primary-foreground hover:bg-primary/80",
                            REVEAL_IN_ROW,
                          )}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (!contextCurrent) return
                            useScheduleStore
                              .getState()
                              .addScripture(
                                [contextVerse(result, activeTranslationId)],
                                `${result.book_name} ${result.chapter}:${result.verse}`,
                                { source: "manual", confidence: result.similarity },
                              )
                          }}
                        >
                          <PlusIcon className="size-3" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="left">Add to schedule</TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "songs" && <SongsTab />}

      {activeTab === "media" && <MediaTab />}

      {activeTab === "presentations" && <PresentationsTab />}
    </div>
  )
}
