# Build status

## Done

- Audit tool: `npm run audit`.
- Internal ticket handler commands no longer take slash command slots (97 down to 87, then 91 with the new commands).
- Feature registry, size profiles, `/setup` (wizard and checkup), `/guide`.
- Member preferences and the "My data" screen.
- `/me` with quiet hours, time capsules and notification choices.
- `/temprole`.
- Command usage counting (counts only).
- Member feedback: welcome DM, `/me` entry, check-ins, exit survey, staff inbox, replies, `/feedback setup` and `/feedback summary`.
- Honeypot appeals: DM button, form, staff review with approve, deny and ask a question, expiry.
- Tests for all of the above. 30 of 30 test files pass.

## Not done yet

Panel commands (one command per area, replacing long command lists):
- `/mod`, `/ticket`, `/roles`, `/welcome`, `/rooms`, `/safety`, `/server`, `/content`, `/community`, `/user`, and the "Moderate" context menu.

Features:
- Cool-off room.
- Ban evasion hints.
- Knock on temporary channels.
- Event rooms.
- Event ratings and host score.
- Open-hours channels.
- Perks from member credits.
- Intro cards.
- Greeter claim.
- Mention digest.
- Channel pulse.
- Duplicate question catcher.
- Server memory book.
- Server health score.
- Setup tips job (one tip per server every 14 days).

Member value prompt features (badges, streaks, community goals, squad finder, say thanks, recaps, `/me` profile card).

## Notes for the next session

- New features register themselves in `services/features.js`. Add the entry first, then the command, then the guide text.
- Per-member choices go in `services/memberPrefs.js`. Any feature that sends a DM must call `memberPrefs.allowsDm`.
- Small per-server settings go in `services/featureSettings.js`.
- Keep `/me` and `/community` as the only places for new member and staff controls. Do not add top-level commands before the panel commands free some slots.
