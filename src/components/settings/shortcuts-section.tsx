import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  ACTIONS,
  ACTION_IDS,
  bindingFromEvent,
  conflictOf,
  formatBinding,
  reservedReason,
  resolveBindings,
  type ActionId,
  type Binding,
} from "@/lib/hotkeys"
import { currentBindings, hotkeys, keyLabel, useBindings } from "@/lib/hotkeys-live"
import { ALT, MOD } from "@/lib/keys"
import { useSettingsDialogStore } from "@/lib/settings-dialog"
import { useSettingsStore } from "@/stores/settings-store"
import { Card, CardHead, Rule, SectionHead } from "./parts"

/** Keys Hark keeps for itself, listed so the operator knows they are there. */
const FIXED: [string, string][] = [
  ["Show Preview on screen", "Space or Enter"],
  ["Go to a desk", `${ALT}1 to ${ALT}9`],
  ["Drop desk changes while editing", "Esc"],
]

/** What the row below the list says: a key Hark keeps, or one another action has. */
type Note = { id: ActionId; text: string; swap?: { binding: Binding; other: ActionId } }

export function ShortcutsSection() {
  const bindings = useBindings()
  const overrides = useSettingsStore((s) => s.hotkeys)
  const recording = useSettingsDialogStore((s) => s.changingKey)
  const [note, setNote] = useState<Note | null>(null)
  const changeButtons = useRef(new Map<ActionId, HTMLButtonElement>())

  const changed = ACTION_IDS.filter((id) => overrides[id] !== undefined)

  // The island can open Settings already waiting for a key, so focus comes to the row.
  useEffect(() => {
    if (recording) changeButtons.current.get(recording)?.focus()
  }, [recording])

  const setRecording = (changingKey: ActionId | null) =>
    useSettingsDialogStore.setState({ changingKey })

  const stop = (id: ActionId) => {
    setRecording(null)
    // The button that asked is still there. Keep focus on it, so Space after
    // a recording does not Take.
    changeButtons.current.get(id)?.focus()
  }

  const record = (id: ActionId, e: KeyboardEvent) => {
    // The keymap and Radix's Esc handling must not see keys meant for this row.
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.repeat) return
    if (e.key === "Escape") {
      setNote(null)
      stop(id)
      return
    }
    if (["Shift", "Control", "Alt", "Meta", "AltGraph"].includes(e.key)) return
    const binding = bindingFromEvent(e)
    if (!binding) {
      setNote({
        id,
        text: "Hark can't use that key. Press a letter, number, arrow or function key.",
      })
      return
    }
    const reason = reservedReason(binding)
    if (reason) {
      setNote({ id, text: reason })
      return
    }
    const now = currentBindings()
    const other = conflictOf(id, binding, now)
    if (other) {
      const taken = `${formatBinding(binding)} already does “${ACTIONS[other].label}”.`
      // With no key to give in return, the other can only go back to its own.
      const own = formatBinding(resolveBindings({})[other])
      if (now[id].key) setNote({ id, text: taken, swap: { binding, other } })
      else if (overrides[other] === undefined) setNote({ id, text: `${taken} Press another key.` })
      else
        setNote({
          id,
          text: `${taken} Swapping puts that back on ${own}.`,
          swap: { binding, other },
        })
      stop(id)
      return
    }
    hotkeys.set(id, binding)
    setNote(null)
    stop(id)
  }

  return (
    <>
      <SectionHead
        title="Shortcuts"
        intro={`Choose the keys you press during a service. A key with no ${MOD.trim()} in it never fires while you type in a field.`}
      />
      <Card>
        <CardHead
          title="Keys"
          aside={
            <Button
              variant="outline"
              size="sm"
              disabled={changed.length === 0}
              onClick={() => {
                hotkeys.resetAll()
                setNote(null)
              }}
            >
              Reset all
            </Button>
          }
        />
        <ul className="flex flex-col">
          {ACTION_IDS.map((id, i) => (
            <li key={id}>
              {i > 0 && <Rule />}
              <Row
                id={id}
                binding={bindings[id]}
                isChanged={overrides[id] !== undefined}
                isRecording={recording === id}
                note={note?.id === id ? note : null}
                buttonRef={(el) => {
                  if (el) changeButtons.current.set(id, el)
                  else changeButtons.current.delete(id)
                }}
                onChange={() => {
                  setNote(null)
                  setRecording(id)
                }}
                onRecord={record}
                onCancel={() => stop(id)}
                onReset={() => {
                  const others = hotkeys.reset(id)
                  const back = others.map(
                    (o) => `“${ACTIONS[o].label}” is back on ${keyLabel(o)} too.`,
                  )
                  setNote(back.length > 0 ? { id, text: back.join(" ") } : null)
                }}
                onSwap={(swap) => {
                  hotkeys.swap(id, swap.binding)
                  setNote(null)
                }}
                onDismiss={() => setNote(null)}
              />
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHead title="Fixed keys" detail="These stay as they are." />
        <dl className="flex flex-col gap-2">
          {FIXED.map(([label, keys]) => (
            <div key={label} className="flex items-center justify-between gap-4">
              <dt className="text-sm text-text-2">{label}</dt>
              <dd>
                <Keycap>{keys}</Keycap>
              </dd>
            </div>
          ))}
        </dl>
      </Card>
    </>
  )
}

function Keycap({ children }: { children: string }) {
  return (
    <kbd className="inline-block rounded-md bg-inset px-2 py-0.5 font-sans text-compact font-semibold text-text ring-1 ring-control-line">
      {children}
    </kbd>
  )
}

interface RowProps {
  id: ActionId
  binding: Binding
  isChanged: boolean
  isRecording: boolean
  note: Note | null
  buttonRef: (el: HTMLButtonElement | null) => void
  onChange: () => void
  onRecord: (id: ActionId, e: KeyboardEvent) => void
  onCancel: () => void
  onReset: () => void
  onSwap: (swap: NonNullable<Note["swap"]>) => void
  onDismiss: () => void
}

function Row({
  id,
  binding,
  isChanged,
  isRecording,
  note,
  buttonRef,
  onChange,
  onRecord,
  onCancel,
  onReset,
  onSwap,
  onDismiss,
}: RowProps) {
  // While recording, this runs before the keymap and before the dialog's Esc.
  useEffect(() => {
    if (!isRecording) return
    const on = (e: KeyboardEvent) => onRecord(id, e)
    window.addEventListener("keydown", on, true)
    return () => window.removeEventListener("keydown", on, true)
  }, [isRecording, id, onRecord])

  const label = ACTIONS[id].label
  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm text-text">{label}</span>
        <div className="flex shrink-0 items-center gap-2">
          {isRecording ? (
            <span
              role="status"
              className="rounded-md bg-inset px-2 py-0.5 text-compact font-semibold text-text-2 ring-1 ring-focus"
            >
              Press the new key
            </span>
          ) : binding.key ? (
            <Keycap>{formatBinding(binding)}</Keycap>
          ) : (
            <span className="text-compact text-text-2">No key</span>
          )}
          <Button
            ref={buttonRef}
            variant="outline"
            size="sm"
            aria-label={isRecording ? `Cancel changing ${label}` : `Change the key for ${label}`}
            onClick={isRecording ? onCancel : onChange}
          >
            {isRecording ? "Cancel" : "Change"}
          </Button>
          {isChanged && !isRecording && (
            <Button variant="ghost" size="sm" aria-label={`Reset ${label}`} onClick={onReset}>
              Reset
            </Button>
          )}
        </div>
      </div>
      {note && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 text-compact text-text-2"
        >
          <span>{note.text}</span>
          {note.swap && (
            <span className="flex shrink-0 gap-2">
              <Button variant="secondary" size="sm" onClick={() => onSwap(note.swap!)}>
                Swap them
              </Button>
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                Keep both as they were
              </Button>
            </span>
          )}
        </div>
      )}
    </div>
  )
}
