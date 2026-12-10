import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const typeKeys = async (browser: (...args: string[]) => Promise<string>, text: string) => {
  for (const key of text) await browser('press', key)
}

// Ways typed entry can fail: a sign or unit suffix does not parse, a percent knob reads the digits as a fraction, a value outside the range is dropped instead of clamped, and a value typed but left by Tab or a click elsewhere is thrown away instead of committed.
const cases = [
  { name: 'compressor-makeup-4', knob: 'Makeup', keys: '4', end: 'Enter', field: 'makeupDb', expected: 4 },
  { name: 'compressor-makeup-minus-12', knob: 'Makeup', keys: '-12', end: 'Enter', field: 'makeupDb', expected: -12 },
  { name: 'compressor-ratio-8', knob: 'Ratio', keys: '8', end: 'Enter', field: 'ratio', expected: 8 },
  { name: 'limiter-gain-plus-6', knob: 'Gain', keys: '+6', end: 'Enter', field: 'gainDb', expected: 6 },
  { name: 'limiter-gain-6-db', knob: 'Gain', keys: '6 dB', end: 'Enter', field: 'gainDb', expected: 6 },
  { name: 'limiter-gain-above-range-clamps', knob: 'Gain', keys: '40', end: 'Enter', field: 'gainDb', expected: 24 },
  { name: 'utility-width-150', knob: 'Width', keys: '150', end: 'Enter', field: 'width', expected: 1.5 },
  { name: 'reverb-predelay-30', knob: 'Predelay', keys: '30', end: 'Enter', field: 'preDelayMs', expected: 30 },
  { name: 'reverb-predelay-tab-commits', knob: 'Predelay', keys: '25', end: 'Tab', field: 'preDelayMs', expected: 25 },
  { name: 'utility-width-click-away-commits', knob: 'Width', keys: '50', end: 'ClickAway', field: 'width', expected: 0.5 },
] as const

test('typed values land on the device knobs', async () => {
  const results = await runBrowserFixture(new URL('./typed-device-knobs.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1700, height: 900 },
    interact: async (browser) => {
      await browser('eval', 'window.__browserFixtureResults = {}')

      for (const entry of cases) {
        await browser('click', `[role="slider"][aria-label="${entry.knob}"]`)
        await typeKeys(browser, entry.keys)

        if (entry.end === 'ClickAway') await browser('click', 'body')
        else await browser('press', entry.end)

        await browser('eval', `window.__browserFixtureResults[${JSON.stringify(entry.name)}] = window.__typedKnobParams()[${JSON.stringify(entry.field)}] === ${entry.expected}`)
      }
    },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 120_000)
