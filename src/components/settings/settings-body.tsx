import type { ComponentType, SVGProps } from "react"
import {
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
} from "lucide-react"
import { CloudGlyph } from "@/components/ui/marks"
import { useSettingsDialogStore, type SettingsSection } from "@/lib/settings-dialog"
import { anyRejected, useServiceKeys } from "@/lib/service-keys"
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

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const SECTIONS: Record<SettingsSection, { name: string; icon: Icon; body: ComponentType }> = {
  audio: { name: "Microphone", icon: MicIcon, body: MicrophoneSection },
  speech: { name: "Speech to text", icon: ListIcon, body: SpeechSection },
  bible: { name: "Bible version", icon: BookOpenIcon, body: BibleSection },
  detection: { name: "Verse detection", icon: SparklesIcon, body: DetectionSection },
  words: { name: "Words on screen", icon: TypeIcon, body: WordsSection },
  remote: { name: "Remote control", icon: SmartphoneIcon, body: RemoteSection },
  ndi: { name: "Video feed", icon: MonitorIcon, body: VideoSection },
  cloud: { name: "Hark Cloud", icon: CloudGlyph, body: CloudSection },
  "api-keys": { name: "Service keys", icon: KeyRoundIcon, body: KeysSection },
  shortcuts: { name: "Shortcuts", icon: KeyboardIcon, body: ShortcutsSection },
  help: { name: "Help", icon: InfoIcon, body: HelpSection },
}

const ORDER = Object.keys(SECTIONS) as SettingsSection[]

/**
 * The list of sections and the chosen one. All of them load together the first
 * time Settings opens, so moving between sections never waits.
 */
export function SettingsBody() {
  const active = useSettingsDialogStore((s) => s.activeSection)
  const Body = SECTIONS[active].body

  return (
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
