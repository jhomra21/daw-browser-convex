import { canonicalJson, type ProjectSnapshotV1 } from '@daw-browser/control'
import { getAutomationParameterDescriptor } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import { classifyFrozenEdit, type FrozenEdit } from '@daw-browser/control-core'

type FrozenControlSnapshot = Pick<ProjectSnapshotV1, 'clips' | 'processors' | 'automation' | 'sidechains'>

type FrozenControlClip = FrozenControlSnapshot['clips'][number]

const targetsTrack = (target: { trackId?: string; master?: true }, trackId: string) => target.trackId === trackId

const clipEdits = (before: FrozenControlClip, after: FrozenControlClip): FrozenEdit[] => [
  {
    kind: 'clip-timing',
    current: { duration: before.duration, fades: before.fades, audioWarp: before.audioWarp },
    patch: { duration: after.duration, fades: after.fades, audioWarp: after.audioWarp },
  },
  ...(canonicalJson(before.gain ?? 1) !== canonicalJson(after.gain ?? 1) ? [{ kind: 'clip-setting', setting: 'gain' } as const] : []),
  ...(canonicalJson(before.midi ?? null) !== canonicalJson(after.midi ?? null) ? [{ kind: 'clip-setting', setting: 'midi-notes' } as const] : []),
  ...(canonicalJson(before.source ?? null) !== canonicalJson(after.source ?? null) ? [{ kind: 'clip-setting', setting: 'source' } as const] : []),
]

const deviceSurface = (snapshot: FrozenControlSnapshot, trackId: string) => canonicalJson({
  processors: snapshot.processors.filter((processor) => targetsTrack(processor.target, trackId)),
  automation: snapshot.automation.filter((envelope) => (
    targetsTrack(envelope.target, trackId) && getAutomationParameterDescriptor(envelope.parameterId)?.owner !== 'mixer'
  )),
  sidechains: snapshot.sidechains.filter((route) => route.targetTrackId === trackId),
})

/**
 * The first locked surface a control commit changes on a frozen track, compared on the planned before and after
 * snapshots. Mixer fields, clip moves, trims, renames and deletes are not locked; track deletion drops the record.
 */
export const frozenControlEditViolation = (
  before: FrozenControlSnapshot,
  after: FrozenControlSnapshot,
  freezes: ReadonlyMap<string, TrackFreeze>,
) => {
  const beforeClips = new Map(before.clips.map((clip) => [clip.id, clip]))

  for (const [trackId, freeze] of freezes) {
    if (deviceSurface(before, trackId) !== deviceSurface(after, trackId)) return 'locked-device'

    for (const clip of after.clips) {
      if (clip.trackId !== trackId) continue
      const previous = beforeClips.get(clip.id)

      const edits: FrozenEdit[] = previous?.trackId === trackId
        ? clipEdits(previous, clip)
        : [{ kind: 'clip-move-in' }]

      for (const edit of edits) {
        const verdict = classifyFrozenEdit(freeze, edit)

        if (verdict.outcome === 'refused') return verdict.reason
      }
    }
  }

  return undefined
}
