import type { Clip } from '@daw-browser/timeline-core/types'
import { parseHexColor } from '~/lib/color'
import type { ResolvedThemeTokens } from '~/lib/theme/theme-resolver'

type ClipThemeTokens = Pick<ResolvedThemeTokens, 'clip-audio' | 'clip-midi' | 'clip-recording'>

export const getDefaultClipColor = (clip: Pick<Clip, 'sourceKind' | 'midi'>) => {
  if (clip.sourceKind === 'recording') return 'clip-recording'

  return clip.midi ? 'clip-midi' : 'clip-audio'
}

export const trackColorForClip = (color: string | undefined) =>
  parseHexColor(color, '') || undefined

export const resolveClipColor = (color: string | undefined, tokens: ClipThemeTokens) => {
  if (color === 'clip-audio') return tokens['clip-audio']

  if (color === 'clip-midi') return tokens['clip-midi']

  if (color === 'clip-recording') return tokens['clip-recording']

  return parseHexColor(color, tokens['clip-audio'])
}
