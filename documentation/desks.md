# Desks

Desks are saved layouts of the pieces on Hark's main screen. A desk stores which pieces are visible, where they appear and how large they are. Users can create any number of desks for different services or operators.

Switching desks changes the workspace layout. It does not stop the service, change the current scripture or lyrics, or interrupt the live output.

## Switching desks

The desk switcher in the top bar shows the active desk. Opening it displays a scrollable list with a layout thumbnail, desk name and keyboard shortcut for each desk.

- Select a desk to make it active.
- Press Alt+1 through Alt+9 on Windows or Linux, or Option+1 through Option+9 on macOS, to switch directly to one of the first nine desks.
- The active desk has a checkmark.
- A bright white-grey block in each thumbnail identifies the output piece. Red never appears in desk thumbnails.

Only the first nine desks in Manage desks receive number shortcuts. Later desks show "No key" and remain available from the menu. The list scrolls when it exceeds the available height, while Edit layout, New desk and Manage desks remain available at the bottom.

## Creating a desk

Select New desk from the desk switcher. The dialog asks for a name and a starting point:

- **This desk** copies the active desk's pieces and layout.
- **Empty** creates a desk with no pieces.
- **Worship** starts from the Worship template.
- **Sermon** starts from the Sermon template: Transcript over the Sermon timer on the left, Preview and On screen over the Sermon summary in the middle, and Schedule on the right.

The dialog shows the next available shortcut. If nine desks already have shortcuts, it explains that the new desk will start without one.

An empty desk shows "No pieces yet". Use Edit layout and Add piece to build it.

## Managing desks

Open Manage desks from the desk switcher.

- Drag rows to reorder desks. The order determines which desks receive shortcuts 1 through 9.
- Rename a desk inline.
- Use the row menu to duplicate or delete a desk.
- Confirm before deleting a desk.
- The last remaining desk cannot be deleted.
- Select New desk to create another desk without leaving the dialog.

Moving a desk into the first nine positions gives it the corresponding shortcut. Other desks move accordingly.

## Editing a layout

Select Edit layout from the desk switcher to edit the active desk.

Edit mode is visibly different from normal operation:

- Piece content dims to 40 percent.
- A dashed Glacier outline surrounds the work area.
- The top island shows "Editing" followed by the desk name, with Undo alongside it.
- Add piece and Done appear in the top bar.
- A hint reads "Drag to move · pull an edge to resize · Esc cancels a drag or leaves".

Drag a piece to move it. Pull an edge or corner to resize it. Use Undo to reverse a layout change, Done to save the layout, or Escape to cancel the edit.

Removing On screen or Preview opens a confirmation popover. Removing On screen does not stop the output; it only removes that piece from the desk. Undo restores a removed piece.

Blank, Clear and Logo remain available during layout editing so the operator can cover the live output in an emergency.

## Responsive behavior and visual rules

The words an operator reads in a piece are at least 13px. Small labels beside them, such as times, counts and badges, are 11px. When a piece becomes narrow, it switches to a compact layout and drops secondary information before reducing the amount of primary content.

Desks follow the Mono design system:

- Cards are black on a grey canvas.
- White marks selection.
- Glacier marks actions and editing controls.
- Red means on air only.

Dialogs and confirmation popovers must support keyboard navigation, visible focus and Escape. Guidance text uses readable body text at sufficient contrast.
