export const isClipMovePress = (
  target: unknown,
  clip: object,
  widthPx: number,
  heightPx: number,
) => {
  if (widthPx < 16 || heightPx < 40) return true;
  if (
    typeof target !== "object" ||
    target === null ||
    !("closest" in target) ||
    typeof target.closest !== "function"
  ) return false;

  const title = target.closest("[data-clip-title-bar]");

  return (
    typeof title === "object" &&
    title !== null &&
    "parentElement" in title &&
    title.parentElement === clip
  );
};
