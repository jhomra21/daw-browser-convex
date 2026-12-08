# Ableton Live 12 clip appearance (arrangement)

Observed from the Live 12 manual images in this folder (1440px variants). "Seen" means visible in the image. "Inferred" means a reasonable reading that no image proves. We adopt the treatment (opacity, contrast, structure), not Ableton's colours; our clip palette and theme stay.

## Anatomy (seen)

- **Clip is one opaque solid.** A header strip and a body, both in the clip colour, separated by a thin darker line. The name sits in the header in dark text. `arrangement-clip-fade.png`, `crossfaded-clips.png`, `demo-arrangement.png`, `adjusting-track-height.png` (MIDI clip "Strum-o-Matic": header strip, then body).
- **Header strip height is fixed** (about 20 to 24 px at manual zoom) and independent of track height. When the track is short the body shrinks first. `adjusting-track-height.png`.
- **Clip colours are pastel and light**, including the saturated orange in `demo-arrangement.png`. Every clip in that image uses dark text and dark content. No clip uses light content on a dark body.
- **Content colour is neutral near-black** (charcoal waveform, black centre line, near-black MIDI notes), not a tint of the clip colour. `arrangement-clip-fade.png`, `arrangement-track.png` (purple clip, thick dark note bars), `dragging-clip-edge.png`, `split.png`.
- **Grid lines show faintly inside the body** as thin vertical lines slightly darker than the clip colour, never lighter and never competing with content. `arrangement-clip-fade.png`, `linked-track-editing-fades.png`, `arrangement-track.png`, `dragging-clip-in-the-arranger.png`. They are part of the opaque body (a darker tint of the clip colour), not the lane grid showing through. Lane grid outside clips is a separate, stronger line set (`demo-arrangement.png`, empty lane regions).
- **MIDI notes** are thin horizontal bars in near-black on the body; the vertical range is fitted to the clip's notes. `split.png`, `dragging-clip-edge.png`, `adjusting-track-height.png` (black bars on olive).
- **Waveform** is drawn as a filled envelope per channel with a black centre line, and it continues as a thin line through silence. `arrangement-clip-fade.png`, `fade-controls.png`.

## Selection (seen)

- Selected clip body turns pale cyan-white, header strip stays in the clip colour or lightens. Content stays near-black and stays readable. A dark outline surrounds the selected clip. `fade-controls.png` (selected clip pale blue with black outline and shadow), `split.png`.
- Unselected neighbours in the same image keep their clip colour. `fade-controls.png`.

## Fades and crossfades (seen)

- The fade region (the attenuated part) is shaded **darker** than the body, a muted olive tint on yellow. The unattenuated part keeps the body colour. `arrangement-clip-fade.png`.
- A black curve of about 1.5 px marks the fade gain shape. For the fade-out it runs from the top-left of the fade to the bottom-right corner. The shading is on the side where the gain is reduced. `arrangement-clip-fade.png`.
- **Handles**: hollow white squares with a black border at the clip corners (fade start and end ends) and at the fade/body boundary at the top. A small diamond sits on the curve (curve shape handle); it turns light blue when hovered. `arrangement-clip-fade.png`, `fade-controls.png`, `crossfaded-clips.png`.
- **Crossfade**: the overlap region shows two crossing black curves, a darker tinted fill, and a diamond at the crossing. Boundary between the two clips is a thin dark vertical line. `crossfaded-clips.png`.
- The waveform stays visible and dark through the shaded region, so the shading is translucent over content or drawn under it. Inferred: it is drawn under the waveform.
- The Create Fades on Clip Edges preference makes short default fades on new clips. `create-fades-on-clip-edges.png`.

## Deactivated clips (inferred)

- The clip activator is in the Clip View. `clip-activator.png`. A deactivated clip is drawn washed out with grey text and grey waveform. `fade-controls.png` shows pale clips with grey names and a grey waveform on the right, matching that treatment. Inferred, not labelled in the manual.

## Loop and boundary markers (seen)

- A clip's loop region has a distinct tint and boundaries in the sample view; the region outside the loop is dimmer. `clip-run-into-loop.png`, `inactive-loop.png`.
- Clip start and end are vertical dark lines. `dragging-clip-edge.png`.

## Ghost, drag and tiny clips

- Dragging in the arranger shows the dragged clip as a lighter translucent copy with grey text. `dragging-clip-in-the-arranger.png`. Inferred: the original stays in place until drop.
- Tiny clips and name truncation: not shown in the manual images. Inferred from `split.png` that the header strip clips the text at the clip edge with no ellipsis.

## Rules we adopt

1. Opaque body in the clip colour; the lane grid does not show through. A subtle bar/beat grid is allowed inside the clip only as a darker tint of the clip colour, below content.
2. Header strip (fixed height) holds the name; body below holds content.
3. Content colour is chosen for contrast against the clip colour (dark on light, light on dark) with a minimum contrast ratio, same for every palette colour.
4. Fade shading is darker than the body (or a darkening overlay), with a contrast-checked curve line and visible handles on every clip colour.
5. Selected clip: lighter body, outline; muted or deactivated clip: washed out, content grey.
