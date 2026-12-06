import { onCleanup, onSettled, type Component } from 'solid-js'

type RenameInputProps = {
  name: string
  label: string
  class: string
  maxLength?: number
  // The typed text on Enter or blur; undefined when Escape abandons the edit. Called once.
  onDone: (name: string | undefined) => void
}

// A name edited in place. It owns its keys and pointer events, so the timeline's shortcuts and gestures never see them.
export const RenameInput: Component<RenameInputProps> = (props) => {
  let input: HTMLInputElement | undefined
  let finished = false

  const finish = (name: string | undefined) => {
    if (finished) return
    finished = true
    props.onDone(name)
  }

  // The name seeds the draft once; a stored change to the name must not overwrite what is being typed.
  onSettled(() => {
    if (input) input.value = props.name
    input?.focus()
    input?.select()
  })

  // An editor that leaves the page (its clip scrolled out of range, deleted, its track removed) abandons the edit.
  onCleanup(() => finish(undefined))

  return (
    <input
      ref={(element) => { input = element }}
      type="text"
      aria-label={props.label}
      maxlength={props.maxLength}
      class={props.class}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDblClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()

        if (event.key === 'Enter') {
          event.preventDefault()
          finish(event.currentTarget.value)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          finish(undefined)
        }
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}
