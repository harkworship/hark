import { useIsland, type LostWhy } from "./island"
import { isHeld, roomSees, useBroadcastStore } from "@/stores/broadcast-store"
import { roomShowsRetained, useOutputStore } from "@/stores/output-store"
import { useNdiFeeds, useNdiStore, type NdiFeed } from "@/stores/ndi-store"
import { useStageStore } from "@/lib/stage-sync"
import { useUiStore } from "@/stores/ui-store"
import { displayLabel, useDisplayLabels } from "@/lib/display-labels"

export type ScreenName = "main" | "stage" | "ndi"

/** The dot beside a status: red is on air, white is on, grey is off, amber is wrong. */
export type Dot = "live" | "on" | "off" | "warn"

export interface ScreenRow {
  screen: ScreenName
  /** What its switch shows. A lost screen stays on. */
  on: boolean
  dot: Dot
  status: string
  problem: boolean
  /** The display that went away, for a lost Main or Stage. */
  lost: string | null
  /** Why it is lost, as the display watch said. */
  lostWhy?: LostWhy
}

export interface StatusInput {
  main: {
    open: boolean
    /** The name of its display while it is lost. */
    lost: string | null
    lostWhy?: LostWhy
    /** Something reaches the room: Program, or a frame the room kept. */
    onAir: boolean
    /** Blank is holding what was up. */
    blanked: boolean
    /** The display it shows on, if Hark knows its name. */
    display: string | null
  }
  stage: {
    open: boolean
    lost: string | null
    lostWhy?: LostWhy
    message: boolean
    display: string | null
  }
  ndi: {
    enabled: boolean
    sourceName: string
    feed: Pick<NdiFeed, "on" | "unknown" | "error" | "busy" | "failed">
  }
}

const withDisplay = (state: string, display: string | null) =>
  display ? `${state} · ${display}` : state

/** Waiting is for a display that is gone. One that is there, or may be, needs a look. */
export const lostStatus = (name: string, why: LostWhy = "missing") =>
  why === "missing" ? `Waiting for ${name}` : `Check ${name}`

/** What each screen says about itself, for the menu, the setup rail and the top bar. */
export function screenRows({ main, stage, ndi }: StatusInput): ScreenRow[] {
  const row = (r: Omit<ScreenRow, "lost"> & { lost?: string | null }): ScreenRow => ({
    lost: null,
    ...r,
  })

  const mainRow = main.lost
    ? row({
        screen: "main",
        on: true,
        dot: "warn",
        status: lostStatus(main.lost, main.lostWhy),
        problem: true,
        lost: main.lost,
        lostWhy: main.lostWhy,
      })
    : !main.open
      ? row({ screen: "main", on: false, dot: "off", status: "Off", problem: false })
      : row({
          screen: "main",
          on: true,
          dot: main.onAir ? "live" : "on",
          status: withDisplay(
            main.onAir ? "On air" : main.blanked ? "Blanked" : "On",
            main.display,
          ),
          problem: false,
        })

  const stageRow = stage.lost
    ? row({
        screen: "stage",
        on: true,
        dot: "warn",
        status: lostStatus(stage.lost, stage.lostWhy),
        problem: true,
        lost: stage.lost,
        lostWhy: stage.lostWhy,
      })
    : !stage.open
      ? row({ screen: "stage", on: false, dot: "off", status: "Off", problem: false })
      : row({
          screen: "stage",
          on: true,
          dot: "on",
          status: stage.message ? "On · Message showing" : withDisplay("On", stage.display),
          problem: false,
        })

  const { feed, enabled, sourceName } = ndi
  const ndiRow = feed.unknown
    ? row({
        screen: "ndi",
        on: enabled,
        dot: "warn",
        status: "May still be on",
        problem: true,
      })
    : feed.error && !feed.on
      ? row({
          screen: "ndi",
          on: enabled,
          dot: "warn",
          status: "Couldn't start",
          problem: true,
        })
      : feed.on && feed.failed === "stop" && feed.error && !enabled && !feed.busy
        ? row({
            screen: "ndi",
            on: false,
            dot: "warn",
            status: "Couldn't stop",
            problem: true,
          })
        : feed.on
          ? row({
              screen: "ndi",
              on: enabled,
              dot: "on",
              status: enabled ? `Sending as ${sourceName}` : "Stopping",
              problem: false,
            })
          : enabled && feed.busy
            ? row({ screen: "ndi", on: true, dot: "on", status: "Starting", problem: false })
            : row({
                screen: "ndi",
                on: enabled,
                dot: "off",
                status: `Off · ${sourceName}`,
                problem: false,
              })

  return [mainRow, stageRow, ndiRow]
}

/** The head line of the menu: how many are on, and how many need attention. */
export function screenSummary(rows: ScreenRow[]): { onCount: number; problems: number } {
  return {
    onCount: rows.filter((r) => r.on).length,
    problems: rows.filter((r) => r.problem).length,
  }
}

/** The row for each screen, live. */
export function useScreenRows(): ScreenRow[] {
  const lost = useIsland((s) => s.screenLost)
  const lostOf = (screen: "live" | "stage") => lost?.screens.find((l) => l.screen === screen)
  const outputOpen = useOutputStore((s) => s.outputOpen)
  const stageOpen = useOutputStore((s) => s.stageOpen)
  const retained = useOutputStore(roomShowsRetained)
  useDisplayLabels() // names the backend learns redraw the rows
  const name = (n: string | null) => n && displayLabel(n, n)
  const liveName = name(useOutputStore((s) => s.shownOn.live?.name ?? s.monitor?.name ?? null))
  const stageName = name(
    useOutputStore((s) => s.shownOn.stage?.name ?? s.stageMonitor?.name ?? null),
  )
  const onAir = useBroadcastStore(roomSees)
  const held = useBroadcastStore(isHeld)
  const message = useStageStore((s) => s.message !== "")
  const ndi = useNdiStore((s) => s.audience)
  const feed = useNdiFeeds((s) => s.audience)
  return screenRows({
    main: {
      open: outputOpen,
      lost: lostOf("live")?.name ?? null,
      lostWhy: lostOf("live")?.why,
      onAir: onAir || retained,
      blanked: !onAir && held,
      display: liveName,
    },
    stage: {
      open: stageOpen,
      lost: lostOf("stage")?.name ?? null,
      lostWhy: lostOf("stage")?.why,
      message,
      display: stageName,
    },
    ndi: { enabled: ndi.enabled, sourceName: ndi.sourceName, feed },
  })
}

export const SCREEN_NAMES: Record<ScreenName, string> = {
  main: "Main screen",
  stage: "Stage screen",
  ndi: "NDI stream",
}

/** The first screen with a problem, else Main. */
export function firstProblem(rows: ScreenRow[]): ScreenName {
  return rows.find((r) => r.problem)?.screen ?? "main"
}

/** Opens the setup window on a screen, and the menu closes behind it. */
export function setUpScreen(screen: ScreenName) {
  useUiStore.getState().openScreens(screen)
}
