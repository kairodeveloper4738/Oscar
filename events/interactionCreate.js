'use strict';

const {
    Events,
    MessageFlags
} = require('discord.js');

const commandUsage = require('../services/commandUsage');
const log = require('../utils/logger');
const db = require('../services/database');
const voiceHub = require('../services/voiceHub');
const voiceSetupUI = require('../services/voiceSetupUI');
const afk = require('../services/afk');
const commandSettings = require('../services/commandSettings');
const timing = require('../utils/interactionTiming');

const SLOW_COMMAND_WARNING_MS = 1500;

// Prevent the same Discord interaction from being processed twice.
const processingInteractions = new WeakSet();


// Safe interaction response

async function safeReply(interaction, payload) {
    try {
        if (!interaction?.isRepliable?.()) {
            return null;
        }

        if (interaction.replied) {
            return await interaction.followUp(payload);
        }

        if (interaction.deferred) {
            return await interaction.editReply(payload);
        }

        return await interaction.reply(payload);

    } catch (error) {
        log.error('Interaction response failed', error);
        return null;
    }
}


// Safe error response

async function safeErrorReply(interaction, message) {
    try {
        if (!interaction?.isRepliable?.()) {
            return;
        }

        /*
         * Both "already replied" and "already deferred" mean Discord
         * considers this interaction acknowledged, so the only safe
         * response left is editReply(). Calling reply() in either of
         * those states is what produces:
         *
         * DiscordAPIError[40060]: Interaction has already been
         * acknowledged.
         */

        if (interaction.replied || interaction.deferred) {
            return await interaction.editReply({
                content: message,
                embeds: [],
                components: [],
                files: []
            });
        }

        return await interaction.reply({
            content: message,
            flags: MessageFlags.Ephemeral
        });

    } catch (error) {
        log.error('Failed to send interaction error response', error);
    }
}


// Command execution

async function handleSlashCommand(interaction) {
    const commandName = interaction.commandName.toLowerCase();

    // TIMING (DIAGNOSTIC)
    //
    // interaction.createdTimestamp is when DISCORD created the
    // interaction. Comparing it to "now" (the moment our own
    // handler starts running) captures network transit AND any
    // time this process spent unable to get back around to its
    // event loop before dispatching to us - i.e. it tells us
    // whether the delay happened before our code ever ran.

    const handlerEntryAt = Date.now();

    timing.log(
        `[INTERACTION] /${commandName} reached handler ` +
        `gatewayDelay=${handlerEntryAt - interaction.createdTimestamp}ms`
    );

    // Duplicate interaction protection

    if (processingInteractions.has(interaction)) {
        log.warn(
            `Duplicate interaction ignored: /${commandName}`
        );

        return;
    }

    processingInteractions.add(interaction);

    const started = Date.now();

    try {
        const command =
            interaction.client.commands.get(commandName);

        // Unknown command

        if (!command) {
            log.warn(
                `Unknown command received: /${commandName}`
            );

            await safeReply(interaction, {
                content:
                    'This command is currently unavailable.',
                flags: MessageFlags.Ephemeral
            });

            return;
        }

        // Turned off for this server on the dashboard.

        if (commandSettings.isDisabled(interaction.guildId, commandName)) {
            await safeReply(interaction, {
                content:
                    `\`/${commandName}\` is turned off in this server. ` +
                    'A server manager can turn it back on from the Oscar dashboard.',
                flags: MessageFlags.Ephemeral
            });

            return;
        }

        // COMMAND TRACKING (NON-BLOCKING)
        //
        // db.trackCommand() is a synchronous better-sqlite3 write.
        // It used to run inline, right here, BEFORE
        // command.execute() (and therefore before the command's
        // deferReply()). Any time that write took - normally
        // microseconds, but potentially much longer under lock
        // contention or disk I/O pressure - directly delayed
        // reaching deferReply(), eating into Discord's ~3s ack
        // window and contributing to:
        //
        //   DiscordAPIError[10062]: Unknown interaction
        //
        // setImmediate() defers this purely-analytics write to
        // run right after the current operation, so
        // command.execute() always gets the event loop first.
        // This is fire-and-forget by design: losing a single
        // command-usage count on the rare occasion the process
        // crashes between now and the next tick is an acceptable
        // trade-off for not blocking interaction acknowledgement.

        setImmediate(() => {
            try {
                db.trackCommand(
                    interaction.guildId || 'dm',
                    interaction.user.id,
                    commandName
                );
            } catch (error) {
                log.error(
                    `Failed to track /${commandName}`,
                    error
                );
            }
        });

        // Execute command

        try {
            timing.log(
                `[INTERACTION] /${commandName} entering execute ` +
                `handlerDelay=${(Date.now() - handlerEntryAt).toFixed(1)}ms`
            );

            try { commandUsage.record(interaction.guildId, commandName); } catch { /* counting must never stop a command */ }

            await command.execute(interaction);

        } catch (error) {
            log.error(
                `/${commandName} failed`,
                error
            );

            /*
             * safeErrorReply() is the single source of truth for
             * how to respond based on the interaction's current
             * replied/deferred state (edit if already acknowledged,
             * reply otherwise), and it never throws. There is
             * exactly one response path here - do not also attempt
             * a manual reply()/editReply() in this catch block, or
             * the two attempts can race and produce:
             *
             * DiscordAPIError[40060]:
             * Interaction has already been acknowledged.
             */

            await safeErrorReply(
                interaction,
                'An unexpected error occurred while executing this command.'
            );
        }

    } finally {
        const executionTime = Date.now() - started;

        if (executionTime >= SLOW_COMMAND_WARNING_MS) {
            log.warn(
                `Slow command /${commandName}: ${executionTime}ms`
            );
        }
    }
}


// Autocomplete

async function handleAutocomplete(interaction) {
    const command =
        interaction.client.commands.get(
            interaction.commandName
        );

    if (
        !command ||
        typeof command.autocomplete !== 'function'
    ) {
        try {
            await interaction.respond([]);
        } catch {
            // Interaction may already be expired/acknowledged.
        }

        return;
    }

    try {
        await command.autocomplete(interaction);

    } catch (error) {
        log.error(
            `Autocomplete /${interaction.commandName} failed`,
            error
        );

        try {
            if (!interaction.responded) {
                await interaction.respond([]);
            }
        } catch {
            // Ignore expired autocomplete interactions.
        }
    }
}


// Ticket select menus

async function handleTicketSelect(interaction) {
    const ticketSelectCommands = {
        oscar_ticket_category: 'ticket-panel',
        oscar_ticket_priority: 'ticket-priority'
    };

    const commandName =
        ticketSelectCommands[interaction.customId];

    if (!commandName) {
        return false;
    }

    const command =
        interaction.client.commands.get(commandName);

    if (
        !command ||
        typeof command.handleSelect !== 'function'
    ) {
        log.warn(
            `No handler found for ticket select: ${interaction.customId}`
        );

        await safeReply(interaction, {
            content:
                'This selection is currently unavailable.',
            flags: MessageFlags.Ephemeral
        });

        return true;
    }

    try {
        await command.handleSelect(interaction);

    } catch (error) {
        log.error(
            `Ticket select ${interaction.customId} failed`,
            error
        );

        await safeReply(interaction, {
            content:
                'Something went wrong while handling this selection.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Dynamic voice interactions

async function handleVoiceInteraction(interaction) {
    const isVoiceInteraction =
        (
            interaction.isButton() &&
            interaction.customId.startsWith('oscar_voice_btn:')
        ) ||
        (
            interaction.isUserSelectMenu() &&
            interaction.customId.startsWith('oscar_voice_sel:')
        ) ||
        (
            interaction.isStringSelectMenu() &&
            interaction.customId.startsWith('oscar_voice_sel:')
        ) ||
        (
            interaction.isChannelSelectMenu() &&
            interaction.customId.startsWith('oscar_voice_sel:')
        ) ||
        (
            interaction.isModalSubmit() &&
            interaction.customId.startsWith('oscar_voice_modal:')
        );

    if (!isVoiceInteraction) {
        return false;
    }

    // The Dynamic Voice setup/configuration UI added for /hello lives
    // in services/voiceSetupUI.js and uses its own "dv_" action names
    // inside the same oscar_voice_* component families, so it can be
    // routed here without a second interaction router and without
    // touching the existing per-channel control panel in voiceHub.js.
    const [, action] = interaction.customId.split(':');
    const handler = action && action.startsWith('dv_')
        ? voiceSetupUI.handleInteraction
        : voiceHub.handleInteraction;

    try {
        await handler(interaction);

    } catch (error) {
        log.error(
            `Dynamic voice interaction ${interaction.customId} failed`,
            error
        );

        await safeReply(interaction, {
            content:
                'Something went wrong while handling this voice channel action.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Help interactions

async function handleHelpInteraction(interaction) {
    const isHelpInteraction =
        (
            interaction.isButton() &&
            interaction.customId.startsWith('oscar_help_btn:')
        ) ||
        (
            interaction.isStringSelectMenu() &&
            interaction.customId.startsWith('oscar_help_sel:')
        );

    if (!isHelpInteraction) {
        return false;
    }

    const command = interaction.client.commands.get('help');

    if (!command || typeof command.handleInteraction !== 'function') {
        log.warn(
            `No handler found for help interaction: ${interaction.customId}`
        );

        await safeReply(interaction, {
            content: 'This menu is currently unavailable.',
            flags: MessageFlags.Ephemeral
        });

        return true;
    }

    try {
        await command.handleInteraction(interaction);

    } catch (error) {
        log.error(
            `Help interaction ${interaction.customId} failed`,
            error
        );

        await safeReply(interaction, {
            content: 'Something went wrong while updating the help menu.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Ticket action modals

async function handleTicketActionModal(interaction) {
    if (
        !interaction.isModalSubmit() ||
        !interaction.customId.startsWith(
            'oscar_ticket_action_modal:'
        )
    ) {
        return false;
    }

    const [, action] =
        interaction.customId.split(':');

    const command =
        interaction.client.commands.get(action);

    if (
        !command ||
        typeof command.handleModal !== 'function'
    ) {
        log.warn(
            `No modal handler found for ticket action: ${action}`
        );

        await safeReply(interaction, {
            content:
                'This ticket action is currently unavailable.',
            flags: MessageFlags.Ephemeral
        });

        return true;
    }

    try {
        await command.handleModal(interaction);

    } catch (error) {
        log.error(
            `Ticket action modal ${action} failed`,
            error
        );

        await safeReply(interaction, {
            content:
                'Something went wrong while handling this ticket.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Ticket modal

async function handleTicketModal(interaction) {
    if (
        !interaction.isModalSubmit() ||
        !interaction.customId.startsWith(
            'oscar_ticket_modal:'
        )
    ) {
        return false;
    }

    const command =
        interaction.client.commands.get(
            'ticket-panel'
        );

    if (
        !command ||
        typeof command.handleModal !== 'function'
    ) {
        log.warn(
            'No handler found for ticket modal'
        );

        await safeReply(interaction, {
            content:
                'This ticket action is currently unavailable.',
            flags: MessageFlags.Ephemeral
        });

        return true;
    }

    try {
        await command.handleModal(interaction);

    } catch (error) {
        log.error(
            'Ticket modal failed',
            error
        );

        await safeReply(interaction, {
            content:
                'Something went wrong while handling this ticket.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Ticket panel button

async function handleTicketPanelButton(interaction) {
    if (
        !interaction.isButton() ||
        !interaction.customId.startsWith(
            'oscar_ticket_panel_'
        )
    ) {
        return false;
    }

    const command =
        interaction.client.commands.get(
            'ticket-panel'
        );

    if (
        !command ||
        typeof command.handlePanelButton !== 'function'
    ) {
        log.warn(
            'No handler found for ticket panel button'
        );

        await safeReply(interaction, {
            content:
                'This button is currently unavailable.',
            flags: MessageFlags.Ephemeral
        });

        return true;
    }

    try {
        await command.handlePanelButton(interaction);

    } catch (error) {
        log.error(
            'Ticket panel button failed',
            error
        );

        await safeReply(interaction, {
            content:
                'Something went wrong while handling this button.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Ticket action buttons

async function handleTicketActionButton(interaction) {
    if (!interaction.isButton()) {
        return false;
    }

    const buttonCommands = {
        oscar_ticket_claim: 'ticket-claim',
        oscar_ticket_close: 'ticket-close',
        oscar_ticket_delete: 'ticket-delete',
        oscar_ticket_unclaim: 'ticket-unclaim',
        oscar_ticket_lock: 'ticket-lock',
        oscar_ticket_unlock: 'ticket-unlock',
        oscar_ticket_reopen: 'ticket-reopen',
        oscar_ticket_history: 'ticket-history',
        oscar_ticket_ping: 'ticket-ping'
    };

    const commandName =
        buttonCommands[interaction.customId];

    if (!commandName) {
        return false;
    }

    const command =
        interaction.client.commands.get(commandName);

    if (
        !command ||
        typeof command.handleButton !== 'function'
    ) {
        log.warn(
            `No handler found for button: ${interaction.customId}`
        );

        await safeReply(interaction, {
            content:
                'This button is currently unavailable.',
            flags: MessageFlags.Ephemeral
        });

        return true;
    }

    try {
        await command.handleButton(interaction);

    } catch (error) {
        log.error(
            `Button ${interaction.customId} failed`,
            error
        );

        await safeReply(interaction, {
            content:
                'Something went wrong while handling this button.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// AFK BUTTONS ("Leave a message" / "Tell me when they are back")

async function handleAfkButton(interaction) {
    if (
        !interaction.isButton() ||
        !interaction.customId.startsWith('oscar_afk:leave:') &&
        !interaction.customId.startsWith('oscar_afk:watch:')
    ) {
        return false;
    }

    try {
        await afk.handleButtonInteraction(interaction);

    } catch (error) {
        log.error(`AFK button ${interaction.customId} failed`, error);

        await safeReply(interaction, {
            content: 'Something went wrong while handling this AFK action.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// AFK "leave a message" modal

async function handleAfkModal(interaction) {
    if (
        !interaction.isModalSubmit() ||
        !interaction.customId.startsWith('oscar_afk:modal:leave:')
    ) {
        return false;
    }

    try {
        await afk.handleModalInteraction(interaction);

    } catch (error) {
        log.error(`AFK modal ${interaction.customId} failed`, error);

        await safeReply(interaction, {
            content: 'Something went wrong while sending that message.',
            flags: MessageFlags.Ephemeral
        });
    }

    return true;
}


// Giveaway entry button

async function handleGiveawayButton(interaction) {
    if (
        !interaction.isButton() ||
        !interaction.customId.startsWith('oscar_giveaway_enter:')
    ) {
        return false;
    }

    const command = interaction.client.commands.get('giveaway');

    if (!command || typeof command.handleButton !== 'function') {
        log.warn(`No handler found for giveaway button: ${interaction.customId}`);
        await safeReply(interaction, { content: 'This button is currently unavailable.', flags: MessageFlags.Ephemeral });
        return true;
    }

    try {
        await command.handleButton(interaction);
    } catch (error) {
        log.error(`Giveaway button ${interaction.customId} failed`, error);
        await safeReply(interaction, { content: 'Something went wrong while entering this giveaway.', flags: MessageFlags.Ephemeral });
    }

    return true;
}


// Save panel buttons (/save)

async function handleSaveButton(interaction) {
    if (
        !interaction.isButton() ||
        !interaction.customId.startsWith('oscar_data:')
    ) {
        return false;
    }

    const command = interaction.client.commands.get('save');

    if (!command || typeof command.handleButton !== 'function') {
        await safeReply(interaction, { content: 'This button is currently unavailable.', flags: MessageFlags.Ephemeral });
        return true;
    }

    try {
        await command.handleButton(interaction);
    } catch (error) {
        log.error(`Save button ${interaction.customId} failed`, error);
        await safeReply(interaction, { content: 'Something went wrong while saving.', flags: MessageFlags.Ephemeral });
    }

    return true;
}


// Main interaction event

module.exports = {

    name: Events.InteractionCreate,

    async execute(interaction) {

        try {

            // Autocomplete

            if (interaction.isAutocomplete()) {
                await handleAutocomplete(interaction);
                return;
            }


            // Slash commands

            if (interaction.isChatInputCommand()) {
                await handleSlashCommand(interaction);
                return;
            }


            // Ticket select menus

            if (interaction.isStringSelectMenu()) {

                if (
                    await handleTicketSelect(interaction)
                ) {
                    return;
                }
            }


            // Dynamic voice

            if (
                await handleVoiceInteraction(interaction)
            ) {
                return;
            }


            // Save panel

            if (
                await handleSaveButton(interaction)
            ) {
                return;
            }


            // Help

            if (
                await handleHelpInteraction(interaction)
            ) {
                return;
            }


            // Ticket action modals

            if (
                await handleTicketActionModal(
                    interaction
                )
            ) {
                return;
            }


            // Ticket modal

            if (
                await handleTicketModal(interaction)
            ) {
                return;
            }


            // Ticket panel button

            if (
                await handleTicketPanelButton(
                    interaction
                )
            ) {
                return;
            }


            // Ticket action button

            if (
                await handleTicketActionButton(
                    interaction
                )
            ) {
                return;
            }


            // Giveaway entry button

            if (
                await handleGiveawayButton(
                    interaction
                )
            ) {
                return;
            }


            // Events, suggestions and applications

            if (
                await require('../services/componentRouter').route(
                    interaction
                )
            ) {
                return;
            }


            // Poll vote button

            if (
                interaction.isButton() &&
                interaction.customId.startsWith('oscar_poll:')
            ) {
                await require('../services/polls').handleButton(interaction);
                return;
            }


            // Role menu button

            if (
                interaction.isButton() &&
                interaction.customId.startsWith('oscar_rm:')
            ) {
                await require('../services/roleMenus').handleButton(interaction);
                return;
            }


            // AFK button

            if (
                await handleAfkButton(
                    interaction
                )
            ) {
                return;
            }


            // AFK modal

            if (
                await handleAfkModal(
                    interaction
                )
            ) {
                return;
            }

        } catch (error) {

            log.error(
                `Unhandled interaction ${
                    interaction.commandName ||
                    interaction.customId ||
                    'unknown'
                } failed`,
                error
            );

            await safeErrorReply(
                interaction,
                'Something went wrong while processing this interaction.'
            );
        }
    }
};