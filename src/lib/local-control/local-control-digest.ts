import { hashCanonicalJsonSyncV1, type ProjectSnapshotV2 } from '@daw-browser/control'

// Revision and update time are excluded so the digest only moves when the project's content does.
export const semanticSnapshotDigest = (snapshot: ProjectSnapshotV2) => {
  const { revision: _revision, updatedAt: _updatedAt, ...project } = snapshot.project

  const content = {
    project,
    tracks: snapshot.tracks,
    clips: snapshot.clips,
    processors: snapshot.processors,
    automation: snapshot.automation,
    sidechains: snapshot.sidechains,
    assets: snapshot.assets,
    assetFolders: snapshot.assetFolders,
  }

  // A project without mappings keeps the digest it was stored with before mappings existed.
  const withMappings = snapshot.midiMappings.length === 0 ? content : { ...content, midiMappings: snapshot.midiMappings }
  const withFreezes = snapshot.trackFreezes.length === 0 ? withMappings : { ...withMappings, trackFreezes: snapshot.trackFreezes }
  const withLocators = snapshot.locators.length === 0 ? withFreezes : { ...withFreezes, locators: snapshot.locators }

  return hashCanonicalJsonSyncV1(JSON.parse(JSON.stringify(withLocators)))
}
