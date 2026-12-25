const SCROLLS = /(^|[\s:])overflow(-[xy])?-auto(\s|$)/
const HIDDEN = /(^|[\s:])sr-only(\s|$)/
/** A button that hides the label in it: `[&>span]:sr-only`. */
const HIDES_CHILD = /\[&>\S*:sr-only(\s|$)/
const POSITIONED = /(^|\s)(relative|absolute|fixed|sticky)(\s|$)/

function nearest(from: Element | null, rule: RegExp) {
  let at = from
  while (at && !rule.test(at.className)) at = at.parentElement
  return at
}

/**
 * Hidden labels (`sr-only`) that would get out of the list that scrolls them.
 * The class places them absolutely, so with no positioned element between the
 * label and its list they don't scroll with it: they sit below the list and
 * make the whole desk taller, and the wheel slides the desk away. jsdom has no
 * layout, so this reads the classes.
 */
export function looseLabels(host: Element): string[] {
  return [...host.querySelectorAll('[class*="sr-only"]')]
    .filter((el) => {
      if (!HIDDEN.test(el.className)) return false
      const holder = HIDES_CHILD.test(el.className) ? el : el.parentElement
      const list = nearest(holder, SCROLLS)
      return !!list && !list.contains(nearest(holder, POSITIONED))
    })
    .map((el) => el.textContent ?? "")
}
