# Test checklist

Try these on a test server with a test bot before merging.

## Setup and guide
- Run `/setup start`. Check the member count and size are right.
- Pick a server type. Check the suggested list looks sensible and "Set up now" appears on temporary channels, roles and the member space.
- Press Apply. Check temporary channels get a category and a `create-a-channel` channel with the panel.
- Run `/setup start` again. Check nothing is created twice.
- Run `/setup checkup`. Take the Manage Roles permission away from the bot and run it again. Check it names the missing permission.
- Run `/guide` as an admin and as a normal member. Check the member does not see the staff-only pages.
- Open a page with a "Set it up for me" button and press it.

## Your own space
- Run `/me`. Open Quiet hours, set it to start a few minutes ago and end in an hour, with your time zone.
- Ask a friend to mention you. Check the note says when you are back.
- Set AFK as well and have them mention you again. Check there is one note, not two.
- Write a time capsule. Check "1 hour" is refused and "2d" is accepted. Check a fourth capsule is refused.
- Cancel a capsule from "My capsules".
- Change Notifications and check the choice is kept.
- Open "My data", press Download, then Delete everything. Check the capsules are gone.

## Temporary roles
- `/temprole give` a role for `2m` and check it comes off after about two minutes.
- Give someone a role they already have. Check it stays after the time ends.
- Restart the bot while a temporary role is running. Check it still comes off on time.
- Try giving a role above your own highest role. Check it is refused.
- Try `/temprole extend`, `/temprole list` and `/temprole remove`.

## Commands
- Run `npm run audit` and read the report.
- Check ticket buttons still work: open a ticket, claim, set priority, lock, close with a note, reopen, delete.
- Check Discord shows 91 or fewer slash commands for the bot.

## Feedback
- Run `/feedback setup` and press Quick setup. Check a private `feedback-inbox` channel appears that normal members cannot see.
- Join the test server with a second account. Check the welcome DM arrives with "Share feedback" and "Ask me now and then".
- Send feedback with a name, then another one anonymously (wait 10 minutes between them). Check the anonymous one does not show your name.
- Press the status buttons on an inbox message. Check the embed updates and shows who set it.
- Press Reply and send a reply to the anonymous one. Check the second account gets the DM.
- Choose "everything" in `/me` under Notifications, then wait for or force a check-in. Press "Do not ask me again" and check it stops.
- Leave the server with the second account. Check the exit survey DM arrives, answer it, and check the inbox shows "Left the server" with no name.
- Close DMs on a test account, leave, and check `/feedback summary` counts it as not delivered.
- In `/me`, open My data, download, then delete. Check your feedback is gone.

## Honeypot appeals
- In `/safety honeypot settings`, choose an appeals channel.
- Trigger the honeypot with a test account, once with a timeout and once with a kick or ban.
- Check the warning DM has "My account was compromised". **After a kick or ban, press it anyway and check the form still opens.** This is the one thing I could not confirm without Discord.
- Send the appeal. Check staff get the embed with three buttons.
- Approve the timeout appeal and check the timeout is removed. Approve a ban appeal and check the member is unbanned and gets the invite link.
- Deny one with a reason, and ask a question on another. Answer it from the DM and check it appears as a reply.
- Try to approve a ban with only Moderate Members. Check it is refused.
