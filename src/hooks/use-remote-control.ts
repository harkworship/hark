import { useEffect } from "react"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import { invoke } from "@tauri-apps/api/core"
import { useBroadcastStore, pickThemeForKind } from "@/stores/broadcast-store"
import { useScheduleStore, scheduleActions } from "@/stores/schedule-store"
import { useSettingsStore } from "@/stores/settings-store"

/**
 * Listens for remote control events from the Rust backend (OSC / HTTP API)
 * and dispatches them to the appropriate Zustand stores.
 *
 * Mount this hook once at the app root level.
 */
export function useRemoteControl() {
  useEffect(() => {
    let cancelled = false
    const unlisteners: UnlistenFn[] = []

    async function setup() {
      // remote:next — advance the LIVE program to the next slide of the live item
      const u1 = await listen("remote:next", () => {
        if (cancelled) return
        scheduleActions.liveAdvance(1)
      })
      unlisteners.push(u1)

      // remote:prev — step the LIVE program back one slide
      const u2 = await listen("remote:prev", () => {
        if (cancelled) return
        scheduleActions.liveAdvance(-1)
      })
      unlisteners.push(u2)

      // remote:theme — switch active theme by name
      const u3 = await listen<string>("remote:theme", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const name = payload?.name as string | undefined
        if (!name) return

        const { themes } = useBroadcastStore.getState()
        const theme = themes.find(
          (t) => t.name.toLowerCase() === name.toLowerCase()
        )
        if (theme) {
          useBroadcastStore.getState().setDefaultTheme("scripture", theme.id)
        }
      })
      unlisteners.push(u3)

      // remote:opacity — set broadcast output opacity
      const u4 = await listen<string>("remote:opacity", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const value = payload?.value as number | undefined
        if (value === undefined) return
        // Opacity is stored on the live verse rendering; for now broadcast
        // store doesn't have a dedicated opacity field — this is a placeholder
        // that can be wired when the broadcast store adds opacity support.
        void value
      })
      unlisteners.push(u4)

      // remote:on_air — true: take the staged item live; false: black the output
      const u5 = await listen<string>("remote:on_air", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const active = payload?.active as boolean | undefined
        if (active === undefined) return
        if (active) scheduleActions.commitLive()
        else useBroadcastStore.getState().clearProgram()
      })
      unlisteners.push(u5)

      // remote:show — take the staged item live
      const u6 = await listen("remote:show", () => {
        if (cancelled) return
        scheduleActions.commitLive()
      })
      unlisteners.push(u6)

      // remote:hide — black the output
      const u7 = await listen("remote:hide", () => {
        if (cancelled) return
        useBroadcastStore.getState().clearProgram()
      })
      unlisteners.push(u7)

      // remote:confidence — set detection confidence threshold
      const u8 = await listen<string>("remote:confidence", (event) => {
        if (cancelled) return
        const payload = parsePayload(event.payload)
        const value = payload?.value as number | undefined
        if (value === undefined) return
        useSettingsStore.getState().setConfidenceThreshold(value)
      })
      unlisteners.push(u8)
    }

    setup()

    // Sync status snapshot to Rust backend periodically for HTTP GET /api/v1/status
    const statusInterval = setInterval(() => {
      syncStatusSnapshot()
    }, 1000)

    return () => {
      cancelled = true
      unlisteners.forEach((fn) => fn())
      clearInterval(statusInterval)
    }
  }, [])
}

/**
 * Push current frontend state to the Rust-managed StatusSnapshot.
 */
function syncStatusSnapshot() {
  const broadcast = useBroadcastStore.getState()
  const schedule = useScheduleStore.getState()
  const settings = useSettingsStore.getState()

  const activeTheme = pickThemeForKind(
    broadcast.themes,
    broadcast.scriptureThemeId,
    broadcast.songThemeId,
    broadcast.programKind,
  )

  invoke("update_remote_status", {
    onAir: broadcast.program !== null,
    activeTheme: activeTheme?.name ?? null,
    liveVerse: broadcast.program?.reference ?? null,
    queueLength: schedule.items.length,
    confidenceThreshold: settings.confidenceThreshold,
  }).catch(() => {
    // Silently ignore — HTTP server may not be running
  })
}

/**
 * Safely parse a JSON string payload from a Tauri event.
 */
function parsePayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (typeof raw === "object" && raw !== null) {
    return raw as Record<string, unknown>
  }
  return null
}
