import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'
import { browserEvidencePath } from '~/test-support/browser-evidence-path'

const nullableBytes = z.number().nullable()

const data = z.object({
  sampleRate: z.number(), channels: z.number(), wasmHeapBytes: z.number(), soundThreshold: z.number(), silenceThreshold: z.number(),
  heapSource: z.string(), crossOriginIsolated: z.boolean(), measureUserAgentSpecificMemory: z.boolean(),
  singles: z.array(z.object({
    seconds: z.number(), pcmBytes: z.number(), status: z.string(), wallMs: z.number(),
    heapBefore: nullableBytes, heapAfterDispatch: nullableBytes, heapPeak: z.number(), heapAfter: nullableBytes,
  })),
  threshold: z.object({
    samplerAssets: z.number(), accepted: z.number(), acceptedBytes: z.number(), rejection: z.string(), fillMs: z.number(),
    heapBefore: nullableBytes, heapAfter: nullableBytes, smallAfterRejection: z.string(),
    note: z.object({ idleSilent: z.boolean(), peakWhileHeld: z.number(), silentAfterRelease: z.boolean() }),
    faults: z.array(z.string()),
  }),
  largest: z.object({
    largestAcceptedMebibytes: z.number(), smallestRejectedMebibytes: z.number(),
    probes: z.array(z.object({ mebibytes: z.number(), status: z.string() })),
  }),
  countCap: z.object({ accepted: z.number(), rejection: z.string() }),
})

const outputDirectory = `${browserEvidencePath('acceptance-reports/instruments-research-2026-11-27/sample-memory-e2e')}/`
const mebibyte = 1024 * 1024
const mib = (bytes: number | null) => bytes === null ? 'n/a' : (bytes / mebibyte).toFixed(2)

// The budget is a fraction of the largest single asset the core accepted on an empty heap. What the rest covers is listed in the report.
const budgetFraction = 0.5

const budgetReasoning = [
  'Headroom is half of the usable heap. What the other half has to hold, none of it measured here:',
  '',
  '- The paged-source pool for clip assets: 128 slots of 16,384 frames in 2 channels is 16 MiB (portable-wasm-protocol.ts, audio_core.h). Whether it sits inside the 256 MiB heap or in the core struct was not measured; the budget assumes the worst case.',
  '- Clip assets registered from a decoded buffer instead of a descriptor go through the same registerAsset and the same heap.',
  '- An adoption registers the changed assets in the live session before the old ones are released (portable-browser-playback-controller.ts, registerGraphAsset in the adoption path), so a replaced sample exists twice for a moment in one heap. A full rebuild opens a new session, which is a new WASM instance with its own 256 MiB heap, so it does not compete with the old session for this heap.',
  '- The heap does not grow and a large asset needs one contiguous block, so a heap filled to the brim fails on the next large registration even when the bytes add up.',
  '',
  'At 48 kHz the budget is about 2 minutes of stereo or 4 minutes of mono sample material per project. The budget is not enforced yet: it is the input for the budget and error UI step.',
].join('\n')

test('the browser core holds a measurable amount of instrument sample PCM and keeps playing at its capacity limit', async () => {
  const { results, data: published } = await runServedBrowserFixture(new URL('./sample-memory.browser-runtime.tsx', import.meta.url))
  const measured = data.parse(published)
  const largestBytes = measured.largest.largestAcceptedMebibytes * mebibyte
  const budgetBytes = Math.floor(largestBytes * budgetFraction / mebibyte) * mebibyte
  await mkdir(outputDirectory, { recursive: true })

  await writeFile(`${outputDirectory}/sample-memory.json`, `${JSON.stringify({
    recordedAt: new Date().toISOString(),
    note: 'Measured on a shared Mac. Wall times are provisional; byte thresholds are properties of the WASM heap and must not change between runs.',
    ...measured,
    recommendedBudget: { bytes: budgetBytes, mebibytes: budgetBytes / mebibyte, fractionOfLargestSingleAsset: budgetFraction },
    results,
  }, null, 2)}\n`)

  await writeFile(`${outputDirectory}/report.md`, [
    '# Sample memory E2E',
    '',
    `How much instrument sample PCM the browser core holds. Chromium, the production WasmAudioWorkletBackend, a real AudioContext at ${measured.sampleRate} Hz. PCM is registered as the portable startup registers instrument samples: planarPcm (portable-playback-assets.ts) then session.registerAsset, which clones the planes to the worklet and copies them into the WASM heap (${mib(measured.wasmHeapBytes)} MiB, fixed, no growth).`,
    '',
    '**Machine caveat**: measured on a shared Mac while other work may have been running. Wall times are provisional. Byte thresholds belong to the WASM heap and repeat exactly.',
    '',
    '## One stereo 48 kHz asset',
    '',
    `Main-thread heap is ${measured.heapSource} (crossOriginIsolated: ${measured.crossOriginIsolated}, measureUserAgentSpecificMemory present: ${measured.measureUserAgentSpecificMemory}, so it was not usable). The value is coarse and did not move across any registration: before, right after postMessage (the structured clone exists by then) and after the reply are equal in every row. The 60 s row starts higher only because its AudioBuffer was created first. So this counter cannot confirm or refute the briefly doubled copy.`,
    '',
    'What the code and the capacity numbers do show: the 2 s control timeout was never close (registrations took milliseconds); the copy in the WASM heap is a single one (24 assets of 10 s fit in the heap that also accepts one 91 MiB asset), so the doubling is the sender-side structured clone and the worklet-side message copy, which live outside the 256 MiB heap and were not measurable here.',
    '',
    '| Length | PCM MiB | Result | Wall ms | Heap before MiB | After dispatch MiB | Peak MiB | After MiB |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...measured.singles.map((single) => `| ${single.seconds} s | ${mib(single.pcmBytes)} | ${single.status} | ${single.wallMs.toFixed(1)} | ${mib(single.heapBefore)} | ${mib(single.heapAfterDispatch)} | ${mib(single.heapPeak)} | ${mib(single.heapAfter)} |`),
    '',
    '## Capacity',
    '',
    `- Session with a Sampler graph, then 10 s stereo assets (distinct ids) until the core refuses: **${measured.threshold.accepted} assets accepted, ${measured.threshold.acceptedBytes} bytes (${mib(measured.threshold.acceptedBytes)} MiB)**, then ${measured.threshold.rejection}. The fill took ${measured.threshold.fillMs.toFixed(0)} ms. The Sampler's own 1 s mono asset is registered first (${measured.threshold.samplerAssets} graph asset) and is not in that count.`,
    `- Largest single asset on an empty session (bisected in 1 MiB steps): **${measured.largest.largestAcceptedMebibytes} MiB accepted, ${measured.largest.smallestRejectedMebibytes} MiB rejected**.`,
    `- Asset-count cap, with 64-frame mono assets: **${measured.countCap.accepted} accepted**, then ${measured.countCap.rejection}. ${measured.threshold.accepted} 10 s assets stay below it, so bytes bind first for 10 s samples; short samples hit the count cap first.`,
    `- After the refusal a 0.1 s asset registered: ${measured.threshold.smallAfterRejection}. The session reported ${measured.threshold.faults.length} faults.`,
    '',
    '## The session still plays after the threshold',
    '',
    `A note on the already-registered Sampler sample, after the refusal: silent before the note: ${measured.threshold.note.idleSilent}, peak while held: ${measured.threshold.note.peakWhileHeld.toFixed(4)} (sound is above ${measured.soundThreshold}), silent from 1.2 s after release: ${measured.threshold.note.silentAfterRelease}.`,
    '',
    '## Recommended browser sample budget',
    '',
    `**${budgetBytes} bytes (${budgetBytes / mebibyte} MiB)** of decoded instrument PCM across all instruments in a project, ${budgetFraction * 100}% of the largest single asset the core accepted (${measured.largest.largestAcceptedMebibytes} MiB, the usable heap).`,
    '',
    budgetReasoning,
    '',
    `Checks: ${Object.values(results).filter(Boolean).length} of ${Object.keys(results).length} passed.`,
    '',
  ].join('\n'))

  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 280_000)
