/**
 * Follows the music for the light behind the words: when the input is open,
 * what the operator is told, and when the room screen gets a new light.
 */
import { invoke } from "@tauri-apps/api/core"
import { reducedMotion } from "@/lib/motion"
import { readPictureColours } from "@/lib/picture-colours"
import { openSettings, useSettingsDialogStore } from "@/lib/settings-dialog"
import {
  SOUND_BACK,
  SOUND_LEVEL,
  SOUND_LOST,
  SOUND_STUCK,
  type SoundStuck,
} from "@/lib/sound-background"
import { useBrandStore } from "@/stores/brand-store"
import {
  behindItem,
  behindTheme,
  behindWords,
  pickThemeForKind,
  programTheme,
  soundFor,
  useBroadcastStore,
  type Behind,
} from "@/stores/broadcast-store"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { SILENCE, togglePaused, useSoundBackground } from "@/stores/sound-background-store"
import type { SoundLevel } from "@/types/sound-background"
import { notify } from "./notify"
import { all, on } from "./tauri"

const LOST = "sound-background-lost"
const STUCK = "sound-background-stuck"

/** What the light sits on now, or the song theme's background while it has nothing on screen. */
export function behindNow(s = useBroadcastStore.getState()): Behind {
  const song = pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, "song")
  return behindWords(s, programTheme(s)) ?? behindTheme(song, null)
}

/** The M key and the button beside Blank. */
export function toggleSoundBackground(): void {
  if (useSettingsStore.getState().soundBackground) return togglePaused()
  notify.info("Sound background is off", {
    id: "sound-background-off",
    detail: "Turn it on in Settings, and this key pauses and resumes it.",
    action: { label: "Open Settings", run: () => openSettings("sound") },
  })
}

const STUCK_WORDS: Record<SoundStuck, string> = {
  busy: "This computer is busy, so Hark put the words first. They are still up.",
  graphics: "This computer's graphics couldn't draw it. The words are still up.",
}

export function startSoundBackground(): () => void {
  /** The input being followed: null is the computer's own, undefined is none. */
  let input: string | null | undefined
  let run = 0
  /** This loss has been told, so the next hymn doesn't tell it again. */
  let told = false

  const inSettings = () => {
    const d = useSettingsDialogStore.getState()
    return d.isOpen && d.activeSection === "sound"
  }
  const onScreen = () =>
    useOutputStore.getState().outputOpen && useBroadcastStore.getState().programSound !== null

  const tellLost = () => {
    if (!useSoundBackground.getState().lost || !onScreen()) return notify.clear(LOST)
    if (told) return
    told = true
    notify.warn("Hark can't hear the music", {
      id: LOST,
      detail:
        "The words are still up and the background is still. Check the mixer lead, or choose another input.",
      action: { label: "Choose input", run: () => openSettings("sound") },
    })
  }

  const lost = (of: number, isLost: boolean) => {
    if (of !== run || input === undefined) return
    if (!isLost) told = false
    useSoundBackground.setState({ lost: isLost })
    tellLost()
  }

  const follow = () => {
    const s = useSettingsStore.getState()
    const { paused, stuck } = useSoundBackground.getState()
    const moving = onScreen() && !paused && !stuck && !reducedMotion()
    const wanted = s.soundBackground && (inSettings() || moving)
    const next = wanted ? (s.soundDeviceId ?? s.audioDeviceId) : undefined
    if (next === input) return tellLost()
    if (next !== undefined && input !== undefined) told = false
    input = next
    const mine = ++run
    useSoundBackground.setState({ following: wanted, lost: false, level: SILENCE })
    tellLost()
    if (next === undefined) {
      void invoke("stop_sound_levels").catch(() => {})
      return
    }
    void invoke("start_sound_levels", { deviceId: next, run: mine }).catch((e: unknown) => {
      console.error("[sound] the music could not be followed", e)
      lost(mine, true)
    })
  }

  /** Give the room the light as it should be now, when that has changed. */
  const relight = () => {
    const s = useBroadcastStore.getState()
    const light = soundFor(s, programTheme(s))
    if (JSON.stringify(light) !== JSON.stringify(s.programSound)) void s.syncProgramToOutput()
  }

  const asked = new Set<string>()
  const readPicture = () => {
    const s = useSettingsStore.getState()
    if (!s.soundBackground || s.soundColours === "own") return
    for (const { picture } of [behindNow(), behindItem(useBroadcastStore.getState())]) {
      if (!picture || asked.has(picture)) continue
      asked.add(picture)
      void readPictureColours(picture).then((colours) =>
        useSoundBackground.setState((now) => ({
          pictures: { ...now.pictures, [picture]: colours },
        })),
      )
    }
  }

  readPicture()
  follow()
  return all([
    on<SoundLevel>(SOUND_LEVEL, (level) => {
      if (inSettings()) useSoundBackground.setState({ level })
    }),
    on<number>(SOUND_LOST, (of) => lost(of, true)),
    on<number>(SOUND_BACK, (of) => lost(of, false)),
    on<SoundStuck>(SOUND_STUCK, (stuck) => {
      // The room may say so once more before its light has gone.
      if (useBroadcastStore.getState().programSound === null) return
      if (useSoundBackground.getState().stuck) return
      useSoundBackground.setState({ stuck })
      notify.warn("The background has stopped moving", {
        id: STUCK,
        detail: STUCK_WORDS[stuck],
        action: { label: "Try again", run: () => useSoundBackground.setState({ stuck: null }) },
      })
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (s.soundBackground && !prev.soundBackground)
        useSoundBackground.setState({ paused: false, stuck: null })
      readPicture()
      relight()
      follow()
    }),
    useBrandStore.subscribe(relight),
    useSoundBackground.subscribe((s, prev) => {
      if (!s.stuck && prev.stuck) notify.clear(STUCK)
      if (s.paused !== prev.paused || s.stuck !== prev.stuck || s.pictures !== prev.pictures)
        relight()
      if (s.paused !== prev.paused || s.stuck !== prev.stuck) follow()
    }),
    useBroadcastStore.subscribe((s, prev) => {
      if (s.programSound !== prev.programSound || s.themes !== prev.themes) readPicture()
      if (!s.programSound !== !prev.programSound) follow()
    }),
    useOutputStore.subscribe((s, prev) => {
      if (s.outputOpen !== prev.outputOpen) follow()
    }),
    useSettingsDialogStore.subscribe(follow),
    () => {
      run++
      if (input !== undefined) void invoke("stop_sound_levels").catch(() => {})
    },
  ])
}
