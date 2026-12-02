import { mkdir } from 'node:fs/promises'
import { runBrowserFixture } from '../../src/test-support/browser-fixture-test-support'

const screenshots = [
  ['utility', 'Utility'],
  ['compressor', 'Compressor'],
  ['saturator', 'Saturator'],
  ['lofi', 'LoFi'],
  ['chorus', 'Chorus'],
  ['flanger', 'Flanger'],
  ['phaser', 'Phaser'],
  ['tremolo', 'Tremolo'],
  ['autopan', 'AutoPan'],
  ['ensemble', 'Ensemble'],
  ['delay', 'Delay'],
  ['reverb', 'Reverb'],
  ['spectral', 'Spectral'],
  ['spectrum', 'Spectrum'],
  ['synth', 'Synth'],
  ['sampler', 'Sampler'],
  ['drum-rack', 'DrumRack'],
  ['granular', 'Granular'],
] as const

await mkdir('public/devices', { recursive: true })

for (const [name, fixture] of screenshots) {
  const runtime = new URL(`../../src/components/effects/${fixture}.browser-runtime.tsx`, import.meta.url)
  const path = `${process.cwd()}/public/devices/${name}.png`

  try {
    await runBrowserFixture(runtime, { styled: true, dark: true, viewport: { width: 1600, height: 900 }, screenshots: { [path]: 'body > div' } })
    console.log(`Captured ${name}: ${path}`)
  } catch (error) {
    console.error(`Could not capture ${name}: ${String(error)}`)
  }
}
