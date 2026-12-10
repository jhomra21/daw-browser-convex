// Page side of the send knob E2E (driver: track-sidebar-row-sends.browser.test.ts). The real header row is mounted with stubbed
// props, the View > Mixer preference and the list of returns as signals.
//
// How the send knobs could fail, and the scenario that catches each
// - a track row has no knob for a return, or a group or return row gets one   -> a-knob-per-return-on-track-rows, group-and-return-rows-have-no-send-knobs
// - the text is not Live's dB: "-inf" at 0, "0.0" at full                    -> db-text-*
// - double-click does not remove the send in one commit                       -> double-click-resets-to-zero-in-one-commit
// - a typed dB value commits a wrong amount, over 1, or is not one commit     -> typed-*
// - a drag commits per tick, or does not reach the sidebar for its return     -> drag-previews-then-commits-once-for-its-send
// - a locked or recording track can still be sent                             -> locked-by-another-user-is-disabled, recording-target-is-disabled
// - a return added or removed after mounting does not add or drop its knob    -> returns-added-and-removed-after-mount
// - a send knob shows while View > Mixer is off or on a collapsed row         -> hidden-while-the-mixer-is-off, collapsed-row-has-no-send-knobs
import '~/index.css'
import { unusedTimelineRename } from '~/test-support/unused-timeline-rename'
import { createComponent, createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import TrackSidebarRow from '~/components/timeline/TrackSidebarRow'
import type { Track } from '@daw-browser/timeline-core/types'
import { createRecordingTargetLock } from '~/lib/track-recording-target'

const results: Record<string, boolean> = {}

HTMLElement.prototype.setPointerCapture = () => undefined

const reverb: Track = { id: 'return-reverb', kind: 'audio', channelRole: 'return', name: 'Reverb', volume: 1, pan: 0, clips: [], sends: [] }
const delay: Track = { id: 'return-delay', kind: 'audio', channelRole: 'return', name: 'Delay', volume: 1, pan: 0, clips: [], sends: [] }

const tracks: Track[] = [
  { id: 'group-a', kind: 'audio', channelRole: 'group', name: 'Group', volume: 1, pan: 0, clips: [], sends: [] },
  reverb,
  delay,
  { id: 'track-a', kind: 'audio', channelRole: 'track', name: 'Audio', volume: 1, pan: 0, clips: [], sends: [{ targetId: reverb.id, amount: 0.5 }] },
  { id: 'track-locked', kind: 'audio', channelRole: 'track', name: 'Locked', volume: 1, pan: 0, clips: [], sends: [], lockedBy: 'someone-else' },
  { id: 'track-recording', kind: 'audio', channelRole: 'track', name: 'Recording', volume: 1, pan: 0, clips: [], sends: [] },
  { id: 'track-folded', kind: 'audio', channelRole: 'track', name: 'Folded', volume: 1, pan: 0, clips: [], sends: [], collapsed: true },
  { id: 'track-typed', kind: 'audio', channelRole: 'track', name: 'Typed', volume: 1, pan: 0, clips: [], sends: [{ targetId: reverb.id, amount: 0.25 }] },
]

const noop = () => {}
const freezeLabel = 'Freeze Track' as const
const flattenLabel = 'Flatten Track' as const
const bounceLabel = 'Bounce Track in Place' as const
const freezeCommands = { label: freezeLabel, reason: undefined, run: noop, flatten: { label: flattenLabel, reason: undefined, run: noop }, bounce: { label: bounceLabel, reason: undefined, run: noop } }
const [mixer, setMixer] = createSignal(false)
const [returns, setReturns] = createSignal<Track[]>([reverb, delay])
const lock = createRecordingTargetLock(() => tracks)
const calls: string[] = []

const sendKey = (trackId: string, targetId: string, amount: number) => `${trackId}:${targetId}:${amount.toFixed(3)}`

const model = {
  sidebar: () => ({
    currentUserId: 'user', recordArmTrackId: null, selectedTrackId: '', selectedTrackIds: [], recordingTargetLock: lock,
    browserVst3Tracks: () => ({ disabled: new Set<string>(), silenced: new Set<string>() }), frozenTracks: () => new Map(),
    freeze: { forTrack: () => freezeCommands },
    onToggleTrackCollapsed: noop, onTrackClick: noop, onGroupTracks: noop, onMoveTrackToGroup: noop, onUngroupTrack: noop,
    onSelectAllClipsInGroup: noop, rename: unusedTimelineRename, onSetTrackColor: noop, onResetTrackColor: noop, onAssignTrackColorToClips: noop,
    onResetClipColors: noop, onToggleMute: noop, onToggleSolo: noop, onToggleRecordArm: noop, onDeleteTrack: noop, onVolumePreview: noop,
    onPanPreview: noop, onPanChange: noop, onPanCancel: noop,
    onSendPreview: (trackId: string, targetId: string, amount: number) => calls.push(`preview:${sendKey(trackId, targetId, amount)}`),
    onSendChange: (trackId: string, targetId: string, amount: number) => calls.push(`commit:${sendKey(trackId, targetId, amount)}`),
    onSendCancel: (trackId: string) => calls.push(`cancel:${trackId}`),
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
  returnTracks: returns, handleTrackCollapseClick: noop, isTrackDragBlockedTarget: () => false,
  startTrackDrag: noop, updateTrackDrag: noop, finishTrackDrag: noop, cancelTrackDrag: noop,
  suppressTrackClickId: () => undefined, setSuppressTrackClickId: () => undefined, meters: {}, clippedTracks: {}, resetTrackClip: () => undefined,
  displayVolume: () => 1, displayPan: (track: { pan?: number }) => track.pan ?? 0,
  displaySendAmount: (track: Track, targetId: string) => track.sends?.find((send) => send.targetId === targetId)?.amount ?? 0,
  displayMeterLevel: () => 0, quantizeVolume: (volume: number) => volume,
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

const sendKnobs = (id: string) => [...rows.get(id)?.querySelectorAll<HTMLElement>('[role="slider"][aria-label*="send"]') ?? []]
const sendKnob = (id: string, returnName: string) => sendKnobs(id).find((knob) => knob.getAttribute('aria-label')?.endsWith(returnName)) ?? null
const sendLetter = (id: string, returnName: string) => sendKnob(id, returnName)?.querySelector('span:not([data-slider-fill])')?.textContent
const heightOf = (id: string) => rows.get(id)?.getBoundingClientRect().height ?? 0
const pointer = (target: EventTarget | null | undefined, type: string, clientY: number) => target?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse', clientX: 50, clientY }))
const key = (knob: HTMLElement | null, type: 'keydown' | 'keyup', name: string) => knob?.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: name }))

const typeAndEnter = (knob: HTMLElement | null, text: string) => {
  knob?.focus()

  for (const character of text) key(knob, 'keydown', character)
  flush()
  key(knob, 'keydown', 'Enter')
  flush()
}

flush()

const heightOff = heightOf('track-a')

results['hidden-while-the-mixer-is-off'] = tracks.every((track) => sendKnobs(track.id).length === 0)

setMixer(true)

flush()

results['a-knob-per-return-on-track-rows'] = sendKnobs('track-a').length === 2 && sendKnobs('track-locked').length === 2

results['group-and-return-rows-have-no-send-knobs'] = ['group-a', reverb.id, delay.id].every((id) => sendKnobs(id).length === 0)

results['collapsed-row-has-no-send-knobs'] = sendKnobs('track-folded').length === 0

results['db-text-half-is-minus-six'] = sendKnob('track-a', 'Reverb')?.getAttribute('aria-valuetext') === '-6.0'

results['db-text-off-is-minus-inf'] = sendKnob('track-a', 'Delay')?.getAttribute('aria-valuetext') === '-inf'

results['return-letters-follow-return-order'] = sendLetter('track-a', 'Reverb') === 'A' && sendLetter('track-a', 'Delay') === 'B'

results['row-height-is-unchanged'] = heightOff > 0 && heightOf('track-a') === heightOff

results['locked-by-another-user-is-disabled'] = sendKnobs('track-locked').every((knob) => knob.getAttribute('aria-disabled') === 'true')

lock.start('track-recording')

flush()

results['recording-target-is-disabled'] = sendKnobs('track-recording').length === 2 && sendKnobs('track-recording').every((knob) => knob.getAttribute('aria-disabled') === 'true')
  && sendKnobs('track-a').every((knob) => knob.getAttribute('aria-disabled') === 'false')

lock.release()

flush()

results['recording-release-enables-the-knobs'] = sendKnobs('track-recording').every((knob) => knob.getAttribute('aria-disabled') === 'false')

sendKnob('track-a', 'Reverb')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))

results['double-click-resets-to-zero-in-one-commit'] = calls.length === 1 && calls[0] === `commit:${sendKey('track-a', reverb.id, 0)}`

calls.length = 0

const dragging = sendKnob('track-a', 'Delay')

pointer(dragging, 'pointerdown', 200)

pointer(window, 'pointermove', 190)

pointer(window, 'pointermove', 180)

const beforeRelease = [...calls]

pointer(window, 'pointerup', 180)

results['drag-previews-then-commits-once-for-its-send'] = beforeRelease.length === 2 && beforeRelease.every((call) => call.startsWith('preview:track-a:return-delay:'))
  && calls.length === 3 && calls[2]?.startsWith('commit:track-a:return-delay:') === true && calls[2] === `commit:${calls[1]?.slice('preview:'.length)}`
  && Number(calls[2]?.split(':')[3]) > 0

calls.length = 0

const typing = sendKnob('track-typed', 'Reverb')

typing?.focus()

for (const character of '-12') key(typing, 'keydown', character)

flush()

results['typed-db-shows-in-the-field-before-enter'] = typing?.querySelector('output')?.textContent === '-12' && calls.length === 0

key(typing, 'keydown', 'Escape')

flush()

typeAndEnter(sendKnob('track-typed', 'Reverb'), '-12')

results['typed-db-commits-one-linear-amount'] = calls.length === 1 && calls[0] === `commit:${sendKey('track-typed', reverb.id, 10 ** (-12 / 20))}`

calls.length = 0

typeAndEnter(sendKnob('track-typed', 'Reverb'), '6')

results['typed-db-over-zero-clamps-to-full'] = calls.length === 1 && calls[0] === `commit:${sendKey('track-typed', reverb.id, 1)}`

calls.length = 0

typeAndEnter(sendKnob('track-typed', 'Reverb'), '-inf')

results['typed-minus-inf-removes-the-send'] = calls.length === 1 && calls[0] === `commit:${sendKey('track-typed', reverb.id, 0)}`

calls.length = 0

const garbage = sendKnob('track-typed', 'Reverb')

garbage?.focus()

key(garbage, 'keydown', 'x')

flush()

key(garbage, 'keydown', 'Escape')

flush()

results['typed-escape-discards'] = calls.length === 0

setReturns([reverb, delay, { ...delay, id: 'return-chorus', name: 'Chorus' }])

flush()

results['returns-added-and-removed-after-mount'] = sendKnobs('track-a').length === 3 && sendKnob('track-a', 'Chorus') !== null
  && sendLetter('track-a', 'Chorus') === 'C'

setReturns([delay])

flush()

results['returns-added-and-removed-after-mount'] &&= sendKnobs('track-a').length === 1 && sendKnob('track-a', 'Reverb') === null && sendKnob('track-a', 'Delay') !== null

setMixer(false)

flush()

results['hidden-again-when-switched-off'] = tracks.every((track) => sendKnobs(track.id).length === 0)

Object.defineProperty(window, '__browserFixtureResults', { value: results })
