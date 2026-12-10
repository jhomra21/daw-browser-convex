// Page side of the track header gallery (driver: track-header-gallery.browser.test.ts). The real TrackSidebar is mounted with
// one track in each state a header can show. A section name is "<light|dark>-<mixer|nomixer>-<width>[-mastercollapsed]".
import '~/index.css'
import { unusedTimelineRename } from '~/test-support/unused-timeline-rename'
import { flush } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import TrackSidebar, { type TrackSidebarModel } from '~/components/timeline/TrackSidebar'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createRecordingTargetLock } from '~/lib/track-recording-target'
import { automationTargetKey, createAutomationTarget } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import type { TimelineTrackLayoutRow } from '~/lib/timeline-track-layout'

HTMLElement.prototype.setPointerCapture = () => undefined

const noop = () => {}

const reverb: Track = { id: 'ret-a', kind: 'audio', channelRole: 'return', name: 'Reverb', volume: 1, pan: 0, clips: [], sends: [] }
const delay: Track = { id: 'ret-b', kind: 'audio', channelRole: 'return', name: 'Delay', volume: 1, pan: 0, clips: [], sends: [] }
const sends = [{ targetId: reverb.id, amount: 0.5 }, { targetId: delay.id, amount: 0.25 }]
const base: Track = { id: '', name: '', kind: 'audio', channelRole: 'track', volume: 0.8, pan: 0, clips: [], sends }

const scrolling: Track[] = [
  { ...base, id: 'drums', name: 'Drums', color: '#e5a73b' },
  { ...base, id: 'bass', name: 'Bass', color: '#4fb4a3', volume: 0.6, pan: -0.25 },
  { ...base, id: 'pad', name: 'Pad', color: '#9b8ad9', muted: true },
  { ...base, id: 'lead', name: 'Lead', color: '#d9728a', soloed: true },
  { ...base, id: 'vox', name: 'Vox with a very long name', color: '#6aa0e0' },
  { ...base, id: 'folded', name: 'Folded', color: '#7dbb6a', collapsed: true },
  { ...base, id: 'group', channelRole: 'group', name: 'Drum Group', color: '#c28f5a', sends: [] },
  { ...base, id: 'kick', name: 'Kick', color: '#c28f5a', groupId: 'group' },
  { ...base, id: 'tall', name: 'Tall', color: '#5aa6c2' },
  { ...base, id: 'auto', name: 'Automated', color: '#b0b04a' },
  { ...base, id: 'frozen', name: 'Frozen', color: '#8a8a99' },
  { ...base, id: 'locked', name: 'Locked', color: '#c27f7f', lockedBy: 'someone-else' },
]

const all = [...scrolling, reverb, delay]
const clipLaneHeightOf = (trackId: string) => trackId === 'folded' ? 32 : trackId === 'tall' ? 160 : 96
const automationHeight = 48

const row = (track: Track, topPx: number): TimelineTrackLayoutRow => {
  const clipLaneHeightPx = clipLaneHeightOf(track.id)
  const automationHeightPx = track.id === 'auto' ? automationHeight : 0

  return { trackId: track.id, topPx, heightPx: clipLaneHeightPx + automationHeightPx, clipLaneHeightPx, automationHeightPx, depth: track.groupId ? 1 : 0, groupId: track.groupId }
}

const layoutRows = (list: Track[]) => {
  const rows: TimelineTrackLayoutRow[] = []
  let topPx = 0

  for (const track of list) {
    const next = row(track, topPx)

    rows.push(next)
    topPx += next.heightPx
  }

  return rows
}

const scrollingRows = layoutRows(scrolling)
const returnRows = layoutRows([reverb, delay])
const sum = (rows: TimelineTrackLayoutRow[]) => rows.reduce((total, entry) => total + entry.heightPx, 0)

const lock = createRecordingTargetLock(() => all)
const freezeCommand = { label: 'Freeze Track' as const, reason: undefined, run: noop, flatten: { label: 'Flatten Track' as const, reason: undefined, run: noop }, bounce: { label: 'Bounce Track in Place' as const, reason: undefined, run: noop } }
const autoKey = automationTargetKey(createAutomationTarget({ kind: 'track', trackId: 'auto' }), 'volume')

const sidebarFor = (width: number, masterCollapsed: boolean): TrackSidebarModel => {
  const footer = sum(returnRows) + (masterCollapsed ? 48 : 96) + 1

  return {
    tracks: scrolling,
    allTracks: all,
    trackById: new Map(all.map((track) => [track.id, track])),
    trackLayout: { scrollingRows, returnRows, displayTrackIds: all.map((track) => track.id), scrollingHeightPx: sum(scrollingRows), returnHeightPx: sum(returnRows) },
    scrollElement: () => undefined, contentHeightPx: 36 + sum(scrollingRows) + footer, selectedTrackId: 'bass', selectedTrackIds: [], sidebarWidth: width, bottomOffsetPx: 0, stickyFooterHeightPx: footer,
    master: { selected: false, ready: true, canEditVolume: true, volume: 1, collapsed: masterCollapsed, onClick: noop, onToggleCollapsed: noop, onVolumePreview: noop, onVolumeChange: noop },
    onTrackClick: noop, browserVst3Tracks: () => ({ disabled: new Set<string>(['kick']), silenced: new Set<string>() }),
    frozenTracks: () => new Map([['frozen', { state: 'frozen' as const, edited: false, renderedBpm: 120, ratio: 1, outsideQuality: false }]]),
    freeze: { forTrack: () => freezeCommand },
    canWriteTrackRouting: () => true,
    onSendPreview: noop, onSendChange: noop, onSendCancel: noop, onTrackOutputTargetChange: noop, onVolumeChange: noop,
    onSidebarPointerDown: noop, onToggleMute: noop, onToggleSolo: noop, recordArmTrackId: 'vox', recordingTargetLock: lock, onToggleRecordArm: noop,
    onToggleTrackCollapsed: noop, onSetTracksCollapsed: noop, onGroupTracks: noop, onUngroupTrack: noop, onMoveTrackToGroup: noop, onReorderTracks: noop,
    onSetTrackColor: noop, onResetTrackColor: noop, onAssignTrackColorToClips: noop, onResetClipColors: noop, onSelectAllClipsInGroup: noop,
    currentUserId: 'user',
    subscribeTrackLevels: (listener) => {
      listener(new Map(all.map((track, index) => [track.id, { left: 0.2 + (index % 5) * 0.15, right: 0.15 + (index % 4) * 0.2 }])))

      return noop
    },
    subscribeMasterLevels: (listener) => {
      listener({ left: 0.7, right: 0.55 })

      return noop
    },
    onVolumePreview: noop, onPanPreview: noop, onPanChange: noop, onPanCancel: noop, onDeleteTrack: noop,
    rename: unusedTimelineRename,
  }
}

const host = document.createElement('div')

host.id = 'host'

document.body.append(host)

let dispose = noop

const show = (name: string) => {
  const [theme, mixer, width, ...flags] = name.split('-')

  const colorMode = theme === 'dark' ? 'dark' : 'light'

  dispose()
  document.body.style.margin = '0'
  host.style.cssText = `width:${width}px;height:${36 + sum(scrollingRows) + sum(returnRows) + (flags.includes('mastercollapsed') ? 48 : 96) + 1 + automationHeight}px`

  dispose = render(() => (
    <ColorModeProvider initialColorMode={colorMode} storageManager={{ type: 'localStorage', get: () => colorMode, set: noop }}>
      <AppPreferencesProvider initialPreferences={{ ...defaultAppPreferences, appearance: { ...defaultAppPreferences.appearance, theme: colorMode }, timeline: { ...defaultAppPreferences.timeline, mixer: mixer === 'mixer' } }}>
        <TrackSidebar
          scrollRef={noop}
          sidebar={sidebarFor(Number(width), flags.includes('mastercollapsed'))}
          automation={{
            projectId: 'project',
            lanes: { selectedTargetsByOwnerKey: {}, selectionByTargetKey: new Map(), visibleByTrackId: { auto: true }, visibleTargetKeysByTrackId: { auto: [autoKey] }, heightsByLaneOwnerKey: { auto: automationHeight }, masterVisible: false, masterHeight: 48, effectInstancesByOwnerKey: {} },
            evaluatedValuesByTargetKey: () => new Map<string, number>(),
            envelopes: { byTargetKey: new Map(), preview: noop, commit: noop, cancelPreview: noop },
            actions: { toggleMasterVisibility: noop, toggleTrackVisibility: noop, addTrackLane: noop, showTrackLane: noop, hideTrackLane: noop, resizeMasterLane: noop, resizeTrackLane: noop, selectParameter: noop, overrideTarget: noop },
          }}
        />
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)

  flush()
  Object.defineProperty(window, '__browserFixtureShown', { value: name, configurable: true })
}

Object.defineProperty(window, '__browserFixtureReady', { value: true })

Object.defineProperty(window, '__showFixtureSection', { value: show })

show('light-nomixer-336')

Object.defineProperty(window, '__browserFixtureResults', { value: { 'gallery-mounts': document.querySelectorAll('[data-track-name]').length > 0 } })
