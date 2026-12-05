import { describe, expect, test } from 'bun:test'
import type { Clip as TimelineClip } from '@daw-browser/timeline-core/types'
import type { ProjectSnapshotV2 } from '@daw-browser/control'
import { buildSectionClipFragments } from './timeline-section-edit'
import { buildTimelineRangeDeletePatchV1 } from '../../packages/control-core/src/timeline-range-delete'

type Snapshot = Omit<ProjectSnapshotV2, 'version' | 'midiMappings' | 'trackFreezes' | 'locators'>

type SnapshotClip = Snapshot['clips'][number]

const audioClip = (): SnapshotClip => ({
  id: 'clip-1',
  trackId: 'track-1',
  name: 'clip-1',
  startSec: 0,
  duration: 8,
  leftPadSec: 0,
  bufferOffsetSec: 0,
  midiOffsetBeats: 0,
  source: { assetId: 'asset-1', sourceKind: 'upload', durationSec: 8 },
  fades: { fadeInSec: 1, fadeOutSec: 1, fadeInCurve: 0, fadeOutCurve: 0 },
  audioWarp: { enabled: true, mode: 'repitch', sourceBpm: 120, sourceBeatOffset: 1 },
})

const midiClip = (): SnapshotClip => ({
  id: 'clip-1',
  trackId: 'track-1',
  name: 'clip-1',
  startSec: 0,
  duration: 8,
  leftPadSec: 0,
  bufferOffsetSec: 0,
  midiOffsetBeats: 3,
  midi: { wave: 'sine', notes: [] },
})

const snapshotWith = (clip: SnapshotClip): Snapshot => ({
  project: {
    id: 'project-1',
    name: 'Project',
    revision: 0,
    tempoBpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, startSec: 0, endSec: 8 },
    masterVolume: 0.8,
    updatedAt: 0,
  },
  tracks: [],
  clips: [clip],
  processors: [],
  automation: [],
  sidechains: [],
  assets: [],
  assetFolders: [],
})

const sectionFragment = (clip: SnapshotClip, rangeStartSec: number, rangeEndSec: number) => {
  const timelineClip: TimelineClip<AudioBuffer> = {
    id: clip.id,
    name: clip.name,
    startSec: clip.startSec,
    duration: clip.duration,
    color: '#fff',
    leftPadSec: clip.leftPadSec,
    bufferOffsetSec: clip.bufferOffsetSec,
    midiOffsetBeats: clip.midiOffsetBeats,
    sourceDurationSec: clip.source?.durationSec,
    audioWarp: clip.audioWarp,
    fades: clip.fades,
    midi: clip.midi,
  }

  const [fragment] = buildSectionClipFragments({
    tracks: [{ id: clip.trackId, name: 'Track 1', volume: 1, clips: [timelineClip] }],
    section: { range: { startSec: rangeStartSec, endSec: rangeEndSec }, trackIds: [clip.trackId] },
    bpm: 120,
  })

  return {
    startSec: rangeStartSec + (fragment?.clip.startSec ?? 0),
    duration: fragment?.clip.duration,
    leftPadSec: fragment?.clip.timing?.leftPadSec,
    bufferOffsetSec: fragment?.clip.timing?.bufferOffsetSec,
    midiOffsetBeats: fragment?.clip.timing?.midiOffsetBeats,
    fades: fragment?.clip.fades,
    audioWarp: fragment?.clip.audioWarp,
  }
}

const rangeDeleteRightFragment = (clip: SnapshotClip) => {
  const patch = buildTimelineRangeDeletePatchV1(snapshotWith(clip), [clip.trackId], 4, 6, 0)
  const right = patch.clipCreates[0]?.after

  return {
    startSec: right?.startSec,
    duration: right?.duration,
    leftPadSec: right?.leftPadSec,
    bufferOffsetSec: right?.bufferOffsetSec,
    midiOffsetBeats: right?.midiOffsetBeats,
    fades: right?.fades,
    audioWarp: right?.audioWarp,
  }
}

describe('timeline split math equivalence', () => {
  test('audio section copies and range deletes retain matching offsets, fades, and warp', () => {
    const clip = audioClip()
    expect(sectionFragment(clip, 6, 8)).toEqual(rangeDeleteRightFragment(clip))
  })

  test('MIDI section copies and range deletes retain matching offsets', () => {
    const clip = midiClip()
    expect(sectionFragment(clip, 6, 8)).toEqual(rangeDeleteRightFragment(clip))
  })
})
