import { FX_DEVICE_HEIGHT_PX } from '~/lib/timeline-utils'
// Page side of the Synth panel E2E (driver: Synth.browser.test.ts). The real Synth panel is mounted at the device-pane size over the
// real mergeSynthParams, as the effects-panel state mounts it, and every control is driven through the DOM. Each write is checked for the
// exact params it changed and for the exact fields it changed in the portable core's compiled synth state.
import { createSignal } from 'solid-js'

import { compilePortableSynthState } from '@daw-browser/audio-engine/mixer/graph-contract'
import {
  createDefaultSynthParams, isJsonObject, mergeSynthParams, normalizeSynthParams, parseJsonValue, serializeSynthParams, SYNTH_MODULATION_DESTINATIONS,
  SYNTH_MODULATION_SOURCES, SYNTH_PARAMETER_LIMITS, type JsonValue, type SynthParams, type SynthParamsUpdate,
} from '@daw-browser/shared'
import Synth from '~/components/effects/Synth'
import { mountModulationPanel, publishScenarios, settle } from '~/test-support/modulation-panel-fixture'

const paneWidth = 1499 // the Synth's natural width (93.5rem of columns plus the shell and host borders)
const paneHeight = FX_DEVICE_HEIGHT_PX // the bottom panel's FX_PANEL_HEIGHT_PX less the device chain's 4 px of padding above and below
const L = SYNTH_PARAMETER_LIMITS

const sourceLabels = ['Env 2', 'LFO', 'Key', 'Velocity', 'Modwheel', 'Pressure', 'Slide']
const destinationLabels = ['None', 'Osc 1 Gain', 'Osc 1 Shape', 'Osc 2 Gain', 'Osc 2 Detune', 'Noise Gain', 'LP Freq', 'LP Res', 'HP Freq', 'LFO Rate', 'Main Volume']
const lfoWaves = [['Sine', 'sine', 0], ['Triangle', 'triangle', 3], ['Saw Up', 'sawUp', 2], ['Saw Down', 'sawDown', 4], ['Square', 'square', 1], ['S&H', 'sampleHold', 5], ['Wander', 'wander', 6]] as const

type KnobCase = { label: string; index?: number; path: string; wire: string; limits: { min: number; max: number } }

const oscillatorKnobs = (index: 0 | 1): KnobCase[] => [
  { label: 'Level', index, path: 'oscillators.' + index + '.level', wire: 'oscillators.' + index + '.level', limits: L.oscillatorLevel },
  { label: 'Shape', index, path: 'oscillators.' + index + '.morph', wire: 'oscillators.' + index + '.morph', limits: L.oscillatorMorph },
  { label: 'Octave', index, path: 'oscillators.' + index + '.octave', wire: 'oscillators.' + index + '.octave', limits: L.oscillatorOctave },
  { label: 'Semitone', index, path: 'oscillators.' + index + '.semitone', wire: 'oscillators.' + index + '.semitone', limits: L.oscillatorSemitone },
  { label: 'Detune', index, path: 'oscillators.' + index + '.detuneCents', wire: 'oscillators.' + index + '.detuneCents', limits: L.oscillatorDetuneCents },
]

const filterKnobs: KnobCase[] = [
  { label: 'Cutoff', path: 'filter.frequencyHz', wire: 'filterCutoffHz', limits: L.filterFrequencyHz },
  { label: 'Resonance', path: 'filter.resonance', wire: 'filterResonance', limits: L.filterResonance },
  { label: 'High-pass frequency', path: 'filter.highpassHz', wire: 'filterHighpassHz', limits: L.filterHighpassHz },
  { label: 'Key tracking', path: 'filter.keyTracking', wire: 'filterKeyTracking', limits: L.filterKeyTracking },
  { label: 'Envelope amount', path: 'filter.envelopeAmountOctaves', wire: 'filterEnvelopeAmountOctaves', limits: L.filterEnvelopeAmountOctaves },
]

const lfoKnobs: KnobCase[] = [
  { label: 'Rate', path: 'lfo.frequencyHz', wire: 'lfoRateHz', limits: L.lfoFrequencyHz },
  { label: 'Pitch', path: 'lfo.pitchCents', wire: 'lfoPitchCents', limits: L.lfoPitchCents },
  { label: 'Filter depth', path: 'lfo.filterOctaves', wire: 'lfoFilterOctaves', limits: L.lfoFilterOctaves },
  { label: 'Amp depth', path: 'lfo.amp', wire: 'lfoAmplitude', limits: L.lfoAmp },
  { label: 'Pan depth', path: 'lfo.pan', wire: 'lfoPan', limits: L.lfoPan },
]

const sharedVoiceKnobs: KnobCase[] = [
  { label: 'Transpose', path: 'transpose', wire: 'transpose', limits: L.transpose },
  { label: 'Voices', path: 'polyphony', wire: 'voiceCapacity', limits: L.polyphony },
  { label: 'PB Range', path: 'pitchBendRange', wire: 'pitchBendRange', limits: L.pitchBendRange },
  { label: 'Drift', path: 'drift', wire: 'drift', limits: L.unit },
  { label: 'Gain', path: 'gain', wire: 'outputGain', limits: L.gain },
  { label: 'Pan', path: 'pan', wire: 'outputPan', limits: L.pan },
]

const thicknessKnob: KnobCase = { label: 'Thickness', path: 'thickness', wire: 'thickness', limits: L.unit }
const glideKnob: KnobCase = { label: 'Glide', path: 'glideMs', wire: 'glideMs', limits: L.glideMs }
const spreadKnob: KnobCase = { label: 'Spread', path: 'spread', wire: 'spread', limits: L.unit }
const strengthKnob: KnobCase = { label: 'Strength', path: 'strength', wire: 'strength', limits: L.unit }

type Patch = SynthParams | ReturnType<typeof compilePortableSynthState>

const json = (value: Patch) => parseJsonValue(JSON.parse(JSON.stringify(value)))

// Every leaf of a JSON value by its dotted path.
const leaves = (value: JsonValue | undefined, at = ''): [string, JsonValue | undefined][] => {
  const child = (key: string | number) => at === '' ? String(key) : at + '.' + key

  if (Array.isArray(value)) return value.flatMap((item, index) => leaves(item, child(index)))

  return isJsonObject(value) ? Object.entries(value).flatMap(([key, item]) => leaves(item, child(key))) : [[at, value]]
}

// The dotted paths at which two values differ.
const differences = (before: Patch, after: Patch) => {
  const first = new Map(leaves(json(before)))
  const second = new Map(leaves(json(after)))

  return [...new Set([...first.keys(), ...second.keys()])].filter((path) => !Object.is(first.get(path), second.get(path)))
}

// A copy of a JSON value with the leaf at the path replaced.
const withLeaf = (value: JsonValue, keys: readonly string[], leaf: JsonValue): JsonValue => {
  const [key, ...rest] = keys

  if (key === undefined) return leaf

  if (Array.isArray(value)) return value.map((item, index) => String(index) === key ? withLeaf(item, rest, leaf) : item)

  return isJsonObject(value) ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, name === key ? withLeaf(item, rest, leaf) : item])) : value
}

const same = (first: readonly string[], second: readonly string[]) => JSON.stringify([...first].sort()) === JSON.stringify([...second].sort())
const describe = (element: Element) => element.getAttribute('aria-label') ?? (element.textContent ?? '').trim().slice(0, 24) + '<' + element.tagName.toLowerCase() + '>'

const run = async () => {
  const scenarios: Record<string, boolean> = {}
  const details: Record<string, string> = {}
  const written: { name: string; audible: boolean; params: SynthParams }[] = []

  const check = (name: string, ok: boolean, detail = '') => {
    if (name in scenarios) throw new Error('Duplicate scenario ' + name)
    scenarios[name] = ok

    if (!ok) details[name] = detail
  }

  const defaults = createDefaultSynthParams()
  let current = createDefaultSynthParams()
  const [shown, setShown] = createSignal(current)
  const [disabled, setDisabled] = createSignal(false)
  const updates: SynthParamsUpdate[] = []
  const put = (params: SynthParams) => { current = params; setShown(params) }

  const panel = await mountModulationPanel(current, paneWidth, () => (
    <Synth
      params={shown()}
      disabled={disabled()}
      instanceId="synth:e2e"
      onChange={(update) => { updates.push(update); put(mergeSynthParams(current, update)) }}
      onReset={() => put(createDefaultSynthParams())}
    />
  ))

  const { host, named, choose } = panel
  host.id = 'synth-host'
  host.style.height = paneHeight + 'px'
  host.style.background = 'var(--color-background, #111)'

  // ---- probes ----
  const knob = (label: string, index = 0) => host.querySelectorAll<HTMLElement>('[role="slider"][aria-label="' + label + '"]')[index]
  const knobIsOff = (label: string, index = 0) => knob(label, index)?.getAttribute('aria-disabled') === 'true'
  const select = (label: string) => host.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')
  const visible = (labels: readonly string[]) => labels.filter((label) => knob(label) !== undefined)
  const read = (path: string) => new Map(leaves(json(current))).get(path)

  // A sweep leaves its knob at the Home limit, which can silence the patch (Gain 0, Cutoff 20 Hz); the knob goes back to its default before the next write.
  const restore = (path: string) => {
    const leaf = new Map(leaves(json(defaults))).get(path)
    const patch = json(current)

    if (leaf !== undefined && patch !== undefined) put(normalizeSynthParams(withLeaf(patch, path.split('.'), leaf)))
  }

  const pressedNow = (label: string) => named(label)?.getAttribute('aria-pressed') === 'true'
  const tab = async (label: string) => { named(label)?.click(); await settle() }

  const press = (element: HTMLElement | undefined, key: string) => {
    panel.key(element, key)
    element?.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
  }

  const pick = async (label: string, value: string) => {
    const element = select(label)

    if (element) {
      element.value = value
      element.dispatchEvent(new Event('change', { bubbles: true }))
    }

    await settle()
  }

  const setKnobPercent = async (label: string, value: number) => {
    const element = knob(label)

    if (element) {
      press(element, 'Home')
      await settle()
      const stepsFromMinimum = value + (label === 'Velocity to volume' ? 0 : 100)

      for (let index = 0; index < Math.floor(stepsFromMinimum / 10); index += 1) {
        press(element, 'PageUp')
        await settle()
      }

      for (let index = 0; index < stepsFromMinimum % 10; index += 1) {
        press(element, 'ArrowUp')
        await settle()
      }
    }

    await settle()
  }

  // Runs one action and reports the params and the compiled core fields it changed.
  const changed = async (act: () => void | Promise<void>) => {
    const before = current
    const wireBefore = compilePortableSynthState(before)

    try { await act() } catch (error) { return { params: ['threw ' + String(error)], wire: [] } }

    await settle()

    return { params: differences(before, current), wire: differences(wireBefore, compilePortableSynthState(current)) }
  }

  const expectChange = async (name: string, act: () => void | Promise<void>, params: readonly string[], wire: readonly string[]) => {
    const result = await changed(act)
    check(name, same(result.params, params) && same(result.wire, wire), 'wrote ' + JSON.stringify(result) + ' wanted ' + JSON.stringify({ params, wire }))
  }

  const remember = (name: string, audible = true) => { written.push({ name, audible, params: current }) }

  // End then Home on one knob: each lands on the limit, changes that param alone and reaches the compiled core state.
  const sweep = async (scope: string, { label, index = 0, path, wire, limits }: KnobCase) => {
    for (const [key, target] of [['End', limits.max], ['Home', limits.min]] as const) {
      const moves = read(path) !== target
      await expectChange(scope + '-' + label + '-' + (index + 1) + '-' + key + '-writes-only-' + path, () => press(knob(label, index), key), moves ? [path] : [], moves ? [wire] : [])
      check(scope + '-' + label + '-' + (index + 1) + '-' + key + '-reaches-the-limit', read(path) === target, path + ' = ' + String(read(path)) + ' wanted ' + target)
    }

    restore(path)
    await settle()
  }

  const offWritesNothing = async (scope: string, label: string, index = 0) => {
    const result = await changed(() => { press(knob(label, index), 'End'); press(knob(label, index), 'Home') })
    check(scope + '-' + label + '-' + (index + 1) + '-disabled-writes-nothing', result.params.length === 0 && result.wire.length === 0, JSON.stringify(result))
  }

  // ---- layout, labels, focus ----
  const layout = (scope: string) => {
    const shell = host.firstElementChild?.getBoundingClientRect()
    const controls = [...host.querySelectorAll<HTMLElement>('button, [role="slider"], select, input')]

    const outside = controls.flatMap((element) => {
      const box = element.getBoundingClientRect()

      return shell && box.width > 0 && (box.right > shell.right + 0.5 || box.bottom > shell.bottom + 0.5 || box.left < shell.left - 0.5 || box.top < shell.top - 0.5) ? [describe(element)] : []
    })

    const clipped = [...host.querySelectorAll<HTMLElement>('*')].flatMap((element) => (
      element.clientWidth > 0 && (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
        ? [describe(element) + ' ' + element.scrollWidth + 'x' + element.scrollHeight + ' in ' + element.clientWidth + 'x' + element.clientHeight]
        : []
    ))

    const overlaps = (first: DOMRect, second: DOMRect) => Math.min(first.right, second.right) - Math.max(first.left, second.left) > 1 && Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 1
    const boxes = controls.flatMap((element) => [{ name: describe(element), box: element.getBoundingClientRect() }]).filter(({ box }) => box.width > 0)

    const texts = [...host.querySelectorAll<HTMLElement>('*')].flatMap((element) => (
      element.childElementCount === 0 && (element.textContent ?? '').trim() !== '' ? [{ name: describe(element), box: element.getBoundingClientRect() }] : []
    ))

    const crowded = (items: typeof boxes) => items.flatMap((item, index) => items.slice(index + 1).flatMap((other) => overlaps(item.box, other.box) ? [item.name + ' x ' + other.name] : []))

    check(scope + '-layout-keeps-the-pane-width-and-height', shell?.width === paneWidth && shell.height <= paneHeight, JSON.stringify(shell && { width: shell.width, height: shell.height }))
    check(scope + '-layout-no-control-outside-the-device', outside.length === 0, outside.join(', '))
    check(scope + '-layout-nothing-clipped-or-scrolling', clipped.length === 0, clipped.join(', '))
    check(scope + '-layout-no-control-overlaps-another', crowded(boxes).length === 0, crowded(boxes).join(', '))
    check(scope + '-layout-no-text-overlaps-other-text', crowded(texts).length === 0, crowded(texts).join(', '))
  }

  const accessibility = (scope: string) => {
    const all = [...host.querySelectorAll<HTMLElement>('button, [role="slider"], select, input')]
    const unnamed = all.flatMap((element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').trim() === '' ? [describe(element)] : [])
    check(scope + '-every-control-has-an-accessible-name', unnamed.length === 0, unnamed.join(', '))

    const noFocus = all.flatMap((element) => {
      if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') return []
      element.focus()
      const style = getComputedStyle(element)

      return document.activeElement !== element || (style.outlineStyle === 'none' && style.boxShadow === 'none') ? [describe(element)] : []
    })

    check(scope + '-every-enabled-control-shows-a-focus-indicator', noFocus.length === 0, noFocus.join(', '))
  }

  // ---- defaults and the always-visible sections ----
  layout('default-lfo-tab')
  accessibility('default-lfo-tab')
  check('the-defaults-read-as-the-device-defaults', knob('Cutoff').getAttribute('aria-valuetext') === '12.0 kHz' && knob('Level', 0).getAttribute('aria-valuetext') === '70%' && select('Filter slope')?.value === '12' && select('Filter mode')?.value === 'lowpass' && select('Oscillator 1 waveform')?.value === 'sawtooth',
    [knob('Cutoff').getAttribute('aria-valuetext'), knob('Level', 0).getAttribute('aria-valuetext')].join(' | '))
  check('the-source-tabs-are-LFO-Mod-Voice-Out-Noise', [...host.querySelectorAll('[role="tab"]')].map((element) => element.textContent?.trim()).join() === 'Amp Env,Filter Env,LFO,Mod,Voice / Out,Noise')

  // ---- S5 oscillators: wave, Shape visibility, Level / Octave / Semitone / Detune, On ----
  for (const index of [0, 1] as const) {
    const scope = 'osc' + (index + 1)
    const waveLabel = 'Oscillator ' + (index + 1) + ' waveform'
    check(scope + '-shape-is-live-on-a-saw', !knobIsOff('Shape', index))

    for (const [value, wire] of [['sine', 0], ['square', 1], ['sawtooth', 2], ['triangle', 3]] as const) {
      const before = current.oscillators[index].wave
      await expectChange(scope + '-wave-' + value + '-writes-only-the-wave', () => pick(waveLabel, value), before === value ? [] : ['oscillators.' + index + '.wave'], before === value ? [] : ['oscillators.' + index + '.waveform'])
      check(scope + '-wave-' + value + '-reaches-the-core-as-' + wire, compilePortableSynthState(current).oscillators?.at(index)?.waveform === wire)
      check(scope + '-wave-' + value + '-shape-is-' + (value === 'sine' ? 'off' : 'live'), knobIsOff('Shape', index) === (value === 'sine'))
      remember(scope + '-wave-' + value)
    }

    await pick(waveLabel, 'sawtooth')

    for (const knobCase of oscillatorKnobs(index)) await sweep(scope, knobCase)

    await pick(waveLabel, 'sine')
    await offWritesNothing(scope + '-sine', 'Shape', index)
    await pick(waveLabel, 'sawtooth')

    const enabledPath = 'oscillators.' + index + '.enabled'
    await expectChange(scope + '-off-writes-only-enabled', () => named('Oscillator ' + (index + 1) + ' enabled')?.click(), [enabledPath], [enabledPath])
    check(scope + '-off-disables-its-knobs-and-wave', ['Level', 'Shape', 'Octave', 'Semitone', 'Detune'].every((label) => knobIsOff(label, index)) && select(waveLabel)?.disabled === true)
    check(scope + '-off-keeps-the-other-oscillator-live', !knobIsOff('Level', 1 - index))
    await offWritesNothing(scope + '-off', 'Level', index)
    await expectChange(scope + '-on-writes-only-enabled', () => named('Oscillator ' + (index + 1) + ' enabled')?.click(), [enabledPath], [enabledPath])
    check(scope + '-on-enables-its-knobs', ['Level', 'Octave', 'Semitone', 'Detune'].every((label) => !knobIsOff(label, index)))
  }

  // ---- S4 filter: type, slope, resonance, high-pass ----
  for (const slope of ['24', '12']) {
    await expectChange('filter-slope-' + slope + '-writes-only-the-slope', () => pick('Filter slope', slope), current.filter.slope === Number(slope) ? [] : ['filter.slope'], current.filter.slope === Number(slope) ? [] : ['filterSlope'])
    check('filter-slope-' + slope + '-reaches-the-core', compilePortableSynthState(current).filterSlope === (slope === '24' ? 1 : 0))
    await pick('Filter slope', '24')
    remember('filter-slope-24')
    await pick('Filter slope', slope)
  }

  for (const [mode, wire] of [['highpass', 1], ['bandpass', 2], ['notch', 3], ['lowpass', 0]] as const) {
    await expectChange('filter-mode-' + mode + '-writes-only-the-mode', () => pick('Filter mode', mode), ['filter.mode'], ['filterMode'])
    check('filter-mode-' + mode + '-reaches-the-core-as-' + wire, compilePortableSynthState(current).filterMode === wire)
    remember('filter-mode-' + mode)
  }

  for (const knobCase of filterKnobs) await sweep('filter', knobCase)

  await expectChange('filter-off-writes-only-enabled', () => named('Filter enabled')?.click(), ['filter.enabled'], ['filterEnabled'])
  check('filter-off-disables-its-knobs-but-not-slope-or-mode', filterKnobs.every((entry) => knobIsOff(entry.label)) && select('Filter slope')?.disabled === false && select('Filter mode')?.disabled === false)
  await offWritesNothing('filter-off', 'Cutoff')
  await expectChange('filter-on-writes-only-enabled', () => named('Filter enabled')?.click(), ['filter.enabled'], ['filterEnabled'])
  layout('filter-end-stops')
  accessibility('filter-end-stops')

  // ---- S7 LFO tab ----
  await tab('LFO')
  check('lfo-off-disables-every-lfo-control', lfoKnobs.every((entry) => knobIsOff(entry.label)) && named('LFO waveform')?.hasAttribute('disabled') === true && named('Sync the LFO rate to the tempo')?.hasAttribute('disabled') === true)
  await offWritesNothing('lfo-off', 'Pitch')
  await expectChange('lfo-on-writes-only-enabled', () => named('LFO enabled')?.click(), ['lfo.enabled'], ['lfoEnabled'])

  for (const [label, wave, wire] of lfoWaves) {
    await expectChange('lfo-wave-' + wave + '-writes-only-the-wave', () => choose('LFO waveform', label), current.lfo.wave === wave ? [] : ['lfo.wave'], current.lfo.wave === wave ? [] : ['lfoWaveform'])
    check('lfo-wave-' + wave + '-reaches-the-core-as-' + wire, compilePortableSynthState(current).lfoWaveform === wire && current.lfo.wave === wave)
    check('lfo-wave-' + wave + '-shows-its-label', named('LFO waveform')?.textContent?.trim() === label)
    remember('lfo-wave-' + wave)
  }

  for (const knobCase of lfoKnobs) await sweep('lfo', knobCase)

  await expectChange('lfo-sync-on-writes-only-sync', () => named('Sync the LFO rate to the tempo')?.click(), ['lfo.sync'], ['lfoSync'])
  check('lfo-sync-swaps-rate-for-the-division-chooser', knob('Rate') === undefined && named('LFO rate division') !== undefined)
  layout('lfo-synced')

  for (const index of [0, 3, 6, 15]) {
    const label = ['2 bars', '1 bar', '1/2.', '1/2', '1/4.', '1/4', '1/4T', '1/8.', '1/8', '1/8T', '1/16.', '1/16', '1/16T', '1/32.', '1/32', '1/32T'][index]
    await expectChange('lfo-division-' + label + '-writes-only-the-division', () => choose('LFO rate division', label), current.lfo.division === index ? [] : ['lfo.division'], current.lfo.division === index ? [] : ['lfoDivision'])
    check('lfo-division-' + label + '-reaches-the-core-as-' + index, compilePortableSynthState(current).lfoDivision === index)
  }

  remember('lfo-synced')
  await expectChange('lfo-sync-off-writes-only-sync', () => named('Sync the LFO rate to the tempo')?.click(), ['lfo.sync'], ['lfoSync'])
  check('lfo-sync-off-brings-the-rate-knob-back', knob('Rate') !== undefined && named('LFO rate division') === undefined)
  await expectChange('lfo-retrigger-off-writes-only-retrigger', () => named('Retrigger the LFO on every note')?.click(), ['lfo.retrigger'], ['lfoRetrigger'])
  check('lfo-retrigger-reads-off', pressedNow('Retrigger the LFO on every note') === false)
  await expectChange('lfo-retrigger-on-writes-only-retrigger', () => named('Retrigger the LFO on every note')?.click(), ['lfo.retrigger'], ['lfoRetrigger'])
  accessibility('lfo')

  // ---- S7 Mod tab: three slots and Vel > Vol ----
  await tab('Mod')
  layout('mod')
  accessibility('mod')
  check('mod-sources-and-destinations-match-the-core-enums', sourceLabels.length === SYNTH_MODULATION_SOURCES.length && destinationLabels.length === SYNTH_MODULATION_DESTINATIONS.length)

  for (const slot of [0, 1, 2] as const) {
    const scope = 'mod-slot' + (slot + 1)
    const base = 'modulation.' + slot + '.'
    const amountLabel = 'Modulation ' + (slot + 1) + ' amount'
    check(scope + '-amount-is-off-with-no-destination', knobIsOff(amountLabel))

    for (const [index, label] of sourceLabels.entries()) {
      await expectChange(scope + '-source-' + label + '-writes-only-the-source', () => choose('Modulation ' + (slot + 1) + ' source', label), current.modulation[slot].source === SYNTH_MODULATION_SOURCES[index] ? [] : [base + 'source'], current.modulation[slot].source === SYNTH_MODULATION_SOURCES[index] ? [] : [base + 'source'])
      check(scope + '-source-' + label + '-reaches-the-core-as-' + index, compilePortableSynthState(current).modulation?.at(slot)?.source === index && current.modulation[slot].source === SYNTH_MODULATION_SOURCES[index])
      remember(scope + '-source-' + label, false)
    }

    for (const [index, label] of destinationLabels.entries()) {
      await expectChange(scope + '-destination-' + label + '-writes-only-the-destination', () => choose('Modulation ' + (slot + 1) + ' destination', label), current.modulation[slot].destination === SYNTH_MODULATION_DESTINATIONS[index] ? [] : [base + 'destination'], current.modulation[slot].destination === SYNTH_MODULATION_DESTINATIONS[index] ? [] : [base + 'destination'])
      check(scope + '-destination-' + label + '-reaches-the-core-as-' + index, compilePortableSynthState(current).modulation?.at(slot)?.destination === index && current.modulation[slot].destination === SYNTH_MODULATION_DESTINATIONS[index])
      check(scope + '-destination-' + label + '-amount-is-' + (index === 0 ? 'off' : 'live'), knobIsOff(amountLabel) === (index === 0))

      if (index > 0) {
        for (const amount of [-100, 100, 37]) {
          await expectChange(scope + '-' + label + '-amount-' + amount + '-writes-only-the-amount', () => setKnobPercent(amountLabel, amount), [base + 'amount'], [base + 'amount'])
          const compiledAmount = compilePortableSynthState(current).modulation?.at(slot)?.amount
          const shownAmount = knob(amountLabel)?.getAttribute('aria-valuenow')
          check(scope + '-' + label + '-amount-' + amount + '-reaches-the-core', compiledAmount === amount / 100 && Number(shownAmount) === amount / 100 && host.textContent?.includes(amount + '%') === true, JSON.stringify({ compiledAmount, shownAmount, expected: amount / 100 }))
        }

        remember(scope + '-destination-' + label, false)
      }
    }

    await expectChange(scope + '-double-click-resets-the-amount', () => { knob(amountLabel)?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) }, [base + 'amount'], [base + 'amount'])
    check(scope + '-double-click-reads-zero', current.modulation[slot].amount === 0)
    await expectChange(scope + '-destination-none-writes-only-the-destination', () => choose('Modulation ' + (slot + 1) + ' destination', 'None'), [base + 'destination'], [base + 'destination'])
  }

  // Slots are independent: writing slot 2 leaves 1 and 3 alone.
  await expectChange('mod-slot2-destination-leaves-the-other-slots', () => choose('Modulation 2 destination', 'LP Freq'), ['modulation.1.destination'], ['modulation.1.destination'])
  await choose('Modulation 2 destination', 'None')

  for (const amount of [0, 50, 100]) {
    await expectChange('vel-vol-' + amount + '-writes-only-velocity-to-volume', () => setKnobPercent('Velocity to volume', amount), current.velocityToVolume === amount / 100 ? [] : ['velocityToVolume'], current.velocityToVolume === amount / 100 ? [] : ['velocityToVolume'])
    check('vel-vol-' + amount + '-reaches-the-core', compilePortableSynthState(current).velocityToVolume === amount / 100)
  }

  await setKnobPercent('Velocity to volume', 20)
  await expectChange('vel-vol-double-click-resets-to-default', () => { knob('Velocity to volume')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) }, ['velocityToVolume'], ['velocityToVolume'])
  check('vel-vol-default-is-full', current.velocityToVolume === defaults.velocityToVolume)

  // ---- S6 voices, S8 global ----
  await tab('Voice / Out')
  const voiceOnly = ['Thickness', 'Glide', 'Spread', 'Strength']
  const modes = { poly: [], mono: ['Thickness', 'Glide'], stereo: ['Spread'], unison: ['Strength'] } as const

  check('voices-poly-shows-no-mode-specific-knobs', same(visible(voiceOnly), []) && named('Legato') === undefined)
  layout('voices-poly')
  accessibility('voices-poly')

  for (const knobCase of sharedVoiceKnobs) await sweep('voices-poly', knobCase)

  for (const [mode, wire] of [['mono', 1], ['stereo', 2], ['unison', 3], ['poly', 0]] as const) {
    await expectChange('voice-mode-' + mode + '-writes-only-the-mode', () => pick('Voice mode', mode), ['voiceMode'], ['voiceMode'])
    check('voice-mode-' + mode + '-reaches-the-core-as-' + wire, compilePortableSynthState(current).voiceMode === wire)
    check('voice-mode-' + mode + '-shows-exactly-its-knobs', same(visible(voiceOnly), modes[mode]), visible(voiceOnly).join())
    check('voice-mode-' + mode + '-shows-Legato-only-in-mono', (named('Legato') !== undefined) === (mode === 'mono'))
    check('voice-mode-' + mode + '-keeps-the-shared-knobs', sharedVoiceKnobs.every((entry) => knob(entry.label) !== undefined))
    layout('voice-mode-' + mode)
    remember('voice-mode-' + mode)
  }

  await pick('Voice mode', 'mono')
  await sweep('voices-mono', thicknessKnob)
  check('voices-mono-glide-is-off-without-legato', knobIsOff('Glide'))
  await offWritesNothing('voices-mono-no-legato', 'Glide')
  await expectChange('voices-legato-on-writes-only-legato', () => named('Legato')?.click(), ['legato'], ['legato'])
  check('voices-legato-reads-on-and-frees-glide', pressedNow('Legato') && !knobIsOff('Glide'))
  await sweep('voices-mono', glideKnob)
  remember('voices-mono-legato-glide')
  await expectChange('voices-legato-off-writes-only-legato', () => named('Legato')?.click(), ['legato'], ['legato'])
  await named('Legato')?.click()
  await settle()
  await pick('Voice mode', 'stereo')
  await sweep('voices-stereo', spreadKnob)
  await pick('Voice mode', 'unison')
  await sweep('voices-unison', strengthKnob)
  await pick('Voice mode', 'poly')

  for (const [label, name, path] of [['Retrigger voices', 'Retrig', 'retrigger'], ['Note pitch bend', 'Note PB', 'notePitchBend'], ['Hi-Quality oscillators', 'HQ', 'hiQuality']] as const) {
    for (const state of ['off', 'on']) {
      await expectChange('toggle-' + name + '-' + state + '-writes-only-' + path, () => named(label)?.click(), [path], [path])
      check('toggle-' + name + '-' + state + '-reads-' + state, pressedNow(label) === (state === 'on') && (named(label)?.textContent ?? '').includes(state === 'on' ? 'On' : 'Off'))
      remember('toggle-' + name + '-' + state)
    }
  }

  // ---- a disabled panel takes no input ----
  setDisabled(true)
  await settle()

  const locked = await changed(() => {
    for (const entry of sharedVoiceKnobs) press(knob(entry.label), 'End')
    named('Retrigger voices')?.click()
  })

  check('a-disabled-panel-writes-nothing', locked.params.length === 0 && named('Retrigger voices')?.hasAttribute('disabled') === true && select('Voice mode')?.disabled === true, JSON.stringify(locked))
  setDisabled(false)
  await settle()

  // ---- reset, then a patch with every knob off its default and round trip through the serializer ----
  const moved = createDefaultSynthParams()
  put(moved)
  await settle()

  for (const knobCase of [...oscillatorKnobs(0), ...oscillatorKnobs(1), ...filterKnobs, ...sharedVoiceKnobs]) press(knob(knobCase.label, knobCase.index ?? 0), 'PageUp')
  await tab('LFO')
  named('LFO enabled')?.click()
  await settle()

  for (const knobCase of lfoKnobs) press(knob(knobCase.label), 'PageUp')
  await choose('LFO waveform', 'Wander')
  await tab('Mod')
  await choose('Modulation 1 source', 'Velocity')
  await choose('Modulation 1 destination', 'LP Freq')
  await setKnobPercent('Modulation 1 amount', -60)
  await choose('Modulation 3 source', 'Slide')
  await choose('Modulation 3 destination', 'Main Volume')
  await setKnobPercent('Modulation 3 amount', 45)
  await tab('Voice / Out')
  await pick('Voice mode', 'mono')
  named('Legato')?.click()
  await settle()
  press(knob('Glide'), 'PageUp')
  press(knob('Thickness'), 'PageUp')
  await pick('Filter mode', 'bandpass')
  await pick('Filter slope', '24')
  await settle()

  const stillDefault = differences(createDefaultSynthParams(), current).length
  check('every-written-knob-moved-the-patch-off-its-defaults', stillDefault > 25, 'differences ' + stillDefault)
  remember('everything-moved')

  const readoutAcrossTabs = async () => {
    const parts: string[] = []

    for (const tabName of ['Filter Env', 'Amp Env']) {
      await tab(tabName)
      parts.push(JSON.stringify([...host.querySelectorAll('[role="slider"]')].map((element) => [element.getAttribute('aria-label'), element.getAttribute('aria-valuetext'), element.getAttribute('aria-disabled')])))
    }

    for (const tabName of ['LFO', 'Mod', 'Voice / Out']) {
      await tab(tabName)

      parts.push(JSON.stringify({
        sliders: [...host.querySelectorAll('[role="slider"]')].map((element) => [element.getAttribute('aria-label'), element.getAttribute('aria-valuetext'), element.getAttribute('aria-disabled')]),
        selects: [...host.querySelectorAll<HTMLSelectElement>('select')].map((element) => [element.getAttribute('aria-label'), element.value]),
        pressed: [...host.querySelectorAll('[aria-pressed]')].map((element) => [describe(element), element.getAttribute('aria-pressed')]),
        choosers: [...host.querySelectorAll('[aria-haspopup]')].map((element) => [describe(element), element.textContent?.trim()]),
        ranges: [...host.querySelectorAll<HTMLInputElement>('input')].map((element) => [element.getAttribute('aria-label'), element.value]),
      }))
    }

    return parts.join('\n')
  }

  const before = await readoutAcrossTabs()
  const reloaded = normalizeSynthParams(JSON.parse(serializeSynthParams(current)))
  check('the-serialized-patch-parses-back-to-the-same-params', differences(current, reloaded).length === 0, differences(current, reloaded).join())
  put(reloaded)
  await settle()
  const after = await readoutAcrossTabs()
  check('the-reloaded-patch-reads-the-same-in-every-tab', before === after, 'readouts differ')
  check('the-reloaded-patch-compiles-to-the-same-core-state', differences(compilePortableSynthState(current), compilePortableSynthState(reloaded)).length === 0)

  // ---- one section per screenshot ----
  const sections = {
    oscillators: async () => {
      put(mergeSynthParams(createDefaultSynthParams(), { oscillators: [{ wave: 'square', morph: 0.6, level: 0.8 }, { wave: 'triangle', morph: 0.35, semitone: 7, octave: -1, detuneCents: 12 }] }))
      await tab('Amp Env')
      await tab('LFO')
    },
    filter: async () => {
      put(mergeSynthParams(createDefaultSynthParams(), { filter: { slope: 24, mode: 'lowpass', frequencyHz: 1800, resonance: 0.6, highpassHz: 120, keyTracking: 0.5, envelopeAmountOctaves: 2.5 } }))
      await tab('Filter Env')
    },
    voices: async () => {
      put(mergeSynthParams(createDefaultSynthParams(), { voiceMode: 'mono', legato: true, glideMs: 250, thickness: 0.6, drift: 0.3, polyphony: 8 }))
      await tab('Voice / Out')
    },
    'voices-stereo': async () => { put(mergeSynthParams(createDefaultSynthParams(), { voiceMode: 'stereo', spread: 0.8, polyphony: 12 })); await tab('Voice / Out') },
    'voices-unison': async () => { put(mergeSynthParams(createDefaultSynthParams(), { voiceMode: 'unison', strength: 0.7, polyphony: 12 })); await tab('Voice / Out') },
    lfo: async () => {
      put(mergeSynthParams(createDefaultSynthParams(), { lfo: { enabled: true, wave: 'sawUp', frequencyHz: 4.2, pitchCents: 35, filterOctaves: 1.5, amp: 0.3, pan: 0.5 } }))
      await tab('LFO')
    },
    'lfo-synced': async () => {
      put(mergeSynthParams(createDefaultSynthParams(), { lfo: { enabled: true, wave: 'sampleHold', sync: true, division: 6, retrigger: false, pitchCents: -200, filterOctaves: -2, amp: 0.5, pan: 0.2 } }))
      await tab('LFO')
    },
    mod: async () => {
      put(mergeSynthParams(createDefaultSynthParams(), {
        modulation: [{ source: 'velocity', destination: 'lpFrequency', amount: 0.6 }, { source: 'lfo', destination: 'osc1Shape', amount: -0.4 }, { source: 'pressure', destination: 'mainVolume', amount: 0.25 }],
        velocityToVolume: 0.7,
      }))
      await tab('Mod')
    },
    global: async () => {
      put(mergeSynthParams(createDefaultSynthParams(), { transpose: -5, pitchBendRange: 12, notePitchBend: false, retrigger: false, hiQuality: false, drift: 0.15, gain: 1.1, pan: -0.3 }))
      await tab('Voice / Out')
    },
  }

  Object.assign(window, {
    __showFixtureSection: async (name: string) => {
      await Object.entries(sections).find(([section]) => section === name)?.[1]()
      await settle()
      Object.assign(window, { __browserFixtureShown: name })
    },
  })

  Object.defineProperty(window, '__browserFixtureData', { value: { details, written, sections: Object.keys(sections), updateCount: updates.length } })
  publishScenarios(scenarios)
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
