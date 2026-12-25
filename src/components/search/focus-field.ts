/**
 * Start in the text field as the finder or the picker opens, not on a button
 * before it. A menu that opened the dialog is still closing and pulls focus
 * back out of the field, so the field's own autoFocus isn't enough. While the
 * books load there is no field yet. The dialog itself holds the keys until the
 * field shows and takes them, so a quick Space can't press a notice's button
 * and an arrow key can't switch the Bible.
 */
export function focusTheField(e: Event) {
  const dialog = e.currentTarget as HTMLElement
  e.preventDefault()
  ;(dialog.querySelector<HTMLElement>('[role="combobox"]') ?? dialog).focus()
}
