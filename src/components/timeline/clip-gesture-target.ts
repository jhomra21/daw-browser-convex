export const isClipMovePress = (
  eventPath: readonly EventTarget[],
  titleBar: EventTarget | undefined,
  widthPx: number,
  heightPx: number,
) => widthPx < 16 || heightPx < 40 || (titleBar !== undefined && eventPath.includes(titleBar));
