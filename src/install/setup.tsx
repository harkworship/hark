import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import { Channel, invoke } from "@tauri-apps/api/core"
import { Button } from "@/components/ui/button"
import { ART, ROUND } from "./round"
import { said, scenes, type Platform } from "./scenes"

export interface About {
  platform: Exclude<Platform, "windows">
  remove: boolean
  version: string
  megabytes: number
  installed: { version: string; is: "same" | "newer" | "older" } | null
  terms: boolean
  in_place: boolean
}

interface Progress {
  percent: number
  part: keyof typeof PARTS
}

type Fault =
  | { kind: "still-open" }
  | { kind: "no-room"; megabytes: number }
  | { kind: "no-folder" }
  | { kind: "not-saved" }
  | { kind: "not-opened" }

type Files = "kept" | "deleted" | { left: string }

type Page =
  | { at: "start" }
  | { at: "working"; now: Progress | null }
  | { at: "done" }
  | { at: "removed"; files: Files }
  | { at: "fault"; fault: Fault; retry: () => void }

const PARTS = {
  hark: "Copying Hark",
  verses: "Copying the part that finds verses",
  bibles: "Copying the Bibles and hymnals",
  finishing: "Finishing",
}
/** What an installed Hark says when nobody can tell its version. */
const UNKNOWN = "0.0.0"
const KEPT = "Your songs, schedules, slides and settings are kept."

/** Faults that leave Hark's file as it was, so it can still be opened. */
const INSTALLING = new Set<Fault["kind"]>(["no-room", "no-folder", "not-saved"])

const close = () => void invoke("setup_close")

/** Hark's installer on Mac and Linux. Windows has src-tauri/windows/installer.nsi. */
export function SetupWindow({ about }: { about: About }) {
  const [page, setPage] = useState<Page>({ at: "start" })
  const [deleteFiles, setDeleteFiles] = useState(false)

  /** Runs `work`, and shows what went wrong when it can't. */
  const attempt = async (work: () => Promise<Page | void>) => {
    try {
      const next = await work()
      if (next) setPage(next)
    } catch (error) {
      const fault = (error as Fault | null)?.kind
        ? (error as Fault)
        : { kind: "not-saved" as const }
      setPage({ at: "fault", fault, retry: () => void attempt(work) })
    }
  }
  const install = () =>
    void attempt(async () => {
      setPage({ at: "working", now: null })
      const progress = new Channel<Progress>()
      progress.onmessage = (now) =>
        setPage((page) => (page.at === "working" ? { at: "working", now } : page))
      await invoke("setup_install", { progress })
      return { at: "done" }
    })
  const remove = () =>
    void attempt(async () => ({
      at: "removed",
      files: await invoke("setup_remove", { deleteFiles }),
    }))
  const open = () => void attempt(() => invoke("setup_open"))
  const openInPlace = () => void attempt(() => invoke("setup_open_in_place"))

  switch (page.at) {
    case "start":
      return about.remove ? (
        <Shell
          about={about}
          scene="REMOVE"
          heading={deleteFiles ? "Your files go too" : "Your files stay here"}
          line={
            deleteFiles
              ? "Songs, schedules, slides and settings are deleted."
              : "Songs, schedules, slides and settings are kept."
          }
          more={
            <label className="flex cursor-pointer items-center gap-[8px] text-compact">
              <input
                type="checkbox"
                className="not-checked:border-on-canvas not-checked:bg-transparent"
                checked={deleteFiles}
                onChange={(event) => setDeleteFiles(event.target.checked)}
              />
              Delete them too. This can't be undone.
            </label>
          }
          quiet={["Cancel", close]}
          main={["Remove Hark", remove]}
        />
      ) : (
        <Start
          about={about}
          attempt={attempt}
          install={install}
          open={open}
          openInPlace={openInPlace}
        />
      )
    case "working":
      return <Working about={about} now={page.now} />
    case "done":
      return about.installed ? (
        <Shell
          about={about}
          scene={about.installed.is === "older" ? "UPDATED" : "READY_PLAIN"}
          heading={`Version ${about.version}`}
          line={KEPT}
          quiet={["Close", close]}
          main={["Open Hark", open]}
        />
      ) : (
        <Shell
          about={about}
          scene="READY"
          heading="Next, set up Hark"
          line="Choose a microphone and how Hark hears, practise the keys, then try a verse."
          quiet={["Close", close]}
          main={["Open Hark", open]}
        />
      )
    case "removed":
      return <Shell about={about} scene="REMOVED" {...gone(page.files)} main={["Close", close]} />
    case "fault":
      return (
        <Shell
          about={about}
          {...explain(page.fault, about)}
          quiet={
            about.in_place && !about.remove && INSTALLING.has(page.fault.kind)
              ? ["Just open it", openInPlace]
              : ["Close", close]
          }
          main={["Try again", page.retry]}
        />
      )
  }
}

function gone(files: Files) {
  if (files === "kept")
    return {
      heading: "Your files are still here",
      line: "Songs, schedules, slides and settings are kept in case you install Hark again.",
    }
  if (files === "deleted")
    return {
      heading: "Your files are gone too",
      line: "Songs, schedules, slides and settings were deleted.",
    }
  return {
    heading: "Some of your files are left",
    line: `They couldn't be deleted. They're in ${files.left}`,
  }
}

const place = (about: About) =>
  about.platform === "macos" ? "your Applications folder" : "your apps menu"

function explain(fault: Fault, about: About) {
  const mac = about.platform === "macos"
  switch (fault.kind) {
    case "still-open":
      return { scene: "STILL_OPEN", heading: "Close Hark yourself", line: "Then try again." }
    case "no-room":
      return {
        scene: "NO_ROOM",
        heading: `Free up ${fault.megabytes} MB`,
        line: "Delete or move some files, then try again.",
      }
    case "no-folder":
      return mac
        ? {
            scene: "NO_FOLDER",
            heading: "Use an admin account",
            line: "Sign in to this Mac with one, then open Hark Setup again.",
          }
        : {
            scene: "NO_FOLDER",
            heading: "Check your home folder",
            line: "Hark goes in ~/.local/lib and ~/.local/share. Make sure you can save there, then try again.",
          }
    case "not-opened":
      return {
        scene: about.remove ? "REMOVE" : "START",
        heading: "That didn't open",
        line: "Try again. If it still won't, restart this computer.",
      }
    case "not-saved":
      if (about.remove)
        return {
          scene: "REMOVE",
          heading: "Hark is still here",
          line: "Some of it couldn't be deleted. Restart this computer, then try again.",
        }
      return {
        scene: "NOT_SAVED",
        heading: "Try once more",
        line: "If it stops again, check there's free space, then download Hark again.",
      }
  }
}

function Start({
  about,
  attempt,
  install,
  open,
  openInPlace,
}: {
  about: About
  attempt: (work: () => Promise<Page | void>) => Promise<void>
  install: () => void
  open: () => void
  openInPlace: () => void
}) {
  const { installed } = about
  const inPlace: Action | undefined = about.in_place ? ["Just open it", openInPlace] : undefined
  const shown = !installed
    ? {
        heading: "Install Hark",
        line: `Goes in ${place(about)}.${about.platform === "linux" ? " No password needed." : ""}`,
        main: ["Install", install] as Action,
        quiet: inPlace,
      }
    : {
        same: {
          heading: "Hark is installed",
          line: `This version is in ${place(about)}.`,
          // A test version can have the same number as the one before it.
          main: ["Reinstall", install] as Action,
          quiet: ["Open Hark", open] as Action,
        },
        older: {
          heading: "Update Hark",
          line: `This replaces ${installed.version === UNKNOWN ? "the Hark that's here" : `version ${installed.version}`}. ${KEPT}`,
          main: ["Update", install] as Action,
          quiet: undefined,
        },
        newer: {
          heading: "Go back a version",
          line: `This computer has ${installed.version}, which is newer.`,
          main: ["Install", install] as Action,
          quiet: ["Open Hark", open] as Action,
        },
      }[installed.is]
  return (
    <Shell
      about={about}
      scene="START"
      {...shown}
      small
      beside={`Version ${about.version} · ${about.megabytes} MB`}
      more={
        about.terms && (
          <p className="text-compact text-on-canvas-muted">
            Installing means you accept the{" "}
            <button
              type="button"
              className="cursor-pointer rounded-sm text-on-canvas underline underline-offset-2"
              onClick={() =>
                void attempt(async () => {
                  await invoke("setup_read_terms")
                  return { at: "start" }
                })
              }
            >
              NDI terms
            </button>
          </p>
        )
      }
    />
  )
}

type Action = [label: string, run: () => void]

/** Every page but the working one: a scene, a heading, a line and what to press. */
function Shell({
  about,
  scene,
  heading,
  beside,
  line,
  small,
  more,
  quiet,
  main,
}: {
  about: About
  scene: string
  heading: string
  beside?: string
  line: string
  small?: boolean
  more?: ReactNode
  quiet?: Action
  main: Action
}) {
  return (
    <Frame about={about} scene={scene}>
      <div className="flex min-w-0 flex-1 flex-col gap-[4px]" role="status">
        <div className="flex items-baseline gap-[12px]">
          <Heading>{heading}</Heading>
          {beside && <span className="text-compact text-on-canvas-muted">{beside}</span>}
        </div>
        <p className={small ? "text-compact" : "text-[14px] text-on-canvas-muted"}>{line}</p>
        {more && <div className="mt-[6px]">{more}</div>}
      </div>
      <div className="flex gap-[10px]">
        {quiet && (
          <button
            type="button"
            className="h-[48px] cursor-pointer rounded-full border-[1.5px] border-on-canvas px-[25px] text-[14px] font-semibold whitespace-nowrap hover:bg-on-canvas/10"
            onClick={quiet[1]}
          >
            {quiet[0]}
          </button>
        )}
        <Button key={main[0]} autoFocus size="lg" onClick={main[1]}>
          {main[0]}
        </Button>
      </div>
    </Frame>
  )
}

function Working({ about, now }: { about: About; now: Progress | null }) {
  const percent = now?.percent ?? 0
  return (
    <Frame about={about} scene={useBeat()} percent={percent}>
      <div className="flex-1">
        <Heading>Installing Hark</Heading>
        <p className="text-[14px] text-on-canvas-muted" role="status">
          {now ? PARTS[now.part] : "Checking this computer"}
        </p>
      </div>
      <div className="font-display text-[56px] leading-[70px] font-semibold tabular-nums">
        {percent}%
      </div>
    </Frame>
  )
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <h1 className="font-display text-[30px] leading-[38px] font-semibold whitespace-nowrap">
      {children}
    </h1>
  )
}

function Frame({
  about,
  scene,
  percent,
  children,
}: {
  about: About
  scene: string
  percent?: number
  children: ReactNode
}) {
  const html = new Map(scenes(ART, about.platform)).get(scene) ?? ""
  return (
    <main className="flex h-screen cursor-default flex-col overflow-hidden bg-canvas font-sans text-on-canvas select-none">
      <div className="relative">
        <div
          className="scene"
          role="img"
          aria-label={said(html)}
          dangerouslySetInnerHTML={{ __html: html }}
        />
        {percent !== undefined && (
          <div
            role="progressbar"
            aria-label="Installing Hark"
            aria-valuenow={percent}
            className="absolute inset-x-0 bottom-0 h-[4px] bg-[#454545]"
          >
            <div className="h-full bg-action" style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <div className="flex flex-1 items-center gap-[24px] px-[32px]">{children}</div>
    </main>
  )
}

function useBeat() {
  const still = useSyncExternalStore(watchMotion, () => motion().matches)
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setBeat((beat) => (beat + 1) % ROUND.length), 130)
    return () => clearInterval(timer)
  }, [])
  const scene = ROUND[beat] ?? "START"
  // Without motion the words don't light up one by one.
  return still ? scene.replace(/_\d+$/, "_FOUND") : scene
}

const motion = () => matchMedia("(prefers-reduced-motion: reduce)")
function watchMotion(changed: () => void) {
  const query = motion()
  query.addEventListener("change", changed)
  return () => query.removeEventListener("change", changed)
}
