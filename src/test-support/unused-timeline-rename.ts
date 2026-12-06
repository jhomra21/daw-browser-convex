import type { TimelineRenameModel } from '~/components/timeline/create-timeline-rename'

// For fixtures that mount a track header or a clip without opening Rename.
export const unusedTimelineRename: TimelineRenameModel = {
  editing: () => undefined,
  begin: () => undefined,
  finish: async () => false,
}
