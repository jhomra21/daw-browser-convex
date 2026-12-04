import { describe, expect, test } from "bun:test";
import {
  rangeTrackIdsThroughDisplayOrder,
  timelinePointerCoordinates,
  laneClickInsertMarker,
  timelineTimeAtViewportX,
} from "./useTimelineSelection";

describe("rangeTrackIdsThroughDisplayOrder", () => {
  test("uses supplied display order across normal and Return sections", () => {
    expect(
      rangeTrackIdsThroughDisplayOrder(
        ["normal-a", "normal-b", "return-a", "return-b"],
        ["normal-b"],
        "return-b",
      ),
    ).toEqual(["normal-b", "return-a", "return-b"]);
  });

  test("excludes hidden descendants omitted from display order", () => {
    expect(
      rangeTrackIdsThroughDisplayOrder(
        ["group", "normal-b", "return-a"],
        ["group"],
        "return-a",
      ),
    ).toEqual(["group", "normal-b", "return-a"]);
  });

  test("anchors a visible range on the Shift target after hidden selection", () => {
    expect(
      rangeTrackIdsThroughDisplayOrder(
        ["group", "normal-target", "return-target"],
        ["hidden-child"],
        "normal-target",
      ),
    ).toEqual(["normal-target"]);

    expect(
      rangeTrackIdsThroughDisplayOrder(
        ["group", "normal-target", "return-target"],
        ["hidden-child"],
        "return-target",
      ),
    ).toEqual(["return-target"]);
  });

  test("keeps the prior range when the Shift target is absent", () => {
    expect(
      rangeTrackIdsThroughDisplayOrder(
        ["group", "normal-target"],
        ["hidden-child"],
        "missing",
      ),
    ).toEqual(["hidden-child"]);
  });
});

describe("timelinePointerCoordinates", () => {
  test("uses scrolling coordinates with the supplied ruler offset", () => {
    const coordinates = timelinePointerCoordinates(
      { clientX: 140, clientY: 260 },
      {
        scrollLeft: 10,
        scrollTop: 20,
        getBoundingClientRect: () => ({ left: 100, top: 200 }),
      },
      32,
    );

    expect(coordinates).toEqual({ x: 50, y: 48 });
  });

  test("uses Return section-local coordinates with no ruler offset", () => {
    const coordinates = timelinePointerCoordinates(
      { clientX: 140, clientY: 228 },
      {
        scrollLeft: 0,
        scrollTop: 0,
        getBoundingClientRect: () => ({ left: 100, top: 200 }),
      },
      0,
    );

    expect(coordinates).toEqual({ x: 40, y: 28 });
  });
});

describe("timelineTimeAtViewportX", () => {
  test("keeps marquee and range times anchored to a scrolled viewport", () => {
    expect(timelineTimeAtViewportX(240, 120, 12.5)).toBe(14.5);
    expect(timelineTimeAtViewportX(0, 120, 12.5)).toBe(12.5);
  });
});

describe("laneClickInsertMarker", () => {
  const rows = ["a", "b"].map((trackId, index) => ({
    trackId, topPx: index * 80, heightPx: 80, clipLaneHeightPx: 80, automationHeightPx: 0, depth: 0,
  }));

  const element = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 10, top: 0 }) };

  test("places the marker at the click time on the clicked lane", () => {
    expect(
      laneClickInsertMarker({ clientX: 310, clientY: 100 }, { element, rows, rulerOffsetPx: 0, pixelsPerSecond: 100, visibleStartSec: 2 }),
    ).toEqual({ sec: 5, trackIds: ["b"] });
  });

  test("keeps the click time and no track below the last lane", () => {
    expect(
      laneClickInsertMarker({ clientX: 110, clientY: 500 }, { element, rows, rulerOffsetPx: 0, pixelsPerSecond: 100, visibleStartSec: 0 }),
    ).toEqual({ sec: 1, trackIds: [] });
  });

  test("never places the marker before the start", () => {
    expect(
      laneClickInsertMarker({ clientX: 0, clientY: 10 }, { element, rows, rulerOffsetPx: 0, pixelsPerSecond: 100, visibleStartSec: 0 }).sec,
    ).toBe(0);
  });
});
