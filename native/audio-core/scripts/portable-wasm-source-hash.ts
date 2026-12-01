import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'

export const portableWasmBuildInputDirectories = [
  'native/audio-core/src',
  'native/audio-core/include',
  'native/audio-core/generated',
] as const

export const portableWasmBuildInputExtensions = ['.h', '.hpp', '.c', '.cc', '.cpp', '.inc'] as const

const portableWasmBuildInputCMakeFiles = [
  'native/CMakeLists.txt',
  'native/audio-core/CMakeLists.txt',
] as const

// Keep this recursive directory/extension scan aligned with the CMake GLOB_RECURSE source-hash inputs.
export const portableWasmBuildInputPaths = (repositoryRoot: string): string[] => {
  const sourcePaths = portableWasmBuildInputDirectories.flatMap((directory) => {
    const absoluteDirectory = path.join(repositoryRoot, directory)

    const visit = (currentDirectory: string): string[] => {
      const entries = readdirSync(currentDirectory, { withFileTypes: true })

      return entries.flatMap((entry) => {
        const absolutePath = path.join(currentDirectory, entry.name)

        if (entry.isDirectory()) {
          return visit(absolutePath)
        }

        const extension = path.extname(entry.name)

        return entry.isFile() && portableWasmBuildInputExtensions.some((allowed) => allowed === extension)
          ? [path.relative(repositoryRoot, absolutePath).split(path.sep).join('/')]
          : []
      })
    }

    return visit(absoluteDirectory)
  })

  return [
    ...portableWasmBuildInputCMakeFiles,
    ...sourcePaths.sort(),
  ].sort()
}

export type FixtureRunner = 'native' | 'wasm'

const hashScriptPath = 'native/audio-core/scripts/portable-wasm-source-hash.ts'

// Each fixture runner is stamped with the core sources plus what only that runner compiles and the hash script.
// Keep these aligned with the add_executable calls in native/audio-core/CMakeLists.txt.
export const fixtureRunnerInputPaths = {
  native: [
    'native/audio-core/tests/graph_fixture_cli.cpp',
    'native/audio-core/tests/graph_fixture.cpp',
    'native/audio-core/tests/graph_fixture.h',
    hashScriptPath,
  ],
  wasm: [
    'native/audio-core/tests/wasm_harness.cpp',
    'native/audio-core/tests/utility_fixture.cpp',
    'native/audio-core/tests/utility_fixture.h',
    'native/audio-core/tests/graph_fixture.cpp',
    'native/audio-core/tests/graph_fixture.h',
    hashScriptPath,
  ],
} as const satisfies Record<FixtureRunner, readonly string[]>

const hashSourcePaths = async (
  repositoryRoot: string,
  sourcePaths: readonly string[],
): Promise<string> => {
  const hash = createHash('sha256')

  for (const sourcePath of sourcePaths) {
    const bytes = await readFile(path.join(repositoryRoot, sourcePath))
    hash.update(`path:${sourcePath.length}:${sourcePath}\n`)
    hash.update(`bytes:${bytes.byteLength}\n`)
    hash.update(bytes)
    hash.update('\n')
  }

  return hash.digest('hex')
}

export const computePortableWasmSourceHash = (repositoryRoot: string): Promise<string> =>
  hashSourcePaths(repositoryRoot, portableWasmBuildInputPaths(repositoryRoot))

/** The stamp next to a fixture runner: the sources it was built from, then the binary the stamp was written for. */
export const computeFixtureStampText = async (
  repositoryRoot: string,
  runner: FixtureRunner,
  binarySha256: string,
): Promise<string> => {
  const sourceHash = await hashSourcePaths(
    repositoryRoot,
    [...portableWasmBuildInputPaths(repositoryRoot), ...fixtureRunnerInputPaths[runner]].sort(),
  )

  return `${sourceHash} ${binarySha256}\n`
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: { runner: { type: 'string' }, binary: { type: 'string' } },
    allowPositionals: true,
  })

  const outputPath = positionals[0]

  if (values.runner === undefined) {
    const sourceHash = await computePortableWasmSourceHash(process.cwd())

    if (outputPath) {
      await writeFile(outputPath, `${sourceHash}\n`)
    } else {
      console.log(sourceHash)
    }
  } else {
    if (values.runner !== 'native' && values.runner !== 'wasm') throw new Error('--runner must be native or wasm.')

    if (!values.binary || !outputPath) throw new Error('Usage: portable-wasm-source-hash.ts --runner native|wasm --binary <runner> <stamp>')

    const binarySha256 = createHash('sha256').update(await readFile(values.binary)).digest('hex')
    const stamp = await computeFixtureStampText(process.cwd(), values.runner, binarySha256)
    const staging = `${outputPath}.${process.pid}.tmp`
    await writeFile(staging, stamp)
    await rename(staging, outputPath)
  }
}
