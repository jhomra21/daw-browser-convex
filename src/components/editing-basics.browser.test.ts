import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

// 'keyboard type' inserts text without keydown events, which the typed-value draft listens to; press sends real key events.
const typeKeys = async (browser: (...args: string[]) => Promise<string>, text: string) => {
  for (const key of text) await browser('press', key)
}

const tempoInput = 'input[inputmode="numeric"]'
const knobLabel = (name: string) => `document.querySelector('[aria-label="${name}"]').nextElementSibling.textContent`
const allSelected = `(() => { const input = document.querySelector('${tempoInput}'); return input.selectionStart === 0 && input.selectionEnd === input.value.length })()`
const runtime = new URL('./editing-basics.browser-runtime.tsx', import.meta.url)

test('the tempo field selects its text for Cmd/Ctrl+A and on click, and keeps the key from the arrangement', async () => {
  const results = await runBrowserFixture(runtime, {
    styled: true,
    interact: async (browser) => {
      await browser('click', tempoInput)
      await browser('eval', `window.__browserFixtureResults = { 'click-selects-all': ${allSelected} }`)
      await browser('eval', `document.querySelector('${tempoInput}').setSelectionRange(1, 1)`)
      await browser('press', 'Control+a')
      await browser('eval', `window.__browserFixtureResults['mod-a-selects-all'] = ${allSelected}`)
      await typeKeys(browser, '90')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['typing-replaces-the-selection'] = JSON.stringify(window.__editingBasics().tempoCommits) === '[90]'`)
      await browser('eval', `window.__browserFixtureResults['mod-a-leaves-the-arrangement-alone'] = window.__editingBasics().selectAllClips.length === 0`)
      await browser('click', tempoInput)
      await typeKeys(browser, '87.5')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['decimal-tempo-rounds-to-the-engine-integer'] = document.querySelector('${tempoInput}').value === '88' && window.__editingBasics().bpm === 88`)
    },
  })

  expect(results).toEqual({
    'click-selects-all': true,
    'mod-a-selects-all': true,
    'typing-replaces-the-selection': true,
    'mod-a-leaves-the-arrangement-alone': true,
    'decimal-tempo-rounds-to-the-engine-integer': true,
  })
}, 120_000)

test('a knob shows what is typed and reads k, decimals, minus and units', async () => {
  const results = await runBrowserFixture(runtime, {
    styled: true,
    interact: async (browser) => {
      await browser('click', '[aria-label="Cutoff"]')
      await typeKeys(browser, '2.5k')
      await browser('eval', `window.__browserFixtureResults = { 'label-shows-the-typed-text': ${knobLabel('Cutoff')} === '2.5k' }`)
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['2.5k-is-2500-hz'] = window.__editingBasics().cutoff === 2500`)
      await typeKeys(browser, '5kHz')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['5kHz-is-5000-hz'] = window.__editingBasics().cutoff === 5000`)
      await typeKeys(browser, '99k')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['99k-clamps-to-the-range'] = window.__editingBasics().cutoff === 20000`)
      await browser('click', '[aria-label="Gain"]')
      await typeKeys(browser, '-6')
      await browser('eval', `window.__browserFixtureResults['minus-is-shown'] = ${knobLabel('Gain')} === '-6'`)
      await typeKeys(browser, 'dB')
      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['minus-6-dB-is-minus-6'] = window.__editingBasics().gain === -6`)
    },
  })

  expect(results).toEqual({
    'label-shows-the-typed-text': true,
    '2.5k-is-2500-hz': true,
    '5kHz-is-5000-hz': true,
    '99k-clamps-to-the-range': true,
    'minus-is-shown': true,
    'minus-6-dB-is-minus-6': true,
  })
}, 120_000)

test('the MIDI editor opens scrolled to the clip notes', async () => {
  const results = await runBrowserFixture(runtime, {
    styled: true,
    interact: async (browser) => {
      // Notes at pitch 72 and 76 centre on pitch 74: row 34 of 20 px, in a 400 px viewport.
      await browser('eval', `window.__browserFixtureResults = (() => {
        const scroller = [...document.querySelectorAll('#midi-editor div')].find((element) => element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === 'auto')
        return { 'notes-are-centred': Math.abs(scroller.scrollTop - (34 * 20 + 10 - scroller.clientHeight / 2)) < 1 }
      })()`)
    },
  })

  expect(results).toEqual({ 'notes-are-centred': true })
}, 120_000)

test('menu bar triggers show a focus ring for keyboard focus', async () => {
  const results = await runBrowserFixture(runtime, {
    styled: true,
    interact: async (browser) => {
      await browser('click', '#before-menu')
      await browser('press', 'Tab')
      await browser('eval', `window.__browserFixtureResults = (() => {
        const trigger = document.activeElement
        const style = getComputedStyle(trigger)
        return { 'trigger-is-focused': trigger?.textContent?.trim() === 'File', 'focus-ring-is-drawn': style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 }
      })()`)
    },
  })

  expect(results).toEqual({ 'trigger-is-focused': true, 'focus-ring-is-drawn': true })
}, 120_000)
