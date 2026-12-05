import type { Track } from '@daw-browser/timeline-core/types'
import type { PendingTrackMixState } from '~/lib/timeline-mixer-pending'
import type {
  PendingTrackMixField,
  PendingTrackMixWriteAt,
  createTimelineMixerControllerMap,
} from './timeline-mixer-controller-types'

export const readMixIssuedAt = () => globalThis.performance?.now() ?? Date.now()

type ControllerMap<V> = ReturnType<typeof createTimelineMixerControllerMap<V>>

// The pending mute and solo overlays and the time each field was last written; the controller owns the two maps.
export const createPendingTrackMixOps = (
  sharedMix: ControllerMap<PendingTrackMixState>,
  mixWriteAts: ControllerMap<PendingTrackMixWriteAt>,
) => {
  const updatePendingTrackMix = (
    trackId: Track['id'],
    update: (current: PendingTrackMixState | undefined) => PendingTrackMixState | null,
  ) => {
    sharedMix.update((current) => {
      const nextValue = update(current.get(trackId))

      if (nextValue) {
        const previous = current.get(trackId)

        if (previous?.muted === nextValue.muted && previous?.soloed === nextValue.soloed) {
          return current
        }

        const next = new Map(current)
        next.set(trackId, nextValue)

        return next
      }

      if (!current.has(trackId)) return current
      const next = new Map(current)
      next.delete(trackId)

      return next
    })
  }

  const clearPendingTrackMixField = (
    trackId: Track['id'],
    field: PendingTrackMixField,
    expectedValue: boolean,
  ) => {
    updatePendingTrackMix(trackId, (current) => {
      if (!current || current[field] !== expectedValue) return current ?? null
      const next: PendingTrackMixState = {}

      if (field !== 'muted' && current.muted !== undefined) next.muted = current.muted

      if (field !== 'soloed' && current.soloed !== undefined) next.soloed = current.soloed

      return next.muted !== undefined || next.soloed !== undefined ? next : null
    })
  }

  const markTrackMixWriteAt = (
    trackId: Track['id'],
    patch: Partial<Record<PendingTrackMixField, boolean>>,
    issuedAt = readMixIssuedAt(),
  ) => {
    if (patch.muted === undefined && patch.soloed === undefined) return
    mixWriteAts.update((current) => {
      const previous = current.get(trackId)

      const nextValue = {
        muted: patch.muted !== undefined ? issuedAt : previous?.muted,
        soloed: patch.soloed !== undefined ? issuedAt : previous?.soloed,
      } satisfies PendingTrackMixWriteAt

      if (previous?.muted === nextValue.muted && previous?.soloed === nextValue.soloed) {
        return current
      }

      const next = new Map(current)
      next.set(trackId, nextValue)

      return next
    })
  }

  const clearTrackMixWriteAt = (
    trackId: Track['id'],
    fields: Partial<Record<PendingTrackMixField, boolean>>,
  ) => {
    if (fields.muted === undefined && fields.soloed === undefined) return
    mixWriteAts.update((current) => {
      const previous = current.get(trackId)

      if (!previous) return current

      const nextValue = {
        muted: fields.muted === undefined && previous.muted !== undefined ? previous.muted : undefined,
        soloed: fields.soloed === undefined && previous.soloed !== undefined ? previous.soloed : undefined,
      } satisfies PendingTrackMixWriteAt

      if (previous.muted === nextValue.muted && previous.soloed === nextValue.soloed) {
        return current
      }

      const next = new Map(current)

      if (nextValue.muted === undefined && nextValue.soloed === undefined) {
        next.delete(trackId)
      } else {
        next.set(trackId, nextValue)
      }

      return next
    })
  }

  return { updatePendingTrackMix, clearPendingTrackMixField, markTrackMixWriteAt, clearTrackMixWriteAt }
}
