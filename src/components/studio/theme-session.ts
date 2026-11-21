/**
 * What the theme Studios do the same way when they save and leave: one save
 * at a time, and what each answer to the leave question does.
 */

/**
 * Make a save function. It does nothing when there is nothing to save. While a
 * save is out, a second call waits for it and saves again only if something
 * changed since, so Save and leave still leaves. `write` saves and resolves
 * true only once the theme is on disk.
 */
export function createSave(io: {
  /** False when a save makes no sense right now, such as before a draft exists. */
  ready: () => boolean
  isDirty: () => boolean
  write: () => Promise<boolean>
}): () => Promise<boolean> {
  let out: Promise<boolean> | null = null
  const save = (): Promise<boolean> => {
    if (out) return out.then((ok) => ok && (!io.isDirty() || save()))
    if (!io.ready() || !io.isDirty()) return Promise.resolve(false)
    out = io.write().finally(() => (out = null))
    return out
  }
  return save
}

/** Do what the operator chose on the leave question. */
export function answerLeave(
  io: {
    /** Take the pending "go" and close the question. */
    take: () => (() => void) | null | undefined
    save: () => Promise<boolean>
    isDirty: () => boolean
    /** Runs before a save, such as ending a look on trial. */
    beforeSave?: () => void
  },
  saveFirst: boolean,
): void {
  const go = io.take()
  if (!saveFirst) {
    go?.()
    return
  }
  io.beforeSave?.()
  // Leave once the theme is on disk, or when a write already out took it
  // there. A failed write keeps the draft unsaved and the Studio open.
  void io.save().then((ok) => (ok || !io.isDirty()) && go?.())
}
