import { lazy, Suspense, useState, type ComponentType, type ReactNode } from "react"

/**
 * A component whose code loads the first time it shows. React's `lazy` keeps a
 * failed load for good, so this makes a new one for the next mount, and Try
 * again on a crash card really asks again.
 */
export function loadLater<P extends object = object>(load: () => Promise<ComponentType<P>>) {
  const make = () =>
    lazy(async () => {
      try {
        return { default: await load() }
      } catch (e) {
        part = make()
        throw e
      }
    })
  let part = make()
  return function Later({ fallback = null, ...props }: P & { fallback?: ReactNode }) {
    // Held for as long as this is mounted, so a load that fails is not asked for in a loop.
    const [Part] = useState(() => part)
    return (
      <Suspense fallback={fallback}>
        <Part {...(props as unknown as P)} />
      </Suspense>
    )
  }
}

/** A window whose code loads the first time it opens. It stays after that, so it closes with its own motion. */
export function whenOpened<P extends { open: boolean }>(load: () => Promise<ComponentType<P>>) {
  const Later = loadLater(load)
  return function Window(props: P) {
    const [wanted, setWanted] = useState(props.open)
    if (props.open && !wanted) setWanted(true)
    return wanted ? <Later {...props} /> : null
  }
}
