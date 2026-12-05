import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const kick = '[data-sample-row="default:kick"]'
const snare = '[data-sample-row="default:snare"]'
const toggle = '[aria-label="Preview"]'

test('selecting a library sample previews it through a dedicated source, one at a time', async () => {
  const results = await runBrowserFixture(new URL('./browser-sample-preview.browser-runtime.tsx', import.meta.url), {
    styled: true,
    interact: async (browser) => {
      await browser('eval', 'window.__browserFixtureResults = {}')

      // Every step records the whole start/stop log, so an extra or missing source shows up in the comparison.
      const record = async (name: string, expected: string) => {
        await browser('wait', '50')
        await browser('eval', `window.__browserFixtureResults[${JSON.stringify(name)}] = window.__previewFixture.log() === ${JSON.stringify(expected)}`)
      }

      await browser('click', kick)
      await record('click starts the sample', 'start:1')
      await browser('eval', `window.__browserFixtureResults['click does not insert the sample'] = window.__previewFixture.inserts() === 0`)

      await browser('click', snare)
      await record('another sample replaces the first', 'start:1,stop:1,start:2')

      await browser('click', snare)
      await record('clicking the same row stops it', 'start:1,stop:1,start:2,stop:2')

      await browser('click', toggle)
      await browser('click', kick)
      await record('Preview off does not start a source', 'start:1,stop:1,start:2,stop:2')

      await browser('click', toggle)
      await browser('click', kick)
      await browser('click', toggle)
      await record('turning Preview off stops the sample', 'start:1,stop:1,start:2,stop:2,start:3,stop:3')

      await browser('click', toggle)
      await browser('click', kick)
      await browser('press', 'Escape')
      await record('Escape stops the sample', 'start:1,stop:1,start:2,stop:2,start:3,stop:3,start:4,stop:4')

      await browser('drag', snare, kick)
      await record('dragging a sample does not start a source', 'start:1,stop:1,start:2,stop:2,start:3,stop:3,start:4,stop:4')
      await browser('eval', `window.__browserFixtureResults['dragging a sample starts a drag'] = window.__previewFixture.dragStarts() === 1`)

      await browser('focus', kick)
      await browser('press', 'ArrowDown')
      await record('ArrowDown selects and previews the next sample', 'start:1,stop:1,start:2,stop:2,start:3,stop:3,start:4,stop:4,start:5')
      await browser('eval', `window.__browserFixtureResults['ArrowDown moves focus'] = document.activeElement === document.querySelector(${JSON.stringify(snare)})`)

      await browser('press', 'Enter')
      await browser('eval', `window.__browserFixtureResults['Enter inserts the sample'] = window.__previewFixture.inserts() === 1`)
    },
  })

  expect(results).toEqual({
    'click starts the sample': true,
    'click does not insert the sample': true,
    'another sample replaces the first': true,
    'clicking the same row stops it': true,
    'Preview off does not start a source': true,
    'turning Preview off stops the sample': true,
    'Escape stops the sample': true,
    'dragging a sample does not start a source': true,
    'dragging a sample starts a drag': true,
    'ArrowDown selects and previews the next sample': true,
    'ArrowDown moves focus': true,
    'Enter inserts the sample': true,
  })
}, 120_000)
