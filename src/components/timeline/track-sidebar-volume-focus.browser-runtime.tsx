// Page side of the track header volume focus E2E (driver: track-sidebar-volume-focus.browser.test.ts). The real TrackSidebar is mounted
// with a track list that, like the timeline's, replaces the track object whenever its volume is committed.
import '~/index.css'
import { unusedTimelineRename } from '~/test-support/unused-timeline-rename'
import { createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import TrackSidebar, { type TrackSidebarModel } from '~/components/timeline/TrackSidebar'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createRecordingTargetLock } from '~/lib/track-recording-target'
import type { Track } from '@daw-browser/timeline-core/types'

HTMLElement.prototype.setPointerCapture = () => undefined

const noop = () => {}

const updateSend = (trackId: string, targetId: string, amount: number) => {
  setTracks((current) => current.map((track) => track.id === trackId
    ? { ...track, sends: [{ targetId, amount }] }
    : track))
}

const [tracks, setTracks] = createSignal<Track[]>([
  { id: 'track-a', kind: 'audio', channelRole: 'track', name: 'Audio', volume: 0.8, pan: 0, clips: [], sends: [] },
  { id: 'return-a', kind: 'audio', channelRole: 'return', name: 'Reverb', volume: 1, pan: 0, clips: [], sends: [] },
])

const lock = createRecordingTargetLock(tracks)
const freezeCommand = { label: 'Freeze Track' as const, reason: undefined, run: noop, flatten: { label: 'Flatten Track' as const, reason: undefined, run: noop }, bounce: { label: 'Bounce Track in Place' as const, reason: undefined, run: noop } }
const commits: number[] = []

const sidebar: TrackSidebarModel = {
  get tracks() { return tracks() },
  get allTracks() { return tracks() },
  get trackById() { return new Map(tracks().map((track) => [track.id, track])) },
  trackLayout: { scrollingRows: [], returnRows: [], displayTrackIds: [], scrollingHeightPx: 0, returnHeightPx: 0 },
  scrollElement: () => undefined, contentHeightPx: 0, selectedTrackId: '', selectedTrackIds: [], sidebarWidth: 260, bottomOffsetPx: 0, stickyFooterHeightPx: 0,
  master: { selected: false, ready: true, canEditVolume: true, volume: 1, collapsed: false, onClick: noop, onToggleCollapsed: noop, onVolumePreview: noop, onVolumeChange: noop },
  onTrackClick: noop, browserVst3Tracks: () => ({ disabled: new Set<string>(), silenced: new Set<string>() }), frozenTracks: () => new Map(),
  freeze: { forTrack: () => freezeCommand },
  canWriteTrackRouting: () => true,
  onSendPreview: updateSend,
  onSendChange: updateSend,
  onSendCancel: noop, onTrackOutputTargetChange: noop,
  onVolumeChange: (trackId, volume) => {
    commits.push(volume)
    setTracks((current) => current.map((track) => track.id === trackId ? { ...track, volume } : track))
  },
  onSidebarPointerDown: noop, onToggleMute: noop, onToggleSolo: noop, recordArmTrackId: null, recordingTargetLock: lock, onToggleRecordArm: noop,
  onToggleTrackCollapsed: noop, onSetTracksCollapsed: noop, onGroupTracks: noop, onUngroupTrack: noop, onMoveTrackToGroup: noop, onReorderTracks: noop,
  onSetTrackColor: noop, onResetTrackColor: noop, onAssignTrackColorToClips: noop, onResetClipColors: noop, onSelectAllClipsInGroup: noop,
  currentUserId: 'user', subscribeTrackLevels: () => noop, subscribeMasterLevels: () => noop,
  onVolumePreview: noop, onPanPreview: noop, onPanChange: noop, onPanCancel: noop, onDeleteTrack: noop,
  rename: unusedTimelineRename,
}

const host = document.createElement('div')

host.style.cssText = 'width:260px;height:400px'

document.body.append(host)

render(() => (
  <ColorModeProvider>
  <AppPreferencesProvider initialPreferences={{ ...defaultAppPreferences, timeline: { ...defaultAppPreferences.timeline, mixer: true } }}>
    <TrackSidebar
      scrollRef={noop}
      sidebar={sidebar}
      automation={{
        projectId: 'project',
        lanes: { selectedTargetsByOwnerKey: {}, selectionByTargetKey: new Map(), visibleByTrackId: {}, visibleTargetKeysByTrackId: {}, heightsByLaneOwnerKey: {}, masterVisible: false, masterHeight: 0, effectInstancesByOwnerKey: {} },
        evaluatedValuesByTargetKey: () => new Map<string, number>(),
        envelopes: { byTargetKey: new Map(), preview: noop, commit: noop, cancelPreview: noop },
        actions: { toggleMasterVisibility: noop, toggleTrackVisibility: noop, addTrackLane: noop, showTrackLane: noop, hideTrackLane: noop, resizeMasterLane: noop, resizeTrackLane: noop, selectParameter: noop, overrideTarget: noop },
      }}
    />
  </AppPreferencesProvider>
  </ColorModeProvider>
), host)

flush()

Object.defineProperty(window, '__browserFixtureReady', { value: true })

Object.defineProperty(window, '__sidebarVolumeCommits', { value: () => commits })
