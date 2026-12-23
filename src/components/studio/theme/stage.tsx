/**
 * The Theme Studio stage: a sample verse, or a hymn slide in the Song
 * designer, drawn by the output's renderer, with pick boxes over the words,
 * the reference or title, the label and the logo. The canvas
 * redraws from store subscriptions, so drags and sliders never re-render React
 * here.
 */
import {
  useCallback,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import { EdgeGuide } from "@/components/ui/edge-guide"
import { isNonWide, stageResolution } from "@/lib/screen-geometry"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { cn } from "@/lib/utils"
import { track } from "../gesture"
import { themeUi, useThemeUi } from "./studio-ui"
import { draft, edit, logoOf } from "./actions"
import { StageCanvas, StageVideo } from "./stage/canvas"
import { FitChip } from "./stage/fit-chip"
import { HitBox } from "./stage/pick-box"
import { PhotoMover } from "./stage/photo-mover"
import { PlayLayer } from "./stage/play-layer"

/** Space around the slide inside the stage. */
const PAD = 32

/** The toolbar row over the slide in the Song designer, with its gap. */
const TOOLBAR_ROW = 64

/** The fit chip's own line under the toolbar, when the row has no room for it. */
const CHIP_LINE = 32

/** Space between the toolbar and the fit chip on one line. */
const CHIP_GAP = 12

/** Drag the Before and After split. Moves the handle and canvas without a React render. */
function startCompareDrag(e: ReactPointerEvent<HTMLElement>) {
  e.preventDefault()
  e.stopPropagation()
  const page = e.currentTarget.parentElement
  if (!page) return
  const rect = page.getBoundingClientRect()
  const at = (x: number) => Math.min(0.98, Math.max(0.02, (x - rect.left) / rect.width))
  track(
    e.pointerId,
    (ev) => themeUi.set({ compareAt: at(ev.clientX) }),
    () => undefined,
  )
}

/** True when a pointer event started on a pick box or another control on the slide. */
function onControl(e: { target: EventTarget }): boolean {
  return !!(e.target as HTMLElement).closest("button, [data-compare-handle]")
}

/** Click on the slide away from the words picks the background. */
function pickBackground(e: ReactPointerEvent<HTMLDivElement>) {
  if (e.button !== 0 || onControl(e)) return
  themeUi.set({ sel: "background" })
}

/** Double-click on the photo or video gets it ready to move inside the frame. */
function startMovePhoto(e: React.MouseEvent<HTMLDivElement>) {
  if (onControl(e) || themeUi.get().trial) return
  const type = draft()?.background.type
  if (type !== "image" && type !== "video") return
  themeUi.set({ sel: "background", movePhoto: true, panel: null, compare: false })
}

function PageKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.target !== e.currentTarget) return
  const t = draft()
  if (!t || themeUi.get().sel !== "background") return
  if ((e.key === "Delete" || e.key === "Backspace") && t.background.type === "image") {
    e.preventDefault()
    edit((th) => ({
      ...th,
      background: {
        ...th.background,
        type: "solid",
        image: null,
        adjust: null,
        filter: null,
        focus: null,
      },
    }))
  }
}

/**
 * Watch the toolbar row's width, the toolbar's and the fit chip's, and say
 * whether the chip needs its own line. The toolbar is never narrowed by the
 * chip, so the answer does not feed back into what it measures.
 */
function watchChipRoom(node: HTMLDivElement | null, onChange: (ownLine: boolean) => void) {
  if (!node) return
  const bar = node.querySelector("[data-stage-bar]")
  const chip = node.querySelector("[data-stage-chip]")
  if (!bar || !chip) return
  const widths = new Map<Element, number>()
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) widths.set(e.target, e.contentRect.width)
    const room = widths.get(node) ?? 0
    const c = widths.get(chip) ?? 0
    onChange(c > 0 && (widths.get(bar) ?? 0) + CHIP_GAP + c > room)
  })
  ro.observe(node)
  ro.observe(bar)
  ro.observe(chip)
  return () => ro.disconnect()
}

/**
 * The slide on the stage, centred. A `toolbar` sits in a row above it, from
 * the slide's left edge, with the fit chip at the slide's right edge. A row
 * wider than the slide grows to the right, then to the left, and never past
 * the stage. When the chip has no room beside the toolbar it takes its own
 * line above the slide's right corner, and the slide fits under both.
 */
export function ThemeStage({ toolbar }: { toolbar?: ReactNode } = {}) {
  const [chipLine, setChipLine] = useState(false)
  const rowRef = useCallback((node: HTMLDivElement | null) => watchChipRoom(node, setChipLine), [])
  const row = toolbar ? TOOLBAR_ROW + (chipLine ? CHIP_LINE : 0) : 0
  const zoom = useThemeUi((s) => s.zoom)
  const edgeGuide = useThemeUi((s) => s.edgeGuide)
  const previewShape = useThemeUi((s) => s.previewShape)
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const bgPicked = useThemeUi((s) => s.sel === "background")
  const hasLogo = useBroadcastStore((s) => !!logoOf(s.draftTheme))
  const hasLabel = useBroadcastStore((s) => !!s.draftTheme?.label?.text)
  const themeW = useBroadcastStore((s) => s.draftTheme?.resolution.width ?? 1920)
  const themeH = useBroadcastStore((s) => s.draftTheme?.resolution.height ?? 1080)
  const preview = previewShape ?? (isNonWide(monitorSize) ? stageResolution(monitorSize) : null)
  const resW = preview?.width ?? themeW
  const resH = preview?.height ?? themeH
  const [size, setSize] = useState({ w: 0, h: 0 })

  const stageRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      const ro = new ResizeObserver(([entry]) => {
        const { width, height } = entry!.contentRect
        setSize({ w: width, h: height })
        const fit = Math.min((width - PAD * 2) / resW, (height - PAD * 2 - row) / resH)
        if (fit > 0) themeUi.set({ fitScale: fit })
      })
      ro.observe(node)
      const onWheel = (e: WheelEvent) => {
        if (!e.ctrlKey && !e.metaKey) return
        e.preventDefault()
        const ui = themeUi.get()
        const cur = ui.zoom ?? ui.fitScale
        const next = Math.min(2, Math.max(0.1, cur * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))
        themeUi.set({ zoom: Math.round(next * 100) / 100 })
      }
      node.addEventListener("wheel", onWheel, { passive: false })
      return () => {
        ro.disconnect()
        node.removeEventListener("wheel", onWheel)
      }
    },
    [resW, resH, row],
  )

  const fit =
    size.w > 0
      ? Math.max(0.05, Math.min((size.w - PAD * 2) / resW, (size.h - PAD * 2 - row) / resH))
      : 0
  const k = zoom ?? fit
  const pageW = Math.round(resW * k)
  const pageH = Math.round(resH * k)
  // The slide's column spans the stage inside its padding, so the slide sits
  // in the middle and the toolbar row can be wider than a small slide.
  const colW = Math.max(pageW, Math.floor(size.w) - PAD * 2)
  const side = (colW - pageW) / 2

  return (
    <div
      ref={stageRef}
      data-testid="theme-stage"
      className="relative min-h-0 flex-1 overflow-auto"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) themeUi.set({ sel: null })
      }}
    >
      <div
        className="flex items-center justify-center"
        style={{
          minWidth: "100%",
          minHeight: "100%",
          width: pageW + PAD * 2,
          height: pageH + PAD * 2 + row,
        }}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) themeUi.set({ sel: null })
        }}
      >
        {k > 0 && (
          <div
            data-testid="stage-column"
            className="relative flex shrink-0 flex-col items-start"
            style={{ width: colW }}
          >
            {toolbar ? (
              // One line: [space][toolbar][grow][chip][space]. The spaces line
              // the toolbar up with the slide's left edge and the chip with its
              // right; the right one gives way first. With the chip on its own
              // line, `contents` turns into two rows of the same pieces.
              <div
                ref={rowRef}
                data-testid="stage-toolbar-row"
                data-chip-line={chipLine ? "" : undefined}
                className={cn("flex", chipLine ? "flex-col" : "h-14 items-center")}
                style={{ width: colW, marginBottom: TOOLBAR_ROW - 56 }}
              >
                <div className={chipLine ? "flex h-14 items-center" : "contents"}>
                  <span style={{ flex: `0 1 ${side}px` }} />
                  <div data-stage-bar className="flex w-max shrink-0" style={{ maxWidth: colW }}>
                    {toolbar}
                  </div>
                </div>
                <div className={chipLine ? "flex h-8 items-center" : "contents"}>
                  <span className="flex-1" />
                  <div data-stage-chip className="ml-3 w-max shrink-0 empty:hidden">
                    <FitChip />
                  </div>
                  <span style={{ flex: `0 1000 ${side}px` }} />
                </div>
              </div>
            ) : (
              <span className="absolute bottom-full mb-1 flex" style={{ right: side }}>
                <FitChip />
              </span>
            )}
            <div
              role="group"
              aria-label="Slide"
              data-pick-stage
              tabIndex={0}
              onPointerDown={pickBackground}
              onDoubleClick={startMovePhoto}
              onKeyDown={PageKeys}
              className={cn(
                "relative shrink-0 overflow-hidden rounded bg-black outline-none focus-visible:shadow-focus",
                bgPicked && "ring-2 ring-chalk",
              )}
              style={{ width: pageW, height: pageH, marginLeft: side }}
            >
              <StageVideo />
              <StageCanvas k={k} width={pageW} height={pageH} />
              {edgeGuide && <EdgeGuide />}
              <span
                data-compare-handle
                aria-hidden
                onPointerDown={startCompareDrag}
                className="absolute top-0 bottom-0 z-10 w-6 -translate-x-1/2 cursor-ew-resize"
                style={{ display: "none" }}
              >
                <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-chalk" />
                <span className="absolute top-3 right-4 rounded-chip bg-ink/80 px-2 py-0.5 text-compact text-text">
                  Before
                </span>
                <span className="absolute top-3 left-4 rounded-chip bg-ink/80 px-2 py-0.5 text-compact text-text">
                  After
                </span>
              </span>
              <HitBox id="verse" k={k} />
              <HitBox id="reference" k={k} />
              {hasLabel && <HitBox id="label" k={k} />}
              {hasLogo && <HitBox id="logo" k={k} />}
              <PhotoMover k={k} />
              <PlayLayer />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
