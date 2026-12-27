import type { ComponentType, SVGProps } from "react"
import {
  AudioWaveformIcon,
  BookOpenIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  ListIcon,
  MicIcon,
  MonitorIcon,
  SmartphoneIcon,
  SparklesIcon,
  TypeIcon,
  XIcon,
} from "lucide-react"
import { loadLater } from "@/components/load-later"
import { Button } from "@/components/ui/button"
import { CloudGlyph } from "@/components/ui/marks"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  restoreSettingsFocus,
  useSettingsDialogStore,
  type SettingsSection,
} from "@/lib/settings-dialog"
import { anyRejected, serviceKeys, useServiceKeys, type KeyService } from "@/lib/service-keys"
import { cn } from "@/lib/utils"
import { BibleSection } from "./bible-section"
import { CloudSection } from "./cloud-section"
import { DetectionSection } from "./detection-section"
import { HelpSection } from "./help-section"
import { KeysSection } from "./keys-section"
import { SECTION_TITLE } from "./parts"
import { MicrophoneSection } from "./microphone-section"
import { RemoteSection } from "./remote-section"
import { ShortcutsSection } from "./shortcuts-section"
import { SpeechSection } from "./speech-section"
import { VideoSection } from "./video-section"
import { WordsSection } from "./words-section"

const SoundSection = loadLater(() => import("./sound-section").then((m) => m.SoundSection))

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const SECTIONS: Record<SettingsSection, { name: string; icon: Icon; body: ComponentType }> = {
  audio: { name: "Microphone", icon: MicIcon, body: MicrophoneSection },
  speech: { name: "Speech to text", icon: ListIcon, body: SpeechSection },
  bible: { name: "Bible version", icon: BookOpenIcon, body: BibleSection },
  detection: { name: "Verse detection", icon: SparklesIcon, body: DetectionSection },
  words: { name: "Words on screen", icon: TypeIcon, body: WordsSection },
  sound: { name: "Sound background", icon: AudioWaveformIcon, body: SoundSection },
  remote: { name: "Remote control", icon: SmartphoneIcon, body: RemoteSection },
  ndi: { name: "Video feed", icon: MonitorIcon, body: VideoSection },
  cloud: { name: "Hark Cloud", icon: CloudGlyph, body: CloudSection },
  "api-keys": { name: "Service keys", icon: KeyRoundIcon, body: KeysSection },
  shortcuts: { name: "Shortcuts", icon: KeyboardIcon, body: ShortcutsSection },
  help: { name: "Help", icon: InfoIcon, body: HelpSection },
}

const ORDER = Object.keys(SECTIONS) as SettingsSection[]

/**
 * Settings: a list of sections on the left and the chosen one on the right.
 * Every change saves as it is made, except service keys, which save once the
 * service accepts them.
 */
export function SettingsDialog() {
  const open = useSettingsDialogStore((s) => s.isOpen)
  const active = useSettingsDialogStore((s) => s.activeSection)
  const Body = SECTIONS[active].body

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) useSettingsDialogStore.getState().closeSettings()
      }}
    >
      <DialogContent
        showCloseButton={false}
        flush
        onCloseAutoFocus={(e) => {
          if (restoreSettingsFocus()) e.preventDefault()
        }}
        onEscapeKeyDown={(e) => {
          // Radix sees Esc before the key field does. In a key being edited,
          // Esc drops the edit and leaves Settings open.
          const target = e.target instanceof Element ? e.target : null
          const service = target?.closest("[data-key-service]")?.getAttribute("data-key-service")
          if (!service || useServiceKeys.getState()[service as KeyService].status === "idle") return
          e.preventDefault()
          serviceKeys.cancel(service as KeyService)
        }}
        // The notices row sits under the footer. The body gives up the height.
        className="grid h-[min(680px,calc(100vh-2rem))] w-[960px] grid-rows-[auto_minmax(0,1fr)_auto_auto] bg-ink sm:max-w-[min(960px,calc(100%-2rem))] short:h-[min(680px,calc(100vh-1rem))]"
      >
        <header className="flex h-16 items-center justify-between border-b border-hairline pr-3 pl-6 tight:h-14">
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription className="sr-only">
            Microphone, speech, Bible, detection, words on screen, sound background, remote control,
            video feed, Hark Cloud, keys, shortcuts and help.
          </DialogDescription>
          <DialogClose asChild>
            <Button variant="outline" size="icon" aria-label="Close">
              <XIcon />
            </Button>
          </DialogClose>
        </header>

        <div className="grid min-h-0 grid-cols-[232px_minmax(0,1fr)]">
          <Nav active={active} />
          {/* A section of its own each time, so the next one starts at its top. */}
          <section
            key={active}
            aria-labelledby={SECTION_TITLE}
            className="flex min-h-0 flex-col gap-5 overflow-y-auto px-7 pt-6 pb-8 short:gap-3 short:pt-4 short:pb-5 tight:pb-4"
          >
            <Body />
          </section>
        </div>

        <footer className="flex h-16 items-center justify-between gap-4 border-t border-hairline pr-3 pl-6 text-compact text-text-2 tight:h-14">
          <p>
            {active === "api-keys"
              ? "Keys save once Hark has checked them. Everything else saves as you change it."
              : "Changes save as you make them"}
            <span aria-hidden> · </span>
            <kbd className="font-sans font-semibold text-text">Esc</kbd> Close
          </p>
          <DialogClose asChild>
            <Button variant="outline">Done</Button>
          </DialogClose>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

function Nav({ active }: { active: SettingsSection }) {
  const rejected = useServiceKeys(anyRejected)
  const choose = useSettingsDialogStore((s) => s.setActiveSection)

  return (
    <nav
      aria-label="Settings sections"
      className="min-h-0 overflow-y-auto border-r border-hairline p-3"
    >
      <ul className="flex flex-col gap-0.5">
        {ORDER.map((id) => {
          const { name, icon: Icon } = SECTIONS[id]
          const current = id === active
          const warn = id === "api-keys" && rejected
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={current ? "page" : undefined}
                onClick={() => choose(id)}
                className={cn(
                  "flex h-10 w-full cursor-pointer items-center gap-3 rounded-full px-3 text-left text-sm font-medium text-text transition-colors duration-(--duration-fast) outline-none focus-visible:shadow-focus tight:h-9",
                  current ? "bg-chalk font-semibold text-ink" : "hover:bg-control-hover",
                )}
              >
                <Icon className="size-[18px] shrink-0" aria-hidden />
                <span className="flex-1">{name}</span>
                {warn && (
                  <>
                    <span
                      aria-hidden
                      className="size-3 rounded-full bg-warning ring-2 ring-ink/80"
                    />
                    <span className="sr-only">, a new key was rejected</span>
                  </>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
