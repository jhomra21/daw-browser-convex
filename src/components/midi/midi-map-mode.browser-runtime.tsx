// Page side of the MIDI Map Mode E2E (driver: midi-map-mode.browser.test.ts). The real MIDI access provider reads a stand-in Web MIDI
// input, the real Map Mode controller commits through the real local project control service in IndexedDB, and the real history hook
// undoes and redoes. The controls are the product's own AutomatedKnob and MixerVolumeSlider, the toggle and the Mapping Browser.
import '~/index.css'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createSignal, For, Show } from 'solid-js'
import type { ProjectMidiMapping } from '@daw-browser/shared'
import { getAutomationParameterDescriptor } from '@daw-browser/shared'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider, useMidiAccess } from '~/context/midi-access'
import { MidiMapModeContext } from '~/context/midi-map-mode'
import { createMidiMapMode, type MidiMapMode } from '~/hooks/create-midi-map-mode'
import { useTimelineHistory } from '~/hooks/useTimelineHistory'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createProjectControlClient } from '~/lib/project-control-client'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import AutomatedKnob from '~/components/effects/AutomatedKnob'
import MixerVolumeSlider from '~/components/timeline/MixerVolumeSlider'
import { MidiMapToggle } from '~/components/timeline/MidiMapToggle'
import { MappingBrowser } from '~/components/midi/MappingBrowser'

const scenarios: Record<string, boolean> = {}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The fixture waits for the page to settle; the product code under test never polls.
const eventually = async (check: () => boolean | Promise<boolean>) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (await check()) return true
    await sleep(10)
  }

  return false
}

// ---- a Web MIDI input the provider reads like hardware ----
const listeners = new Set<(event: { data: number[]; timeStamp: number }) => void>()

const input = {
  id: 'fixture-input',
  name: 'Fixture controller',
  manufacturer: null,
  state: 'connected',
  addEventListener: (_type: string, listener: (event: { data: number[]; timeStamp: number }) => void) => { listeners.add(listener) },
  removeEventListener: (_type: string, listener: (event: { data: number[]; timeStamp: number }) => void) => { listeners.delete(listener) },
  close: async () => ({}),
}

Object.defineProperty(navigator, 'requestMIDIAccess', {
  configurable: true,
  value: async () => ({ inputs: new Map([[input.id, input]]), addEventListener: () => undefined, removeEventListener: () => undefined }),
})

const send = (...data: number[]) => { for (const listener of listeners) listener({ data, timeStamp: performance.now() }) }

const main = async () => {
  // ---- the project: two audio tracks, each with a Delay ----
  const project = await createLocalProject(`Map Mode ${crypto.randomUUID()}`)
  const control = createProjectControlClient({ projectId: project.id, userId: 'local', convexClient, convexApi })

  const commitActions = async (actions: Parameters<typeof control.commitV1>[0]['actions']) => {
    const snapshot = await control.snapshotV2()
    const request = { version: 'v1', projectId: project.id, expectedRevision: snapshot.project.revision, actions } as const
    const preview = await control.previewV1(request)
    const approval = preview.approval?.required ? await control.requestApprovalV1(request) : undefined

    await control.commitV1({ ...request, idempotencyKey: crypto.randomUUID(), ...(approval && { approvalToken: approval.approvalToken }) })
  }

  const addTrackWithDelay = async (name: string) => {
    await commitActions([
      { kind: 'track.create', clientRef: name, trackKind: 'audio', name },
      { kind: 'effect.upsert', target: { kind: 'track', track: { source: 'client', clientRef: name } }, clientRef: `${name}-delay`, effectKind: 'delay' },
    ])

    const snapshot = await control.snapshotV2()
    const track = snapshot.tracks.find((entry) => entry.name === name)
    const processor = snapshot.processors.find((entry) => 'trackId' in entry.target && entry.target.trackId === track?.id)

    if (!track || !processor?.instanceId) throw new Error(`Expected track ${name} with a Delay.`)

    return { id: track.id, name, instanceId: processor.instanceId }
  }

  const trackA = await addTrackWithDelay('Alpha')
  const trackB = await addTrackWithDelay('Beta')

  // ---- the page ----
  type Strip = typeof trackA

  let map: MidiMapMode | undefined
  let history: ReturnType<typeof useTimelineHistory> | undefined
  const automationSelections: string[] = []
  const knobWrites: string[] = []

  const ControlStrip = (props: { strip: Strip; parameters: readonly string[] }) => (
    <div class="flex items-center gap-3 border-b border-border p-3">
      <div class="w-16 text-xs font-medium">{props.strip.name}</div>
      <div class="w-40">
        <MixerVolumeSlider
          value={1}
          disabled={false}
          automated={false}
          ariaLabel={`${props.strip.name} volume`}
          title={`${props.strip.name} volume`}
          mapTargetKey={props.strip.id}
          onSelect={() => { automationSelections.push(`${props.strip.name} volume`) }}
          onPreview={() => { knobWrites.push(`${props.strip.name} volume`) }}
          onCommit={() => undefined}
          onCancel={() => undefined}
          onReset={() => undefined}
        />
      </div>
      <For each={props.parameters}>{(parameterId) => {
        const descriptor = getAutomationParameterDescriptor(parameterId)

        if (!descriptor) throw new Error(`Unknown parameter ${parameterId}`)

        return (
          <AutomatedKnob
            parameterId={parameterId}
            label={parameterId}
            ariaLabel={`${props.strip.name} ${parameterId}`}
            value={descriptor.defaultValue}
            min={descriptor.min}
            max={descriptor.max}
            onValueChange={() => { knobWrites.push(`${props.strip.name} ${parameterId}`) }}
            automation={{
              onAutomationParameterTouch: (id) => {
                if (map?.select({ targetKey: props.strip.id, parameterId: id, effectInstanceId: props.strip.instanceId })) return
                automationSelections.push(`${props.strip.name} ${id}`)
              },
            }}
          />
        )
      }}</For>
    </div>
  )

  const Harness = () => {
    const [replays, setReplays] = createSignal(0)
    const midi = useMidiAccess()

    history = useTimelineHistory({
      projectId: () => project.id,
      userId: () => 'local',
      getTracks: () => [],
      convexClient,
      convexApi,
      grantTrackWrite: () => undefined,
      grantClipWrite: () => undefined,
      persistLocalMix: () => undefined,
      getActions: () => unusedHistoryActions,
      onMidiMappingsChanged: () => setReplays((count) => count + 1),
    })

    map = createMidiMapMode({ projectId: () => project.id, userId: () => 'local', midi, pushHistory: history.pushHistory, trackEdit: history.trackEdit, replays })
    void midi.requestAccess().then(() => midi.setInputSelected(input.id, true))

    return (
      <MidiMapModeContext value={map}>
        <div id="fixture-root" class="flex h-[560px] w-[1100px] flex-col bg-background text-foreground">
          <div class="flex items-center justify-end gap-2 border-b border-border bg-timeline-background p-2">
            <MidiMapToggle />
          </div>
          <div class="flex min-h-0 flex-1">
            <Show when={map.active()}>
              <MappingBrowser widthPx={400} />
            </Show>
            <div class="min-w-0 flex-1">
              <ControlStrip strip={trackA} parameters={['delay.feedback', 'delay.timeMs', 'delay.offsetLeftPercent', 'delay.offsetRightPercent']} />
              <ControlStrip strip={trackB} parameters={['delay.feedback']} />
            </div>
          </div>
        </div>
      </MidiMapModeContext>
    )
  }

  const host = document.createElement('div')
  document.body.append(host)

  render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <MidiAccessProvider>
          <Harness />
        </MidiAccessProvider>
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)

  // ---- helpers over the real DOM ----
  const stored = async () => (await control.snapshotV2()).midiMappings
  const byId = (mappings: readonly ProjectMidiMapping[], id: string) => mappings.find((mapping) => mapping.id === id)
  const element = (selector: string) => document.querySelector<HTMLElement>(selector)
  const control_ = (label: string) => element(`[aria-label="${label}"]`)

  const pointerDown = (target: HTMLElement | null) => target?.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse',
  }))

  const key = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
  const active = () => element('button[aria-label="MIDI Map Mode"]')?.getAttribute('aria-pressed') === 'true'
  const rowOf = (id: string) => element(`[data-mapping-id="${id}"]`)

  const setValue = (field: HTMLElement | null, value: number) => {
    if (!(field instanceof HTMLInputElement)) return
    field.value = String(value)
    field.dispatchEvent(new Event('change', { bubbles: true }))
  }

  // Picks a control, sends the messages and returns the mapping that was stored for it.
  const learn = async (label: string, ...messages: number[][]) => {
    const before = await stored()
    const knob = control_(label)
    pointerDown(knob)
    const waiting = await eventually(() => knob?.hasAttribute('data-midi-map-selected') === true)

    for (const message of messages) send(...message)
    const learned = await eventually(async () => (await stored()).length === before.length + 1)
    const added = (await stored()).find((mapping) => !byId(before, mapping.id))

    return { waiting, learned, added, count: (await stored()).length }
  }

    const feedback = getAutomationParameterDescriptor('delay.feedback')
    const time = getAutomationParameterDescriptor('delay.timeMs')

    if (!feedback || !time) throw new Error('Delay descriptors are missing.')

    // ---- the switch, its shortcut and Escape ----
    scenarios['controls-act-normally-while-map-mode-is-off'] = (() => {
      const knob = control_('Alpha delay.feedback')
      pointerDown(knob)

      return automationSelections.includes('Alpha delay.feedback') && !knob?.hasAttribute('data-midi-map-assignable')
    })()

    element('button[aria-label="MIDI Map Mode"]')?.click()
    scenarios['the-midi-switch-turns-map-mode-on'] = await eventually(active)
    scenarios['the-mapping-browser-appears-with-map-mode'] = element('[data-midi-mapping-browser]') !== null
    scenarios['assignable-controls-are-highlighted'] = await eventually(() => (
      control_('Alpha delay.feedback')?.hasAttribute('data-midi-map-assignable') === true
      && control_('Alpha volume')?.className.includes('ring-cyan') === true
      && control_('Beta delay.feedback')?.hasAttribute('data-midi-map-assignable') === true
    ))

    const selectionsBefore = automationSelections.length
    const writesBefore = knobWrites.length
    const knob = control_('Alpha delay.feedback')
    pointerDown(knob)
    scenarios['a-click-picks-the-control-without-moving-it-or-selecting-automation'] = await eventually(() => knob?.hasAttribute('data-midi-map-selected') === true)
      && automationSelections.length === selectionsBefore && knobWrites.length === writesBefore
    scenarios['only-the-picked-control-shows-it-is-waiting'] = control_('Alpha delay.timeMs')?.hasAttribute('data-midi-map-selected') === false
      && control_('Alpha volume')?.hasAttribute('data-midi-map-selected') === false

    key({ key: 'Escape', code: 'Escape' })
    scenarios['escape-leaves-map-mode-and-drops-the-pick'] = await eventually(() => !active() && element('[data-midi-mapping-browser]') === null)
    send(0xb0, 74, 90)
    await sleep(150)
    scenarios['a-message-after-escape-maps-nothing'] = (await stored()).length === 0

    key({ key: 'm', code: 'KeyM', ctrlKey: true })
    scenarios['ctrl-m-turns-map-mode-on'] = await eventually(active)
    key({ key: 'm', code: 'KeyM', metaKey: true })
    scenarios['cmd-m-turns-map-mode-off'] = await eventually(() => !active())
    key({ key: 'm', code: 'KeyM', ctrlKey: true })
    await eventually(active)

    // ---- learning: CC, pitch bend, channel pressure, note, poly pressure ----
    const cc = await learn('Alpha delay.feedback', [0xb1, 74, 64], [0xb1, 74, 65], [0xb1, 74, 66])
    scenarios['learns-a-cc-from-the-next-message'] = cc.waiting && cc.learned && cc.added !== undefined
      && JSON.stringify(cc.added.source) === JSON.stringify({ kind: 'cc', controller: 74, channel: 2 })
      && cc.added.target.parameterId === 'delay.feedback'
      && 'trackId' in cc.added.target && cc.added.target.trackId === trackA.id
      && cc.added.target.processorInstanceId === trackA.instanceId
    scenarios['a-burst-of-messages-makes-one-mapping'] = cc.count === 1
    scenarios['a-new-mapping-spans-the-full-parameter-range'] = cc.added?.outputMin === feedback.min && cc.added.outputMax === feedback.max
    scenarios['the-new-mapping-is-listed-in-the-mapping-browser'] = cc.added !== undefined
      && (rowOf(cc.added.id)?.textContent ?? '').includes('CC 74 · Ch 2')
      && (rowOf(cc.added.id)?.textContent ?? '').includes('Alpha >')

    send(0xb1, 74, 100)
    await sleep(150)
    scenarios['a-message-with-nothing-picked-maps-nothing'] = (await stored()).length === 1

    const bend = await learn('Alpha delay.timeMs', [0x90, 60, 0], [0x80, 60, 0], [0xe0, 0, 64], [0xe0, 1, 64])
    scenarios['learns-pitch-bend-and-ignores-note-off-while-waiting'] = bend.waiting && bend.learned && bend.added !== undefined
      && JSON.stringify(bend.added.source) === JSON.stringify({ kind: 'pitch-bend', channel: 1 })
      && bend.added.target.parameterId === 'delay.timeMs' && bend.count === 2

    const pressure = await learn('Alpha volume', [0xd2, 90])
    scenarios['learns-channel-pressure-for-track-volume'] = pressure.waiting && pressure.learned && pressure.added !== undefined
      && JSON.stringify(pressure.added.source) === JSON.stringify({ kind: 'channel-pressure', channel: 3 })
      && pressure.added.target.parameterId === 'volume' && 'trackId' in pressure.added.target
      && pressure.added.target.trackId === trackA.id && pressure.added.target.processorInstanceId === undefined
      && pressure.added.outputMin === 0

    const note = await learn('Alpha delay.offsetLeftPercent', [0x90, 36, 100])
    scenarios['learns-a-note-from-a-note-on'] = note.waiting && note.learned && note.added !== undefined
      && JSON.stringify(note.added.source) === JSON.stringify({ kind: 'note', pitch: 36, channel: 1 })
      && note.added.target.parameterId === 'delay.offsetLeftPercent'

    const poly = await learn('Alpha delay.offsetRightPercent', [0xa0, 60, 50])
    scenarios['learns-poly-pressure-with-its-key'] = poly.waiting && poly.learned && poly.added !== undefined
      && JSON.stringify(poly.added.source) === JSON.stringify({ kind: 'poly-pressure', channel: 1, pitch: 60 })

    // The same source on another parameter, and a second source on the same parameter: nothing is replaced.
    const fanOut = await learn('Beta delay.feedback', [0xb1, 74, 12])
    const fanIn = await learn('Alpha delay.feedback', [0xb0, 21, 5])
    scenarios['fan-out-and-fan-in-are-both-listed'] = fanOut.learned && fanIn.learned && (await stored()).length === 7
      && document.querySelectorAll('[data-mapping-id]').length === 7

    // ---- the Mapping Browser edits a range, inverts it, and history undoes it ----
    const target = cc.added

    if (!target) throw new Error('The CC mapping was not learned.')

    const minField = () => rowOf(target.id)?.querySelector<HTMLInputElement>('input[aria-label^="Minimum"]') ?? null
    const maxField = () => rowOf(target.id)?.querySelector<HTMLInputElement>('input[aria-label^="Maximum"]') ?? null

    setValue(minField(), feedback.max)
    await eventually(async () => byId(await stored(), target.id)?.outputMin === feedback.max)
    await eventually(() => Number(minField()?.value) === feedback.max)
    setValue(maxField(), feedback.min)
    const inverted = await eventually(async () => byId(await stored(), target.id)?.outputMax === feedback.min)
    const invertedRecord = byId(await stored(), target.id)
    scenarios['min-above-max-is-stored-as-an-inverted-range'] = inverted && invertedRecord?.outputMin === feedback.max && invertedRecord.outputMax === feedback.min
    scenarios['the-edited-range-shows-in-the-browser'] = await eventually(() => (
      Number(minField()?.value) === feedback.max && Number(maxField()?.value) === feedback.min
    ))
    scenarios['the-edit-is-undoable'] = history?.canUndo() === true

    history?.handleUndo()
    const undoneMax = await eventually(async () => byId(await stored(), target.id)?.outputMax === feedback.max)
    scenarios['undo-restores-the-previous-max'] = undoneMax && byId(await stored(), target.id)?.outputMin === feedback.max
    history?.handleUndo()
    const undoneMin = await eventually(async () => byId(await stored(), target.id)?.outputMin === feedback.min)
    scenarios['undo-restores-the-full-range'] = undoneMin && byId(await stored(), target.id)?.outputMax === feedback.max
    scenarios['the-browser-follows-undo'] = await eventually(() => Number((rowOf(target.id)?.querySelector<HTMLInputElement>('input[aria-label^="Minimum"]'))?.value) === feedback.min)

    history?.handleRedo()
    scenarios['redo-reapplies-the-edit'] = await eventually(async () => byId(await stored(), target.id)?.outputMin === feedback.max)

    const countBefore = (await stored()).length
    const removeButton = rowOf(poly.added?.id ?? '')?.querySelector<HTMLElement>('button[aria-label^="Remove"]')
    removeButton?.click()
    scenarios['remove-deletes-the-mapping'] = await eventually(async () => (await stored()).length === countBefore - 1) && rowOf(poly.added?.id ?? '') === null
    history?.handleUndo()
    scenarios['undo-brings-a-removed-mapping-back'] = await eventually(async () => byId(await stored(), poly.added?.id ?? '') !== undefined)
      && await eventually(() => rowOf(poly.added?.id ?? '') !== null)

    // ---- a deleted target keeps its mapping, unresolved ----
    const beta = (await stored()).find((mapping) => 'trackId' in mapping.target && mapping.target.trackId === trackB.id)

    if (!beta) throw new Error('The Beta mapping was not learned.')

    await commitActions([{ kind: 'track.delete', track: { source: 'persisted', id: trackB.id } }])
    const replacement = await addTrackWithDelay('Gamma')
    await map?.refresh()

    const afterDelete = byId(await stored(), beta.id)
    scenarios['deleting-the-target-keeps-the-mapping-record'] = JSON.stringify(afterDelete) === JSON.stringify(beta)
    scenarios['the-deleted-target-is-never-retargeted'] = (await stored()).every((mapping) => (
      mapping.id !== beta.id || ('trackId' in mapping.target && mapping.target.trackId === trackB.id && mapping.target.trackId !== replacement.id
        && mapping.target.processorInstanceId === trackB.instanceId)
    ))
    scenarios['the-browser-lists-it-as-unresolved'] = await eventually(() => rowOf(beta.id)?.hasAttribute('data-unresolved') === true)
      && (rowOf(beta.id)?.textContent ?? '').includes('Unresolved')
    scenarios['an-unresolved-mapping-cannot-be-edited'] = rowOf(beta.id)?.querySelector<HTMLInputElement>('input[aria-label^="Minimum"]')?.disabled === true
    scenarios['mappings-on-live-targets-stay-resolved'] = rowOf(target.id)?.hasAttribute('data-unresolved') === false

    // ---- removing an unresolved mapping is undoable and redoable ----
    rowOf(beta.id)?.querySelector<HTMLElement>('button[aria-label^="Remove"]')?.click()
    scenarios['removing-an-unresolved-mapping-deletes-it'] = await eventually(async () => byId(await stored(), beta.id) === undefined)
    history?.handleUndo()
    scenarios['undo-restores-the-unresolved-record-as-it-was'] = await eventually(async () => JSON.stringify(byId(await stored(), beta.id)) === JSON.stringify(beta))
    scenarios['the-restored-row-is-unresolved'] = await eventually(() => rowOf(beta.id)?.hasAttribute('data-unresolved') === true)
    history?.handleRedo()
    scenarios['redo-removes-the-unresolved-mapping-again'] = await eventually(async () => byId(await stored(), beta.id) === undefined)

    Object.defineProperty(window, '__showFixtureSection', { value: (name: string) => { Object.defineProperty(window, '__browserFixtureShown', { value: name, configurable: true }) } })
    Object.defineProperty(window, '__browserFixtureResults', { value: scenarios })
}

main().catch((error) => { Object.assign(window, { __browserFixtureError: String(error) }) })
