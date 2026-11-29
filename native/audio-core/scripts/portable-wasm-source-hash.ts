import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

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

export const computePortableWasmSourceHash = async (
  repositoryRoot: string,
): Promise<string> => {
  const hash = createHash('sha256')

  for (const sourcePath of portableWasmBuildInputPaths(repositoryRoot)) {
    const bytes = await readFile(path.join(repositoryRoot, sourcePath))
    hash.update(`path:${sourcePath.length}:${sourcePath}\n`)
    hash.update(`bytes:${bytes.byteLength}\n`)
    hash.update(bytes)
    hash.update('\n')
  }

  return hash.digest('hex')
}

if (import.meta.main) {
  const sourceHash = await computePortableWasmSourceHash(process.cwd())
  const outputPath = process.argv[2]

  if (outputPath) {
    await writeFile(outputPath, `${sourceHash}\n`)
  } else {
    console.log(sourceHash)
  }
}
