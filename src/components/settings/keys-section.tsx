import { useId, useRef, useState, type ReactNode, type RefObject } from "react"
import { invoke } from "@tauri-apps/api/core"
import { CheckIcon, EyeIcon, EyeOffIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { keyTail, serviceKeys, useServiceKeys, type KeyService } from "@/lib/service-keys"
import { cn } from "@/lib/utils"
import { keepFocus } from "@/engine/keymap"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, CardHead, FieldLabel, SectionHead } from "./parts"

const MODELS: [string, string][] = [
  ["anthropic/claude-haiku-4.5", "Quick · Claude Haiku 4.5"],
  ["anthropic/claude-sonnet-4.5", "Careful · Claude Sonnet 4.5"],
  ["openai/gpt-5-mini", "Quick · GPT-5 mini"],
]

/** Stable, so the button is focused once when it appears and not on every render. */
const focus = (el: HTMLElement | null) => el?.focus()

const NAME: Record<KeyService, string> = { deepgram: "Deepgram", openrouter: "OpenRouter" }

/** Dots for all but the last four characters, so two keys can be told apart. */
const mask = (key: string) =>
  `${"•".repeat(Math.max(4, Math.min(24, key.length - 4)))} ${keyTail(key)}`

export function KeysSection() {
  return (
    <>
      <SectionHead
        title="Service keys"
        intro="Keys let Hark use online services. Treat them like passwords and keep them private."
      />
      <Card>
        <KeyHead service="deepgram" />
        <KeyField service="deepgram" />
        <NoKeyYet service="deepgram" />
      </Card>
      <Card>
        <CardHead
          title="Sermon summaries (optional)"
          detail="Uses OpenRouter to write a short summary of the sermon as it goes."
        />
        <div className="grid grid-cols-[minmax(0,1fr)_240px] items-start gap-4">
          <KeyField service="openrouter" />
          <SummaryModel />
        </div>
        <NoKeyYet service="openrouter" />
      </Card>
    </>
  )
}

function KeyHead({ service }: { service: KeyService }) {
  const saved = useSaved(service) !== null
  return (
    <CardHead
      title={NAME[service]}
      detail="Turns the sermon into words when Speech to text is set to Online."
      aside={saved && <Connected />}
    />
  )
}

function Connected() {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-text-2">
      <CheckIcon className="size-4" aria-hidden />
      Connected
    </span>
  )
}

const useSaved = (service: KeyService) =>
  useSettingsStore((s) => (service === "deepgram" ? s.deepgramApiKey : s.openrouterApiKey))

/**
 * One key: the saved key masked, or a field for a new one. A new key is saved
 * only once its service accepts it, and until then the saved key stays in use.
 * The key stays hidden until the operator presses Show key, and hides again
 * whenever the field switches between the saved key and a new one. First
 * launch setup uses it too, with a quiet Check key while another step leads.
 */
export function KeyField({ service, quiet = false }: { service: KeyService; quiet?: boolean }) {
  const saved = useSaved(service)
  const { status, draft } = useServiceKeys((s) => s[service])
  const entering = status !== "idle" || saved === null
  const checking = status === "checking"
  // Setup and Settings can both show a field for the same service, so the
  // ids are made per field.
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const label = saved && entering ? `New ${NAME[service]} key` : `${NAME[service]} key`

  const [shown, setShown] = useState(false)
  // Accepting, cancelling or removing a key hides it again.
  const mode = entering ? "new" : saved
  const [shownFor, setShownFor] = useState(mode)
  // Remove key asks once more before the saved key goes.
  const [removing, setRemoving] = useState(false)
  if (shownFor !== mode) {
    setShownFor(mode)
    setShown(false)
    setRemoving(false)
  }

  // Each paste from the clipboard gets a number, so only the latest one counts.
  const lastPaste = useRef(0)
  const pasteNew = async () => {
    const paste = ++lastPaste.current
    const before = useServiceKeys.getState()[service]
    // Reading the clipboard can be refused. Then the field waits for Ctrl+V.
    const text = (await navigator.clipboard.readText().catch(() => "")).trim()
    // Keep current key, typing or another paste while the clipboard was read wins.
    if (paste !== lastPaste.current || useServiceKeys.getState()[service] !== before) return
    serviceKeys.edit(service, text)
    input.current?.focus()
    if (text) void serviceKeys.check(service, text)
  }

  const check = () => void serviceKeys.check(service)
  // Replace, Remove and Check key go away once pressed, so focus moves to the
  // key field that stays. Without this it drops to the page, where the next
  // Space is Take.
  const toField = () => {
    if (input.current) keepFocus(input.current)
  }
  const value = entering ? draft : (saved ?? "")

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex items-center gap-2">
        <Input
          ref={input}
          id={id}
          data-key-service={service}
          // A new key is a password field. The saved key shows as dots and its
          // last four characters, so two keys can be told apart.
          type={entering && !shown ? "password" : "text"}
          autoComplete="off"
          spellCheck={false}
          placeholder="Paste your key here"
          readOnly={!entering || checking}
          aria-invalid={status === "rejected" || undefined}
          aria-describedby={`${id}-status`}
          value={entering || shown ? value : mask(value)}
          onChange={(e) => serviceKeys.type(service, e.target.value)}
          onPaste={(e) => {
            if (!entering || checking) return
            const text = e.clipboardData.getData("text").trim()
            if (!text) return
            e.preventDefault()
            void serviceKeys.check(service, text)
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && entering) check()
          }}
          className={cn("flex-1 font-mono", checking && "opacity-60")}
        />
        {value && !checking && (
          <Button
            variant="outline"
            size="icon"
            aria-label={shown ? "Hide key" : "Show key"}
            aria-pressed={shown}
            onClick={() => setShown(!shown)}
          >
            {shown ? <EyeOffIcon /> : <EyeIcon />}
          </Button>
        )}
        {!entering && removing ? (
          <>
            <span className="text-[13px] font-medium text-text">Remove this key?</span>
            <Button
              variant="outline"
              className="text-warning"
              onClick={() => {
                toField()
                serviceKeys.remove(service)
              }}
            >
              Remove
            </Button>
            {/* Where Remove key was, so a double click keeps the key. */}
            <Button variant="outline" ref={focus} onClick={() => setRemoving(false)}>
              Keep key
            </Button>
          </>
        ) : !entering ? (
          <>
            <Button
              variant="outline"
              onClick={() => {
                toField()
                serviceKeys.edit(service)
              }}
            >
              Replace key
            </Button>
            <Button variant="outline" onClick={() => setRemoving(true)}>
              Remove key
            </Button>
          </>
        ) : status === "rejected" ? (
          <Button onClick={() => void pasteNew()}>Paste new key</Button>
        ) : (
          <Button
            variant={quiet ? "secondary" : "default"}
            disabled={checking || !draft.trim()}
            onClick={() => {
              toField()
              check()
            }}
          >
            Check key
          </Button>
        )}
      </div>
      <KeyStatusLine service={service} id={`${id}-status`} field={input} />
    </div>
  )
}

function KeyStatusLine({
  service,
  id,
  field,
}: {
  service: KeyService
  id: string
  field: RefObject<HTMLInputElement | null>
}) {
  const saved = useSaved(service)
  const status = useServiceKeys((s) => s[service].status)
  const current = saved ? `Current key ••••${keyTail(saved)}` : null

  const line = (() => {
    switch (status) {
      case "checking":
        return (
          <span className="flex items-center gap-2">
            <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
            Checking the new key.
            {current && ` ${current} is still in use.`}
          </span>
        )
      case "rejected":
        return (
          <span className="flex items-start gap-2">
            <TriangleAlertIcon className="mt-px size-4 shrink-0 text-warning" aria-hidden />
            <span className="flex flex-col">
              <span className="text-text">
                {saved
                  ? "New key rejected. Your current key is still connected."
                  : `${NAME[service]} rejected this key.`}
              </span>
              <span>Copy the key again, then press Paste new key.</span>
            </span>
          </span>
        )
      case "unreachable":
        return <Warning>Couldn't reach {NAME[service]}. Check the internet connection.</Warning>
      case "error":
        return (
          <Warning>
            {NAME[service]} answered with an error, so the key wasn't checked. Try again in a
            minute.
          </Warning>
        )
      case "editing":
        return saved ? `${current} stays in use until the new key passes.` : null
      case "idle":
        return saved ? "Hark is using this key." : null
    }
  })()

  return (
    <div className="flex min-h-5 items-start justify-between gap-4">
      <p id={id} role="status" className="text-[13px] text-text-2">
        {line}
      </p>
      {saved && status !== "idle" && status !== "checking" && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            // This button goes too. Focus moves to the key field.
            if (field.current) keepFocus(field.current)
            serviceKeys.cancel(service)
          }}
        >
          Keep current key
        </Button>
      )}
    </div>
  )
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-start gap-2">
      <TriangleAlertIcon className="mt-px size-4 shrink-0 text-warning" aria-hidden />
      <span>{children}</span>
    </span>
  )
}

function SummaryModel() {
  const hasKey = useSettingsStore((s) => s.openrouterApiKey !== null)
  const model = useSettingsStore((s) => s.summaryModel)
  const setModel = useSettingsStore((s) => s.setSummaryModel)
  const known = MODELS.some(([id]) => id === model)

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <FieldLabel htmlFor="summary-model">Summary model</FieldLabel>
      <Select value={model} onValueChange={setModel} disabled={!hasKey}>
        <SelectTrigger id="summary-model" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {MODELS.map(([id, label]) => (
            <SelectItem key={id} value={id}>
              {label}
            </SelectItem>
          ))}
          {!known && <SelectItem value={model}>{model}</SelectItem>}
        </SelectContent>
      </Select>
      {!hasKey && <p className="text-[13px] text-text-2">Choose a model once a key is in.</p>}
    </div>
  )
}

const GET_ONE: Record<KeyService, { site: string; after: string }> = {
  deepgram: { site: "console.deepgram.com", after: ", under API Keys." },
  openrouter: {
    site: "openrouter.ai",
    after: ", under Keys. Summaries stay off until a key is in.",
  },
}

function NoKeyYet({ service }: { service: KeyService }) {
  const saved = useSaved(service)
  if (saved) return null
  const { site, after } = GET_ONE[service]
  return (
    <p className="text-[13px] text-text-2">
      <span className="font-semibold text-text">No key yet?</span> Get one at{" "}
      <button
        type="button"
        onClick={() => void invoke("open_key_page", { service })}
        className="cursor-pointer rounded-sm font-semibold text-action outline-none hover:underline focus-visible:shadow-focus"
      >
        {site}
      </button>
      {after}
    </p>
  )
}
