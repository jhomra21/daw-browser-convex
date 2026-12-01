import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { computeFixtureStampText, type FixtureRunner } from '../scripts/portable-wasm-source-hash'

const repositoryRoot = path.resolve(import.meta.dirname, '../../..')

const rebuildCommand = {
  native: 'sh native/audio-core/scripts/build-native.sh',
  wasm: 'sh native/audio-core/scripts/build-wasm.sh (Emscripten must be on PATH)',
} as const

/** Refuses a runner whose stamp is missing, was written for other sources, or belongs to another binary. */
export const assertFixtureRunnerStamp = async (runnerPath: string, runner: FixtureRunner) => {
  const name = path.basename(runnerPath)
  const recovery = `Rebuild it with: ${rebuildCommand[runner]}`
  const stamp = await readFile(`${runnerPath}.source-hash.txt`, 'utf8').catch(() => undefined)

  if (stamp === undefined) throw new Error(`${name} has no source hash stamp. ${recovery}`)

  const binary = await readFile(runnerPath)
  const expected = await computeFixtureStampText(repositoryRoot, runner, createHash('sha256').update(binary).digest('hex'))

  if (stamp !== expected) throw new Error(`${name} was not built from the current audio-core sources. ${recovery}`)
}
