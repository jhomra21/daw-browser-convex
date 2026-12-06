# Tempo

**Last updated: 2026-12-06**

Changing the project tempo keeps the arrangement on its beats, as Ableton Live does. Clips, automation, the loop and locators stay on their beat positions and move with the new tempo.

## Clips follow tempo

- **MIDI and warped audio clips** keep their beat positions and scale their length. A clip four beats long stays four beats long at any tempo.
- **Unwarped audio clips** keep their length in seconds. Their start still follows its beat.
- **Automation points, the loop brace and locators** move with the beat.
- **Frozen tracks** stay current. A tempo change alone does not make a freeze stale; see [Track Freeze](track-freeze.md#tempo).

## Changing the tempo

- A local project changes its tempo and every clip, automation point, loop and locator in one transaction.
- A cloud project changes its tempo with one `project.settings.set` action in project control. The moves are one atomic write. A change that would move more than 8,000 clips, automation lanes and locators is refused.
- Each tempo change is one undo step in both kinds of project.
- Only the project owner can change a cloud project's tempo.
- Dragging the tempo field changes the tempo when you release it, not while you drag.
- A local project's tempo cannot change while a take is recording.

## Known limits

- While the transport is playing, a tempo change does not yet keep the playhead on its beat. A stopped playhead stays on its beat.
- A collaborator's edit queued before a tempo change can land at the old seconds. This is being fixed.
