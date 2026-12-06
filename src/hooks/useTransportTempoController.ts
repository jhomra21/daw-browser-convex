import { createEffect, createSignal, type Accessor } from 'solid-js'

import { clampBpm } from '@daw-browser/timeline-core/project-defaults'

// The fields of a pointer event the drag reads.
type TempoPointerEvent = Pick<PointerEvent, 'clientY' | 'pointerId' | 'shiftKey' | 'preventDefault'> & { currentTarget: object | null }

type UseTransportTempoControllerOptions = {
  bpm: Accessor<number>
  // A tempo change rewrites the project, so a drag only shows its draft and commits once, on release.
  commitOnRelease: Accessor<boolean>
  onChangeBpm: (next: number) => void
}

type UseTransportTempoControllerReturn = {
  tempoDraft: Accessor<string>
  setTempoDraft: (value: string) => void
  tempoEditing: Accessor<boolean>
  setTempoEditing: (value: boolean) => void
  commitTempo: () => void
  beginTempoDrag: (event: TempoPointerEvent) => void
  updateTempoDrag: (event: TempoPointerEvent) => void
  endTempoDrag: (event: TempoPointerEvent) => void
}

export function useTransportTempoController(
  options: UseTransportTempoControllerOptions,
): UseTransportTempoControllerReturn {
  const [tempoDraft, setTempoDraft] = createSignal(String(options.bpm()))
  let tempoEditing = false
  // Read by the pointer handlers right after they write it, so it is a plain variable, not a signal.
  let tempoDragActive = false
  let tempoDragStartY = 0
  let tempoDragStartValue = 0
  // The drag's latest value: the draft signal publishes it at the next flush, and the release reads it right away.
  let tempoDragValue = 0

  createEffect(
    options.bpm,
    (value) => {
      if (!tempoEditing) {
        setTempoDraft(String(value))
      }
    },
  )

  const setTempoEditing = (value: boolean) => {
    tempoEditing = value
  }

  const sanitizeTempo = (value: number) => {
    if (!Number.isFinite(value)) return options.bpm()

    return clampBpm(value)
  }

  const commitBpm = (value: number) => {
    const sanitized = sanitizeTempo(value)
    setTempoDraft(String(sanitized))

    if (sanitized !== options.bpm()) {
      options.onChangeBpm(sanitized)
    }
  }

  const commitTempo = () => {
    const raw = tempoDraft().trim()

    if (!raw) {
      setTempoDraft(String(options.bpm()))

      return
    }

    const parsed = Number(raw)

    if (!Number.isFinite(parsed)) {
      setTempoDraft(String(options.bpm()))

      return
    }

    commitBpm(parsed)
  }

  const beginTempoDrag = (event: TempoPointerEvent) => {
    const target = event.currentTarget

    if (!(target instanceof HTMLInputElement) || tempoDragActive) return
    const parsedDraft = Number(tempoDraft())
    tempoDragStartValue = Number.isFinite(parsedDraft) ? sanitizeTempo(parsedDraft) : options.bpm()
    tempoDragValue = tempoDragStartValue
    tempoDragStartY = event.clientY
    tempoDragActive = true
    setTempoEditing(true)

    try {
      target.setPointerCapture(event.pointerId)
    } catch {}

    target.classList.add('cursor-ns-resize')
  }

  const updateTempoDrag = (event: TempoPointerEvent) => {
    if (!tempoDragActive) return
    event.preventDefault()
    const deltaY = tempoDragStartY - event.clientY
    const sensitivity = event.shiftKey ? 0.2 : 0.8
    const next = sanitizeTempo(tempoDragStartValue + deltaY * sensitivity)

    if (next === tempoDragValue) return
    tempoDragValue = next
    setTempoDraft(String(next))

    if (!options.commitOnRelease()) options.onChangeBpm(next)
  }

  const endTempoDrag = (event: TempoPointerEvent) => {
    if (!tempoDragActive) return
    const target = event.currentTarget

    if (target instanceof HTMLInputElement) {
      try {
        target.releasePointerCapture(event.pointerId)
      } catch {}

      target.classList.remove('cursor-ns-resize')
    }

    tempoDragActive = false
    commitBpm(tempoDragValue)

    setTempoEditing(false)
  }

  return {
    tempoDraft,
    setTempoDraft,
    tempoEditing: () => tempoEditing,
    setTempoEditing,
    commitTempo,
    beginTempoDrag,
    updateTempoDrag,
    endTempoDrag,
  }
}
