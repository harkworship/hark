/**
 * The words that give way when their place is too narrow. A part that keeps
 * its width (`shrink-0`) isn't one. jsdom has no layout, so this reads the
 * classes.
 */
export function cutText(host: Element): string[] {
  return [...host.querySelectorAll(".truncate:not(.shrink-0)")]
    .filter((el) => !el.querySelector(".truncate"))
    .map((el) => el.textContent ?? "")
}
