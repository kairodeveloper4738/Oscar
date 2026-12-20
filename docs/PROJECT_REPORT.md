# Project report

## What is where

- `index.js` starts the bot, loads commands and events, registers slash commands and starts the background jobs.
- `commands/` has one file per slash command. `events/` has one file per Discord event. `safety/src/` holds the protection module (honeypot, anti-raid, verification) with its own commands, events and JSON settings in `safety/src/utils/store.js`.
- `services/` holds the logic. `services/database.js` and `services/schemaExtra.js` define the SQLite tables. Buttons, menus and forms are routed by custom ID prefix in `services/componentRouter.js`.
- `utils/` holds shared helpers: embeds, permissions, durations, the command loader.
- `tests/` holds the tests. `npm test` runs all of them, `npm run check` validates commands and events, `npm run audit` reports what is unused.
- `dashboard/` is the web dashboard (server, JSON API and the browser app in `dashboard/static/`).

## Command budget

- Oscar registered 97 global slash commands. Discord allows 100.
- 10 of them were `ticket-*` commands that only host button and modal handlers. Their own text says "use the button". They are now marked `internal` and are not registered. Nothing a member or staff member could do was lost.
- New commands added: `/setup`, `/guide`, `/me`, `/temprole`, `/feedback`. Oscar now registers 92.
- The target is 90 or fewer. Merging the long moderation, role and server command lists into panel commands is the way to get there. It is not done yet.

## Decisions

- Internal handler commands are flagged with `internal: true` instead of being rewritten, because the handlers are routed by command name and rewriting them risks breaking tickets.
- Quiet hours and time capsules live under `/me` and use the existing AFK mention notice, so one mention never produces two notes.
- Time zones accept a name (follows daylight saving) or a fixed offset.
- Time capsules are deleted once posted, so the text is not kept.
- Command usage is counts only: server, command, count, last used. No user IDs. The old `command_stats` table is left alone for you to remove.
- The feature registry (`services/features.js`) is plain data, so the audit tool can read it without starting the bot.
- The setup wizard switches on temporary channels, roles and the member space itself. For everything else it tells the person which command to run, because those features already have their own setup commands.
- `oscar_g_*` emoji files were deleted. `tests/leaveLog.test.js` already required that none remain, and that test was failing.

## What the audit found

- `services/greetingButtons.js` is not loaded by anything.
- `command_stats`, `guild_config` and `user_profiles` are old trackers or tables with only one side in use. Check them before removing.
- `geo-tz` and `country-state-city` are listed in `package.json` but nothing requires them.
- `README.md` mentions `/dashboard`, which is not a command.
- 4 TODO or FIXME notes are left in the code.

## Risks

- The SQLite module is a native build. The tests here ran against a stand-in, not the real module. Run `npm install` and `npm test` on your own machine before merging.
- Nothing here was run against real Discord. `docs/TEST_CHECKLIST.md` lists what to try.
- `/safety` is a large command. Check its size with `npm run audit` before adding subcommands to it.

## Build 2 decisions

- Feedback stays off in a server until staff pick an inbox, so an update never starts DMing members by surprise.
- Anonymous feedback still stores the member's ID, only so they can delete their own entries and receive replies. It is never shown to staff, never put in an export other than the member's own, and never logged.
- Check-ins are DMs that nobody asked for, so they only go to members who chose "everything" in `/me`. The welcome DM has a button for that choice.
- The exit survey is tried once. Whether Discord delivers it to someone who just left is the weak point, and the summary counts failures instead of hiding them.
- The appeal button's custom ID carries only an incident number. Oscar checks that the person pressing it is the one it was made for.
- Incidents for appeals are kept 30 days, and open appeals expire after 7.
