import type { LostWhy } from "@/engine/island"
import { displayKey } from "@/engine/screen-watch"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { screenFitNote } from "@/lib/screen-geometry"
import { cn, TALL_HIT } from "@/lib/utils"
import { useBroadcastStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { useSettingsStore } from "@/stores/settings-store"
import { TransitionFields } from "@/components/broadcast/transition-fields"
import { TYPE_OPTIONS, transitionLabel } from "@/lib/transition"
import { DisplayPicker } from "@/components/broadcast/screens-parts"
import {
  NdiLocked,
  NdiNameField,
  NdiPictureFields,
  NdiStatus,
  NdiTrouble,
} from "@/components/settings/ndi-fields"
import { useNdiOutput } from "@/lib/use-ndi-output"
import { NdiCredit } from "@/components/broadcast/ndi-credit"
import type { Displays } from "./use-displays"
import { FieldLabel, Field } from "@/components/settings/parts"
import { fieldClass } from "@/components/ui/input"
import { nameOf } from "@/engine/logo"
import { useLogo } from "@/hooks/use-logo"
import { ChevronRightIcon, InfoIcon, PaletteIcon, TriangleAlertIcon } from "lucide-react"
import { useNdiFeeds } from "@/stores/ndi-store"
import type { TransitionType } from "@/types/transition"
import { useUiStore, type ScreensTab } from "@/stores/ui-store"

/** What to do about a display Hark lost, by why it is lost. */
function lostNote(why: LostWhy, what: string) {
  if (why === "unconfirmed") {
    return `It's connected, but Hark couldn't confirm the ${what} is showing on it. Pick it again here to try again.`
  }
  if (why === "unsure") {
    return `One of two displays with this name went, and Hark can't tell which. Check both, then pick one here.`
  }
  return "Not found. Plug it back in, or pick another display here. Hark puts the picture back when it returns."
}

const SCREEN_NAMES = { main: "Main screen", stage: "Stage screen" } as const

/** Which display a screen goes to, and what to do when it can't be found. */
export function DisplayField({
  screen,
  displays,
}: {
  screen: "main" | "stage"
  displays: Displays
}) {
  const { monitors, desk, looking, unread, lookAgain, pick } = displays
  const { at, missing, why = "missing" } = displays[screen]
  const fit = screen === "main" ? screenFitNote(at?.size) : null
  const other = screen === "main" ? "stage" : "main"
  const otherAt = displays[other].at
  const otherOn = useOutputStore((s) => (other === "main" ? s.outputOpen : s.stageOpen))
  const marks: Record<string, string> = {}
  if (monitors.length > 1) {
    if (otherAt && otherOn) marks[displayKey(otherAt)] = `${SCREEN_NAMES[other]} is here`
    if (desk) marks[desk] = "Hark is here"
  }
  return (
    <div className="flex flex-col gap-2">
      <FieldLabel htmlFor={`screens-display-${screen}`}>Display</FieldLabel>
      <DisplayPicker
        screen={SCREEN_NAMES[screen]}
        monitors={monitors}
        looking={looking}
        unread={unread}
        value={at ? displayKey(at) : ""}
        missing={missing}
        why={why}
        marks={marks}
        onPick={(key) => pick(screen === "main" ? "live" : "stage", key)}
        onLookAgain={lookAgain}
      />
      {missing && (
        <p className="text-compact text-warning">
          {lostNote(why, screen === "main" ? "projector" : "stage screen")}
        </p>
      )}
      {fit && <p className="text-compact text-text-2">{fit}</p>}
      {at && displayKey(at) === desk && (
        <p className="text-compact text-text-2">
          Hark is on this display too. While the {screen} screen is on, it covers Hark. Esc brings
          Hark back.
        </p>
      )}
      {monitors.length === 1 && (
        <div className="flex items-start gap-2 rounded-md bg-inset p-3">
          <InfoIcon className="mt-0.5 size-4 shrink-0 text-text-2" aria-hidden />
          <p className="flex-1 text-compact text-text-2">
            Only this computer&apos;s screen is connected. Plug in a projector or TV, then choose
            Look again.
          </p>
          <Button variant="secondary" size="sm" onClick={lookAgain}>
            Look again
          </Button>
        </div>
      )}
    </div>
  )
}

/** The theme each kind uses on Main, or what the other screens do with looks. */
export function Looks({ screen, onOpenThemes }: { screen: ScreensTab; onOpenThemes: () => void }) {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)

  const themePicker = (id: string, value: string, kind: "scripture" | "song") => (
    <Select
      value={value}
      onValueChange={(v) => useBroadcastStore.getState().setDefaultTheme(kind, v)}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {themes.map((t) => (
          <SelectItem key={t.id} value={t.id}>
            {t.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  return (
    <section className="flex flex-col gap-3" aria-label="Looks">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h4 className="text-sm font-semibold">Looks</h4>
          <p className="text-compact text-text-2">
            {screen === "main"
              ? "The theme each kind uses on the main screen."
              : screen === "stage"
                ? "The stage has one layout made for reading from the platform. It shows the same words as the main screen."
                : "NDI uses the main screen's looks. Slides and video are not sent. Choose See-through to key the words over the camera."}
          </p>
        </div>
        {screen === "main" && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onOpenThemes()
              useBroadcastStore.getState().setDesignerOpen(true)
            }}
          >
            <PaletteIcon />
            Open Themes
          </Button>
        )}
      </div>
      {screen === "main" && (
        <div className="grid grid-cols-3 gap-3">
          <Field id="screens-scripture-theme" label="Scripture">
            {themePicker("screens-scripture-theme", scriptureThemeId, "scripture")}
          </Field>
          <Field id="screens-song-theme" label="Songs">
            {themePicker("screens-song-theme", songThemeId, "song")}
          </Field>
          <LogoField />
        </div>
      )}
    </section>
  )
}

/** The logo's name. It opens the Logo window over this one. */
function LogoField() {
  const logo = useLogo()
  return (
    <Field id="screens-logo" label="Logo">
      <button
        id="screens-logo"
        type="button"
        aria-haspopup="dialog"
        onClick={() => useUiStore.getState().openLogo()}
        className={cn(fieldClass, "flex h-10 cursor-pointer items-center gap-2 text-left")}
      >
        <span className="min-w-0 flex-1 truncate">
          {logo ? nameOf(logo.item) : "Choose a logo"}
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-text-2" />
      </button>
    </Field>
  )
}

/** How video, pictures and slides come onto Main. Scripture and songs use their theme's. */
export function TransitionField() {
  const defaultTransition = useSettingsStore((s) => s.defaultTransition)
  const setTransition = (patch: Partial<typeof defaultTransition>) =>
    useSettingsStore.getState().setDefaultTransition({
      ...useSettingsStore.getState().defaultTransition,
      ...patch,
    })
  return (
    <div className="flex min-w-0 flex-col gap-2 short:gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor="screens-transition">
          Video, pictures and slides come in with
        </FieldLabel>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              className={cn(TALL_HIT, "-my-1 shrink-0 short:after:-inset-y-1")}
            >
              More
              <span className="sr-only"> transition settings</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <TransitionFields hideType value={defaultTransition} onChange={setTransition} />
          </PopoverContent>
        </Popover>
      </div>
      <Select
        value={defaultTransition.type}
        onValueChange={(v) => setTransition({ type: v as TransitionType })}
      >
        <SelectTrigger id="screens-transition" className="w-full">
          <SelectValue>{transitionLabel(defaultTransition)}</SelectValue>
        </SelectTrigger>
        <SelectContent position="popper">
          {TYPE_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-compact text-text-3">
        Slides with their own transition keep it. Scripture and songs use their theme&apos;s.
      </p>
    </div>
  )
}

/** The on and off switch of the stage NDI feed. */
function StageFeedSwitch() {
  const { cfg, toggle } = useNdiOutput("stage")
  return (
    <Switch aria-labelledby="screens-ndi-stage" checked={cfg.enabled} onCheckedChange={toggle} />
  )
}

/**
 * NDI: the main picture's source name and size, and the stage display as a
 * second source most churches never turn on. That one says when it is on or
 * in trouble, so it is never on unseen.
 */
export function NdiFields() {
  const stageFeed = useNdiFeeds((s) => s.stage)
  const stageTrouble = !!stageFeed.error || stageFeed.unknown
  const stageOn = useNdiOutput("stage").cfg.enabled
  return (
    <>
      <NdiTrouble id="audience" className="gap-1.5 short:gap-1" />
      <NdiNameField id="audience" label="Name on the network" />
      <div className="grid grid-cols-2 gap-3">
        <NdiPictureFields id="audience" />
      </div>
      <NdiLocked id="audience" />
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="self-start">
            {stageTrouble && <TriangleAlertIcon className="text-warning" aria-hidden />}
            {stageOn && !stageTrouble && (
              <span aria-hidden className="size-1.5 rounded-full bg-action" />
            )}
            Stage display feed
            <span className="sr-only">{stageOn ? ", on" : ""}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          className="max-h-(--radix-popover-content-available-height) w-[420px] max-w-[90vw] overflow-y-auto"
        >
          <div className="flex items-center justify-between gap-3">
            <span id="screens-ndi-stage" className="text-sm font-semibold text-text">
              Also send the stage display
            </span>
            <StageFeedSwitch />
          </div>
          <NdiStatus id="stage" />
          <div className="grid grid-cols-2 gap-3">
            <NdiNameField id="stage" />
            <NdiPictureFields id="stage" />
          </div>
          <NdiLocked id="stage" />
        </PopoverContent>
      </Popover>
      <NdiCredit className="text-2xs text-text-3" />
    </>
  )
}
