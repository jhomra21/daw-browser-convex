import { createEffect, createMemo, onCleanup, type Accessor } from 'solid-js'
import { preparePortablePagedStretchAssets } from '@daw-browser/audio-engine/portable-stretch-paging'
import { createPreparedStretchArtifactRepository } from '@daw-browser/audio-engine/prepared-stretch-store'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import type { AudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import { deriveFrozenTrackClips } from './apply-track-freezes'

type StretchJob = { trackId: string; key: string; bpm: number; clips: Clip[] }

// The frozen tracks whose audio the project tempo stretches, with the stretched clips each one plays. The key names what the
// stretch depends on: another freeze, tempo or clip placement is another job.
export const frozenStretchJobs = (tracks: readonly Track<unknown>[], bpm: number): StretchJob[] => tracks.flatMap((track) => {
  if (!track.freeze) return []
  const clips = deriveFrozenTrackClips(track, track.freeze, bpm).filter((clip) => clip.audioWarp?.enabled === true)

  if (clips.length === 0) return []

  const identities = clips.map(({ id, startSec, duration, bufferOffsetSec, leftPadSec, sourceAssetKey, audioWarp }) => [id, startSec, duration, bufferOffsetSec, leftPadSec, sourceAssetKey, audioWarp])

  return [{ trackId: track.id, bpm, clips, key: JSON.stringify([track.freeze.id, bpm, identities]) }]
})

export type FrozenStretchPrewarm = ReturnType<typeof createFrozenStretchPrewarm>

/**
 * Prepares the stretch of every frozen track at the project tempo in the background, so play at another tempo than the one a
 * track was frozen at does not wait for it (about 11 s per audio minute). A change of tempo, freeze or clip placement starts the
 * work and drops what it superseded. The result goes to the same artifact store the playback sessions read: sessions made by
 * `createRepository` share this prewarm's session id, which a cloud project's artifacts (not persistable) need.
 * Call inside a reactive owner; its cleanup drops the artifacts of the session.
 */
export const createFrozenStretchPrewarm = (input: {
  tracks: Accessor<Track<unknown>[]>
  bpm: Accessor<number>
  resolveSource: AudioPcmSourceResolver
}) => {
  const sessionId = `frozen-stretch-prewarm:${crypto.randomUUID()}`
  const createRepository = () => createPreparedStretchArtifactRepository({ sessionId })
  const repository = createRepository()
  // Prepared or failed: a failed job is not waited for, so playback tries it itself and reports why it cannot.
  const finished = new Set<string>()
  let latest: Promise<void> = Promise.resolve()

  const prepare = async (jobs: readonly StretchJob[], signal: AbortSignal) => {
    for (const job of jobs) {
      if (finished.has(job.key)) continue

      const result = await preparePortablePagedStretchAssets({ tracks: [{ clips: job.clips }], projectBpm: job.bpm, projectGeneration: 0, repository, resolveSource: input.resolveSource, signal })

      if (signal.aborted) return

      if (result.supported) await Promise.all(result.assets.map((asset) => asset.lease.release().catch(() => undefined)))
      finished.add(job.key)
    }
  }

  const jobs = createMemo(
    () => frozenStretchJobs(input.tracks(), input.bpm()),
    { equals: (previous, next) => previous.length === next.length && previous.every((job, index) => job.key === next[index]?.key) },
  )

  createEffect(jobs, (next) => {
    const abort = new AbortController()
    latest = prepare(next, abort.signal)

    return () => abort.abort()
  })

  onCleanup(() => void repository.dispose?.())

  return {
    createRepository,
    // Frozen tracks whose stretch at this tempo is not ready: a session built now would wait for it.
    pendingTrackIds: (tracks: readonly Track<unknown>[], bpm: number): ReadonlySet<string> => new Set(
      frozenStretchJobs(tracks, bpm).filter((job) => !finished.has(job.key)).map((job) => job.trackId),
    ),
    // Resolves when the work started so far, and whatever superseded it, is done.
    settled: async () => {
      let seen: Promise<void>

      do {
        seen = latest
        await seen
      } while (seen !== latest)
    },
  }
}
