import { expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const pointSchema = z.object({ startSec: z.number(), duration: z.number(), leftPadSec: z.number(), bufferOffsetSec: z.number() })

const truthSchema = z.object({
  bpm: z.number(),
  loop: z.object({ enabled: z.boolean(), startSec: z.number(), endSec: z.number() }),
  clips: z.record(z.string(), pointSchema),
  automation: z.array(z.number()),
  locators: z.array(z.object({ id: z.string(), timeSec: z.number() })),
})

type Truth = z.infer<typeof truthSchema>

type Browser = (...args: string[]) => Promise<string>

type TransportReading = { sec: number; playing: boolean }

const ARTIFACT = new URL('../../../acceptance-reports/clips-follow-tempo/local-tempo-120-to-90.json', import.meta.url)

const beats = (seconds: number, bpm: number) => seconds * bpm / 60
const near = (actual: number, expected: number) => Math.abs(actual - expected) < 1e-6

// Everything goes through Chromium's real input: the tempo field is typed into and Ctrl+Z is a real key; the stored rows are only read.
const exercise = async (browser: Browser) => {
  const read = async () => truthSchema.parse(JSON.parse(JSON.parse(await browser('eval', '(async () => JSON.stringify(await window.__tempoFixture.truth()))()'))))

  const readTransport = async (): Promise<TransportReading> => JSON.parse(JSON.parse(await browser('eval', `JSON.stringify({
    sec: Number(document.querySelector('[aria-label="Playhead position"]')?.getAttribute('aria-valuenow') ?? 0),
    playing: [...document.querySelectorAll('button[aria-label="Pause"]')].some(button => button.getClientRects().length > 0),
  })`)))

  // The driver waits for the stored tempo; the product code under test never polls.
  const bpmIs = async (bpm: number) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      if ((await read()).bpm === bpm) return true
      await Bun.sleep(50)
    }

    return false
  }

  const tempoInput = 'input[inputmode="numeric"]'
  const before = await read()
  await browser('press', 'Space')

  let started: TransportReading | undefined

  for (let attempt = 0; attempt < 200; attempt++) {
    const current = await readTransport()

    if (current.playing && current.sec >= 6) {
      started = current
      break
    }

    await Bun.sleep(50)
  }

  await browser('fill', tempoInput, '90')
  const beforeTempo = await readTransport()
  await browser('press', 'Enter')
  const changed = await bpmIs(90)
  const after = await read()
  const afterTempo = await readTransport()

  const playingBeatPreserved = started !== undefined
    && afterTempo.playing
    && Math.abs(beats(afterTempo.sec, 90) - beats(beforeTempo.sec, 120)) < 0.05
    && after.loop.enabled
    && afterTempo.sec >= after.loop.startSec
    && afterTempo.sec < after.loop.endSec

  // The tempo field blurs on Enter in the product; focus returns to the page so the key reaches the timeline.
  await browser('eval', 'document.activeElement?.blur()')

  if (afterTempo.playing) await browser('press', 'Space')
  await browser('press', 'Control+z')
  const restored = await bpmIs(120)
  const undone = await read()
  await browser('press', 'Control+z')
  const secondUndo = await read()

  return { changed, restored, before, after, undone, secondUndo, playingBeatPreserved, beforeTempo, afterTempo, started }
}

const verify = (before: Truth, after: Truth, undone: Truth, secondUndo: Truth) => {
  const results: Record<string, boolean> = {}
  const check = (name: string, ok: boolean) => { results[name] = ok }
  const beatsOf = (truth: Truth, id: string, key: 'startSec' | 'duration' | 'leftPadSec') => beats(truth.clips[id]?.[key] ?? Number.NaN, truth.bpm)

  for (const id of ['midi', 'warped', 'repitched']) {
    check(`${id}-start-keeps-its-beat`, near(beatsOf(after, id, 'startSec'), beatsOf(before, id, 'startSec')))
    check(`${id}-duration-keeps-its-beats`, near(beatsOf(after, id, 'duration'), beatsOf(before, id, 'duration')))
  }

  for (const id of ['warped', 'repitched']) check(`${id}-left-pad-keeps-its-beats`, near(beatsOf(after, id, 'leftPadSec'), beatsOf(before, id, 'leftPadSec')))
  check('midi-left-pad-stays-in-seconds', after.clips.midi?.leftPadSec === before.clips.midi?.leftPadSec)
  check('unwarped-start-keeps-its-beat', near(beatsOf(after, 'unwarped', 'startSec'), beatsOf(before, 'unwarped', 'startSec')))
  check('unwarped-length-stays-in-seconds', after.clips.unwarped?.duration === before.clips.unwarped?.duration)
  check('unwarped-left-pad-stays-in-seconds', after.clips.unwarped?.leftPadSec === before.clips.unwarped?.leftPadSec)
  check('source-offsets-stay', ['warped', 'repitched', 'unwarped'].every((id) => after.clips[id]?.bufferOffsetSec === before.clips[id]?.bufferOffsetSec))
  check('automation-keeps-its-beats', after.automation.every((sec, index) => near(beats(sec, after.bpm), beats(before.automation[index] ?? Number.NaN, before.bpm))))
  check('locator-keeps-its-beat', after.locators.every((locator, index) => near(beats(locator.timeSec, after.bpm), beats(before.locators[index]?.timeSec ?? Number.NaN, before.bpm))))
  check('loop-brace-keeps-its-beats', near(beats(after.loop.startSec, after.bpm), beats(before.loop.startSec, before.bpm)) && near(beats(after.loop.endSec, after.bpm), beats(before.loop.endSec, before.bpm)))
  check('loop-enabled-stays', after.loop.enabled === before.loop.enabled)
  check('undo-restores-the-exact-rows', JSON.stringify(undone) === JSON.stringify(before))
  check('second-undo-does-not-change-the-tempo', secondUndo.bpm === undone.bpm)

  return results
}

test('typing a tempo keeps every beat position of a local project and one Ctrl+Z restores the exact seconds', async () => {
  const outcome: Record<string, boolean> = {}
  let captured: Awaited<ReturnType<typeof exercise>> | undefined

  await runBrowserFixture(new URL('./tempo-follow.browser-runtime.tsx', import.meta.url), {
    styled: true,
    served: true,
    viewport: { width: 1400, height: 1000 },
    interact: async (browser) => {
      captured = await exercise(browser)
      Object.assign(outcome, { 'tempo-field-changes-the-project-tempo': captured.changed, 'undo-restores-the-tempo': captured.restored, 'playing-tempo-change-preserves-the-beat-and-transport': captured.playingBeatPreserved }, verify(captured.before, captured.after, captured.undone, captured.secondUndo))
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  if (captured) {
    await mkdir(new URL('./', ARTIFACT), { recursive: true })
    await writeFile(ARTIFACT, JSON.stringify({ change: '120 to 90 BPM through the tempo field while playing, then Ctrl+Z', results: outcome, before: captured.before, after: captured.after, undone: captured.undone, secondUndo: captured.secondUndo, started: captured.started, beforeTempo: captured.beforeTempo, afterTempo: captured.afterTempo }, null, 2) + '\n')
  }

  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 300_000)
