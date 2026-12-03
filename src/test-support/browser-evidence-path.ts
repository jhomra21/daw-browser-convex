import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

/**
 * Browser fixtures keep generated evidence out of the checkout unless a run
 * explicitly opts in to refreshing its retained acceptance artifacts.
 */
export const browserEvidencePath = (repositoryPath: string) => {
  const retained = process.env.DAW_WRITE_ACCEPTANCE_EVIDENCE === '1'
  const relativePath = repositoryPath.replace(/^acceptance-reports\//, '')

  return retained
    ? path.resolve(process.cwd(), repositoryPath)
    : path.resolve(tmpdir(), 'daw-browser-acceptance-evidence', relativePath)
}

export const browserEvidenceUrl = (repositoryPath: string) => pathToFileURL(browserEvidencePath(repositoryPath))
