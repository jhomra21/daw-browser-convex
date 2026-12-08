// Page side of the track header pan E2E (driver: track-sidebar-row-pan.browser.test.ts). The real header row is mounted with stubbed
// props and the View > Mixer preference as a signal.
//
// How the mixer section could fail, and the scenario that catches each
// - it shows while View > Mixer is off, or never shows when on               -> hidden-while-the-mixer-is-off, shown-when-the-mixer-is-on
// - a group or return track has no pan knob                                  -> group-and-return-rows-have-a-pan-knob
// - a collapsed row shows it                                                 -> collapsed-row-has-no-pan-knob
// - a track another user locked can still be panned                          -> locked-by-another-user-is-disabled, own-lock-stays-enabled
// - the knob does not reach the sidebar's preview and commit                  -> drag-previews-then-commits-once-for-its-track
// - the row changes height when the section shows                            -> row-height-is-unchanged
import '~/index.css'
import { unusedTimelineRename } from '~/test-support/unused-timeline-rename'
import { createComponent, createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import TrackSidebarRow from '~/components/timeline/TrackSidebarRow'
import type { Track } from '@daw-browser/timeline-core/types'
import { createRecordingTargetLock } from '~/lib/track-recording-target'

const results: Record<string, boolean> = {}

HTMLElement.prototype.setPointerCapture = () => undefined

const tracks: Track[] = [
  { id: 'group-a', kind: 'audio', channelRole: 'group', name: 'Group', volume: 1, pan: 0, clips: [], sends: [] },
  { id: 'return-a', kind: 'audio', channelRole: 'return', name: 'Return', volume: 1, pan: 0, clips: [], sends: [] },
  { id: 'track-a', kind: 'audio', channelRole: 'track', name: 'Audio', volume: 1, pan: -0.25, clips: [], sends: [] },
  { id: 'track-locked', kind: 'audio', channelRole: 'track', name: 'Locked', volume: 1, pan: 0, clips: [], sends: [], lockedBy: 'someone-else' },
  { id: 'track-mine', kind: 'audio', channelRole: 'track', name: 'Mine', volume: 1, pan: 0, clips: [], sends: [], lockedBy: 'user' },
  { id: 'track-folded', kind: 'audio', channelRole: 'track', name: 'Folded', volume: 1, pan: 0, clips: [], sends: [], collapsed: true },
]

const noop = () => {}
const freezeLabel = 'Freeze Track' as const
const flattenLabel = 'Flatten Track' as const
const bounceLabel = 'Bounce Track in Place' as const
const freezeCommands = { label: freezeLabel, reason: undefined, run: noop, flatten: { label: flattenLabel, reason: undefined, run: noop }, bounce: { label: bounceLabel, reason: undefined, run: noop } }
const [mixer, setMixer] = createSignal(false)
const lock = createRecordingTargetLock(() => tracks)
const calls: string[] = []

const model = {
  sidebar: () => ({
    currentUserId: 'user', recordArmTrackId: null, selectedTrackId: '', selectedTrackIds: [], recordingTargetLock: lock,
    browserVst3Tracks: () => ({ disabled: new Set<string>(), silenced: new Set<string>() }), frozenTracks: () => new Map(),
    freeze: { forTrack: () => freezeCommands },
    onToggleTrackCollapsed: noop, onTrackClick: noop, onGroupTracks: noop, onMoveTrackToGroup: noop, onUngroupTrack: noop,
    onSelectAllClipsInGroup: noop, rename: unusedTimelineRename, onSetTrackColor: noop, onResetTrackColor: noop, onAssignTrackColorToClips: noop,
    onResetClipColors: noop, onToggleMute: noop, onToggleSolo: noop, onToggleRecordArm: noop, onDeleteTrack: noop, onVolumePreview: noop,
    onPanPreview: (trackId: string, pan: number) => calls.push(`preview:${trackId}:${pan}`),
    onPanChange: (trackId: string, pan: number) => calls.push(`commit:${trackId}:${pan}`),
    onPanCancel: noop, onSendPreview: noop, onSendChange: noop, onSendCancel: noop,
    tracks, allTracks: tracks, trackById: new Map(tracks.map((track) => [track.id, track])),
    trackLayout: { scrollingRows: [], returnRows: [], displayTrackIds: [], scrollingHeightPx: 0, returnHeightPx: 0 },
    scrollElement: () => undefined, contentHeightPx: 0, sidebarWidth: 260, bottomOffsetPx: 0, stickyFooterHeightPx: 0,
    master: { selected: false, ready: true, canEditVolume: true, volume: 1, collapsed: false, onClick: noop, onToggleCollapsed: noop, onVolumePreview: noop, onVolumeChange: noop },
    canWriteTrackRouting: () => true, onTrackOutputTargetChange: noop, onVolumeChange: noop,
    onSidebarPointerDown: noop, onSetTracksCollapsed: noop, onReorderTracks: noop,
    subscribeTrackLevels: () => noop, subscribeMasterLevels: () => noop,
  }),
  automation: () => ({
    projectId: 'project',
    lanes: { selectedTargetsByOwnerKey: {}, selectionByTargetKey: new Map(), visibleByTrackId: {}, visibleTargetKeysByTrackId: {}, heightsByLaneOwnerKey: {}, masterVisible: false, masterHeight: 0, effectInstancesByOwnerKey: {} },
    evaluatedValuesByTargetKey: () => new Map<string, number>(),
    envelopes: { byTargetKey: new Map(), preview: noop, commit: noop, cancelPreview: noop },
    actions: { toggleMasterVisibility: noop, toggleTrackVisibility: noop, addTrackLane: noop, showTrackLane: noop, hideTrackLane: noop, resizeMasterLane: noop, resizeTrackLane: noop, selectParameter: noop, overrideTarget: noop },
  }),
  automationMetaByTrackId: () => new Map(),
  appPreferences: { timeline: {
    defaultTrackColor: () => '#3b82f6', defaultTrackColorInput: () => '#3b82f6', defaultGroupColor: () => '#a3a3a3', defaultGroupColorInput: () => '#a3a3a3',
    mixer,
  } },
  depthByTrackId: () => new Map(), trackNumbersById: () => new Map(tracks.map((track, index) => [track.id, index + 1])),
  layoutByTrackId: () => new Map(), ancestorGroupColorBandsByTrackId: () => new Map(),
  defaultGroupColor: () => '#a3a3a3', resolveGroupColor: (color?: string) => color ?? '#a3a3a3',
  displayTrackName: (track: { name: string }) => track.name, outputTargetName: () => 'Master',
  groupTracks: () => [], canWriteTrackRouting: () => true, selectedOutputTargetId: () => '',
  returnTracks: () => [], handleTrackCollapseClick: noop, isTrackDragBlockedTarget: () => false,
  startTrackDrag: noop, updateTrackDrag: noop, finishTrackDrag: noop, cancelTrackDrag: noop,
  suppressTrackClickId: () => undefined, setSuppressTrackClickId: () => undefined, meters: {}, clippedTracks: {}, resetTrackClip: () => undefined,
  displayVolume: () => 1, displayPan: (track: { pan?: number }) => track.pan ?? 0, displaySendAmount: () => 0, displayMeterLevel: () => 0, quantizeVolume: (volume: number) => volume,
  trackVolumeAutomationTargetKey: (id: string) => `track:${id}`, previewTrackVolume: noop, commitTrackVolume: noop,
  startAutomationResize: noop, handleOutputTargetChange: noop,
}

const rows = new Map<string, HTMLElement>()

for (const track of tracks) {
  const host = document.createElement('div')

  host.style.cssText = 'width:260px'
  document.body.append(host)
  render(() => createComponent(TrackSidebarRow, { track, model }), host)
  rows.set(track.id, host)
}

const panKnob = (id: string) => rows.get(id)?.querySelector<HTMLElement>('[role="slider"][aria-label$="pan"]') ?? null
const heightOf = (id: string) => rows.get(id)?.getBoundingClientRect().height ?? 0

flush()

const heightOff = heightOf('track-a')

results['hidden-while-the-mixer-is-off'] = tracks.every((track) => panKnob(track.id) === null)

setMixer(true)

flush()

results['shown-when-the-mixer-is-on'] = panKnob('track-a')?.getAttribute('aria-valuetext') === '25L'

results['group-and-return-rows-have-a-pan-knob'] = panKnob('group-a') !== null && panKnob('return-a') !== null

results['collapsed-row-has-no-pan-knob'] = panKnob('track-folded') === null

results['locked-by-another-user-is-disabled'] = panKnob('track-locked')?.getAttribute('aria-disabled') === 'true'

results['own-lock-stays-enabled'] = panKnob('track-mine')?.getAttribute('aria-disabled') === 'false'

results['row-height-is-unchanged'] = heightOff > 0 && heightOf('track-a') === heightOff

const knob = panKnob('track-a')
const pointer = (target: EventTarget | null | undefined, type: string, clientY: number) => target?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', clientX: 50, clientY }))

pointer(knob, 'pointerdown', 200)

pointer(window, 'pointermove', 190)

pointer(window, 'pointermove', 180)

const beforeRelease = [...calls]

pointer(window, 'pointerup', 180)

results['drag-previews-then-commits-once-for-its-track'] = beforeRelease.length === 2 && beforeRelease.every((call) => call.startsWith('preview:track-a:'))
  && calls.length === 3 && calls[2]?.startsWith('commit:track-a:') === true && calls[2] === `commit:track-a:${calls[1]?.split(':')[2]}`

setMixer(false)

flush()

results['hidden-again-when-switched-off'] = tracks.every((track) => panKnob(track.id) === null)

Object.defineProperty(window, '__browserFixtureResults', { value: results })
