const editableKeyboardTargetTags = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export const isEditableKeyboardTarget = (target: EventTarget | null) => (
  target instanceof HTMLElement
  && (editableKeyboardTargetTags.has(target.tagName) || target.isContentEditable)
)

export const isLocalTimelineKeyboardTarget = (target: EventTarget | null) => (
  target instanceof Element
  && target.closest('[data-timeline-keyboard-local="true"]') !== null
)

// A control that activates on Space itself, so Space must not also toggle the transport.
export const isLocalSpaceKeyboardTarget = (target: EventTarget | null) => (
  target instanceof Element
  && target.closest('[data-timeline-keyboard-space="local"]') !== null
)

// Arrow and Home keys drive the arrangement only from the page itself or a clip, never from a control that uses them.
export const isArrangementKeyboardTarget = (path: readonly EventTarget[]) => {
  const target = path[0]

  return target instanceof Element
    && (target.tagName === 'BODY' || target.tagName === 'HTML' || target.matches('[data-timeline-clip="1"]'))
}

// Kobalte dialog content is portalled and has role="dialog", without aria-modal.
// Inspect event ancestry, never unrelated dialogs elsewhere in the document.
const isDialogKeyboardTarget = (target: EventTarget | null) => (
  target instanceof Element
  && target.closest('[role="dialog"], [role="alertdialog"], dialog') !== null
)

const isMenuKeyboardTarget = (target: EventTarget | null) => (
  target instanceof Element
  && target.closest('[role="menu"], [role="menubar"]') !== null
)

// A range slider is a pointer control, not a text field. It owns keys only while its typed-value draft is open.
const isPointerControlKeyboardTarget = (target: EventTarget | null) => (
  target instanceof Element
  && target.matches('input[type="range"]:not([data-typed-value-draft])')
)

const isTextFieldKeyboardTarget = (target: EventTarget | null) => (
  isEditableKeyboardTarget(target) && !isPointerControlKeyboardTarget(target)
)

// Who owns a keyboard event's composed path: a text field, an overlay, or (null) the timeline.
export const keyboardTargetOwner = (path: readonly EventTarget[]): "editable" | "overlay" | null => {
  if (path.some(isTextFieldKeyboardTarget)) return "editable"

  if (path.some(isDialogKeyboardTarget) || path.some(isMenuKeyboardTarget)) return "overlay"

  return null
}

export const isKeyboardEventOwnedByOverlay = (event: KeyboardEvent) => (
  keyboardTargetOwner(event.composedPath().filter((target): target is EventTarget => target != null)) !== null
)

export const isButtonKeyboardTarget = (target: EventTarget | null) => (
  target instanceof Element
  && target.closest('button, [role="button"]') !== null
)
