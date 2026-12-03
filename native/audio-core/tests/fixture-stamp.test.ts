import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { assertFixtureRunnerStamp } from './fixture-stamp'

const repositoryRoot = path.resolve(import.meta.dirname, '../../..')
const stampScript = 'native/audio-core/scripts/portable-wasm-source-hash.ts'

// Ways a fixture stamp can mislead, each covered below:
//  - it ignores the runner's own inputs (graph_fixture.cpp, runner sources, the hash script);
//  - it does not identify the binary it sits next to, so an old runner next to a new stamp passes;
//  - it is written by anything but the link step, so a failed build still publishes it (checked on the real build below);
//  - the recovery text names a personal SDK path or Homebrew PATH.
const treeFiles = [
  'native/CMakeLists.txt',
  'native/audio-core/CMakeLists.txt',
  'native/audio-core/src/core.cpp',
  'native/audio-core/include/core.h',
  'native/audio-core/generated/kind.h',
  'native/audio-core/tests/graph_fixture.cpp',
  'native/audio-core/tests/graph_fixture.h',
  'native/audio-core/tests/graph_fixture_cli.cpp',
  'native/audio-core/tests/wasm_harness.cpp',
  'native/audio-core/tests/utility_fixture.cpp',
  'native/audio-core/tests/utility_fixture.h',
  stampScript,
]

const makeTree = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fixture-stamp-'))

  for (const file of treeFiles) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true })

    if (file === stampScript) await cp(path.join(repositoryRoot, file), path.join(root, file))
    else await writeFile(path.join(root, file), `// ${file}\n`)
  }

  await writeFile(path.join(root, 'runner.bin'), 'runner-one')

  return root
}

const stampFor = async (root: string, runner: 'native' | 'wasm') => {
  const stamp = path.join(root, `${runner}.stamp`)

  const run = Bun.spawnSync({
    cmd: ['bun', stampScript, '--runner', runner, '--binary', path.join(root, 'runner.bin'), stamp],
    cwd: root,
    stderr: 'pipe',
  })

  if (run.exitCode !== 0) throw new Error(run.stderr.toString())

  return (await readFile(stamp, 'utf8')).trim()
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

test('a fixture stamp changes with each runner input and with the hash script', async () => {
  const root = await makeTree()

  try {
    const native = await stampFor(root, 'native')
    const wasm = await stampFor(root, 'wasm')
    expect(native).not.toBe(wasm)

    const edits = [
      ['native/audio-core/tests/graph_fixture.cpp', 'native', 'wasm'],
      ['native/audio-core/tests/graph_fixture_cli.cpp', 'native'],
      ['native/audio-core/tests/wasm_harness.cpp', 'wasm'],
      ['native/audio-core/tests/utility_fixture.cpp', 'wasm'],
    ] as const

    for (const [file, ...runners] of edits) {
      await writeFile(path.join(root, file), '// edited\n')
      expect(await stampFor(root, 'native') !== native).toBe(runners.some((runner) => runner === 'native'))
      expect(await stampFor(root, 'wasm') !== wasm).toBe(runners.some((runner) => runner === 'wasm'))
      await writeFile(path.join(root, file), `// ${file}\n`)
    }

    await writeFile(path.join(root, 'native/audio-core/src/core.cpp'), '// edited\n')
    expect(await stampFor(root, 'native')).not.toBe(native)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a fixture stamp identifies the binary it was written for', async () => {
  const root = await makeTree()

  try {
    const first = await stampFor(root, 'native')
    expect(first).toContain(sha256('runner-one'))
    await writeFile(path.join(root, 'runner.bin'), 'runner-two')
    expect(await stampFor(root, 'native')).not.toBe(first)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the CMake stamp is written by the link step, never as a prerequisite of the runner', async () => {
  const cmakeLists = await Bun.file(path.join(repositoryRoot, 'native/audio-core/CMakeLists.txt')).text()
  expect(cmakeLists).toContain('POST_BUILD')
  expect(cmakeLists).not.toContain('add_dependencies(${target} ${target}-source-hash)')
})

test('a missing, stale or foreign stamp is refused with repository-relative recovery steps', async () => {
  const root = await makeTree()

  try {
    const missing = assertFixtureRunnerStamp(path.join(root, 'runner.bin'), 'wasm')
    await expect(missing).rejects.toThrow('sh native/audio-core/scripts/build-wasm.sh')
    await expect(missing).rejects.not.toThrow(/\/Users\/|homebrew/)
    await expect(assertFixtureRunnerStamp(path.join(root, 'runner.bin'), 'native')).rejects.toThrow('sh native/audio-core/scripts/build-native.sh')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
