'use strict';

require('dotenv').config();

const http = require('http');
const fs = require('fs');
const path = require('path');

const {
    Client,
    Collection,
    GatewayIntentBits,
    Partials,
    REST,
    Routes
} = require('discord.js');

const app = require('./config/app');
const log = require('./utils/logger');
// Must run BEFORE services/database.js (and anything else that opens
// the databases) is required: if the live data is missing but a
// snapshot exists on the volume, restore it first.
const persistence = require('./services/persistence');
persistence.restoreIfMissing();
// Single source of truth for the reported version - previously the
// health endpoint below hardcoded '4.1.0' while package.json (and
// package-lock.json) said '4.0.0', so the two would silently drift
// apart on every release.
const { version: appVersion } = require('./package.json');
const db = require('./services/database');
const reminders = require('./services/reminders');
const theme = require('./services/theme');
const polls = require('./services/polls');
const birthdays = require('./services/birthdays');
const giveaways = require('./services/giveaways');
const afk = require('./services/afk');
const snipe = require('./services/snipe');
const snipeLive = require('./services/snipeLive');
const inviteTracker = require('./services/inviteTracker');
const eventLoopMonitor = require('./utils/eventLoopMonitor');
const presence = require('./utils/presence');
const commandLoader = require('./utils/commandLoader');
const { walk } = commandLoader;

// ═══════════════════════════════════════════════════════════════
// OSCAR BOT - ADVANCED V4
// Main application entry point
// ═══════════════════════════════════════════════════════════════


// Environment validation

function validateEnvironment() {

    const errors = [];

    if (!app?.token) {
        errors.push('DISCORD_TOKEN is missing.');
    }

    if (!app?.clientId) {
        errors.push('CLIENT_ID is missing.');
    }

    if (errors.length) {

        for (const error of errors) {
            console.error(error);
        }

        process.exit(1);
    }
}

validateEnvironment();


// Required directories

function ensureDirectories() {

    const directories = [
        app.paths?.data,
        app.paths?.logs
    ].filter(Boolean);

    for (const directory of directories) {

        try {

            fs.mkdirSync(directory, {
                recursive: true
            });

        } catch (error) {

            console.error(
                `Failed to create directory: ${directory}`
            );

            console.error(error);

            process.exit(1);
        }
    }
}

ensureDirectories();


// Discord client

const client = new Client({

    intents: [

        // Basic Discord functionality
        GatewayIntentBits.Guilds,

        // Members / roles
        GatewayIntentBits.GuildMembers,

        // Messages
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,

        // Moderation
        GatewayIntentBits.GuildModeration,

        // Reactions
        GatewayIntentBits.GuildMessageReactions,

        // Voice
        GatewayIntentBits.GuildVoiceStates,

        // Invite tracking (who invited each new member)
        GatewayIntentBits.GuildInvites
    ],

    partials: [

        Partials.Channel,
        Partials.Message,
        Partials.GuildMember,
        Partials.Reaction
    ]
});


// Global client state

client.commands = new Collection();

client.startedAt = Date.now();

client.shutdown = false;

client.services = {
    database: db,
    reminders,
    giveaways
};


// Command loading
//
// The actual walk/validate/require logic lives in
// utils/commandLoader.js, shared with deploy-commands.js, so the two
// loaders can no longer drift out of sync with each other.

function loadCommands() {

    const commandsDirectory =
        path.join(__dirname, 'commands');

    const { commands, loaded, skipped, failed } =
        commandLoader.loadCommands(commandsDirectory, {
            onInfo: message => log.info(message),
            onWarn: message => log.warn(message),
            onError: (message, error) => log.error(message, error)
        });

    // Keep client.commands a discord.js Collection (as it was before
    // this loader was extracted) rather than a plain Map, since other
    // modules may eventually rely on Collection-only methods.
    client.commands = new Collection(commands);

    log.info(
        `Command loader complete: ${loaded} loaded, ${skipped} skipped, ${failed} failed.`
    );
}


// Convert commands to discord API format

function getCommandData() {

    return commandLoader.toCommandData(client.commands, {
        onWarn: message => log.warn(message),
        onError: (message, error) => log.error(message, error)
    });
}


// Discord rest client

let restClient = null;

function getRestClient() {

    if (!restClient) {

        restClient =
            new REST({
                version: '10'
            }).setToken(
                app.token
            );
    }

    return restClient;
}


// Synchronize commands in one guild

async function syncGuildCommands(guild) {

    if (!guild) {
        return false;
    }

    const commands =
        getCommandData();

    try {

        await getRestClient().put(
            Routes.applicationGuildCommands(
                app.clientId,
                guild.id
            ),
            {
                body: commands
            }
        );

        log.info(
            `Synced ${commands.length} commands → ${guild.name} (${guild.id})`
        );

        return true;

    } catch (error) {

        log.error(
            `Failed to sync commands in ${guild.name} (${guild.id})`,
            error
        );

        return false;
    }
}


// Clear stale global commands
//
// This bot uses guild-scoped command registration exclusively (see
// syncGuildCommands / syncAllCommands below). If a global command was
// ever registered in the past - by an older version of this bot, a
// one-off script, or manual testing - Discord keeps serving it
// indefinitely; global commands are never cleaned up automatically
// and can take up to an hour to propagate changes. A leftover global
// command with a stale definition (e.g. an old command with an
// optional option, or a command that no longer has matching code) is
// a common cause of "this command doesn't exist" / interaction
// failures, because the client may show or invoke a command
// definition that no longer matches what the bot can execute.
//
// Since this bot's strategy is guild commands only, global commands
// are wiped on every startup to guarantee there is never a stale
// global definition shadowing or conflicting with a guild command.

async function clearStaleGlobalCommands() {
    // Global commands are registered by syncAllCommands().
}


// Synchronize every guild (global registration for public installs)

async function syncAllCommands() {
    const commands = getCommandData();
    try {
        await getRestClient().put(Routes.applicationCommands(app.clientId), { body: commands });
        log.info(`Registered ${commands.length} global slash commands.`);
    } catch (error) {
        log.error('Global slash-command registration failed', error);
    }
}


function loadEvents() {

    const eventsDirectory =
        path.join(
            __dirname,
            'events'
        );

    if (!fs.existsSync(eventsDirectory)) {

        log.warn(
            `Events directory does not exist: ${eventsDirectory}`
        );

        return;
    }

    let loaded = 0;
    let skipped = 0;
    let failed = 0;

    walk(
        eventsDirectory,
        (fullPath, file) => {

            if (!file.endsWith('.js')) {
                return;
            }

            try {

                const resolved =
                    require.resolve(fullPath);

                delete require.cache[resolved];

                const event =
                    require(fullPath);

                if (
                    !event ||
                    !event.name ||
                    typeof event.execute !== 'function'
                ) {

                    log.warn(
                        `Skipped invalid event: ${fullPath}`
                    );

                    skipped++;

                    return;
                }

                const handler =
                    (...args) => {

                        Promise
                            .resolve(
                                theme.run(
                                    args[0]?.guildId ?? args[0]?.guild?.id,
                                    () => event.execute(
                                        ...args
                                    )
                                )
                            )
                            .catch(error => {

                                log.error(
                                    `Event ${event.name} crashed`,
                                    error
                                );
                            });
                    };

                if (event.once === true) {

                    client.once(
                        event.name,
                        handler
                    );

                } else {

                    client.on(
                        event.name,
                        handler
                    );
                }

                loaded++;

                log.info(
                    `Loaded event ${event.name}${event.once ? ' [once]' : ''}`
                );

            } catch (error) {

                failed++;

                log.error(
                    `Failed to load event ${fullPath}`,
                    error
                );
            }
        },
        (directory, error) => {
            failed++;
            log.error(
                `Failed to read event directory ${directory}`,
                error
            );
        }
    );

    log.info(
        `Event loader complete: ${loaded} loaded, ${skipped} skipped, ${failed} failed.`
    );
}


// Load commands and events

loadCommands();
loadEvents();

// Oscar protection modules share this Discord client and command registry.
const safetyStore = require('./safety/src/utils/store');
const safetyPersistence = require('./safety/src/utils/persistence');
safetyPersistence.restoreIfMissing();
safetyStore.load();
require('./safety/src/modules/verification/data').load();

for (const file of fs.readdirSync(path.join(__dirname, 'safety', 'src', 'commands')).filter(f => f.endsWith('.js'))) {
    const command = require(path.join(__dirname, 'safety', 'src', 'commands', file));
    if (command?.data?.name && !client.commands.has(command.data.name)) {
        client.commands.set(command.data.name, command);
    }
}

const safetyEventsDir = path.join(__dirname, 'safety', 'src', 'events');
for (const file of fs.readdirSync(safetyEventsDir).filter(f => f.endsWith('.js') && f !== 'interactionCreate.js')) {
    const event = require(path.join(safetyEventsDir, file));
    if (!event?.name || typeof event.execute !== 'function') continue;
    client.on(event.name, (...args) => {
        Promise.resolve(event.execute(...args, client)).catch(error => log.error(`Oscar protection event ${event.name} failed`, error));
    });
}

const safetyVerification = require('./safety/src/modules/verification');
const safetyHoneypot = require('./safety/src/modules/honeypot');
client.on('interactionCreate', async interaction => {
    try {
        if ((interaction.isButton() || interaction.isModalSubmit()) && interaction.customId?.startsWith('oscarv_')) {
            await safetyVerification.handleInteraction(interaction);
        } else if (interaction.isButton() && interaction.customId?.startsWith('oscar_save:')) {
            const saveCommand = require('./safety/src/commands/save');
            if (saveCommand?.handleButton) await saveCommand.handleButton(interaction);
        } else if (interaction.isChannelSelectMenu() && interaction.customId?.startsWith('oscar_chsel:')) {
            await require('./safety/src/commands/safety').handleChannelSelect(interaction);
        } else if (interaction.customId?.startsWith('oscar_ap:')) {
            await require('./safety/src/modules/honeypot/appeals').handle(interaction);
        } else if (interaction.customId?.startsWith('oscar_hp:')) {
            await require('./safety/src/modules/honeypot/settings').handle(interaction);
        } else if (interaction.isButton()) {
            await safetyHoneypot.handleButton(interaction);
        }
    } catch (error) {
        log.error('Oscar protection interaction failed', error);
    }
});


// Diagnostic: warns in the logs when the event loop is blocked long
// enough to risk missing Discord's ~3s interaction ack window. See
// utils/eventLoopMonitor.js. Safe to disable via EVENT_LOOP_MONITOR=off.
eventLoopMonitor.start();


// Ready event

client.once(
    'clientReady',
    async () => {

        snipeLive.start();
        persistence.startAutosave();
        persistence.saveAll('startup');
        safetyPersistence.startAutosave();
        safetyPersistence.saveAll('startup');
        try {
            await require('./safety/src/utils/emojis').sync(client);
        } catch (error) {
            log.warn('Oscar application emoji sync failed', error);
        }

        // Servers that posted a ticket panel before server numbers existed get
        // theirs now: the servers in GUILD_IDS first, then oldest first.
        try {
            const serverNumbers = require('./services/serverNumbers');
            const panelStore = require('./utils/panelStore');
            const ticketSystem = require('./utils/ticketSystem');

            const firstTicketAt = {};
            const ticketGuilds = [];
            for (const ticket of ticketSystem.getAllTickets()) {
                if (!ticket.guildId) continue;
                ticketGuilds.push(ticket.guildId);
                if (!firstTicketAt[ticket.guildId] || ticket.createdAt < firstTicketAt[ticket.guildId]) {
                    firstTicketAt[ticket.guildId] = ticket.createdAt;
                }
            }

            const numbered = serverNumbers.backfill(
                [...panelStore.guildsWithPanel(), ...ticketGuilds].filter(id => client.guilds.cache.has(id)),
                { firstTicketAt, preferred: require('./config/app').guildIds }
            );
            if (numbered.length) log.info(`Gave server numbers to ${numbered.length} server(s) that already had a ticket panel.`);
        } catch (error) {
            log.warn('Server numbering failed', error);
        }

        try {

            presence.start(client, process.env);

        } catch (error) {

            log.error(
                'Failed to set bot presence',
                error
            );
        }


        // Startup information

        log.info(
            `${client.user.tag} is online.`,
            {
                guilds:
                    client.guilds.cache.size,

                commands:
                    client.commands.size,

                ping:
                    client.ws.ping,

                node:
                    process.version
            }
        );


        // Database initialization

        try {

            for (
                const guild
                of client.guilds.cache.values()
            ) {

                try {

                    db.guild(
                        guild.id
                    );

                } catch (error) {

                    log.error(
                        `Failed to initialize database for ${guild.name} (${guild.id})`,
                        error
                    );
                }
            }

        } catch (error) {

            log.error(
                'Database initialization failed',
                error
            );
        }


        // Dynamic voice channel reconciliation

        try {

            const voiceHub = require('./services/voiceHub');

            for (
                const guild
                of client.guilds.cache.values()
            ) {

                try {

                    await voiceHub.reconcileGuild(guild);

                } catch (error) {

                    log.error(
                        `Voice hub reconciliation failed for ${guild.name} (${guild.id})`,
                        error
                    );
                }
            }

        } catch (error) {

            log.error(
                'Voice hub reconciliation failed',
                error
            );
        }


        // AFK reconciliation
        //
        // Repairs any drift between persisted AFK state and actual
        // member nicknames after a restart (see services/afk.js
        // reconcileGuild() - never mass-edits every member, only
        // guilds/records already persisted as AFK, and never
        // notifies watchers merely because the bot restarted).

        try {

            for (
                const guild
                of client.guilds.cache.values()
            ) {

                try {

                    await afk.reconcileGuild(guild);

                } catch (error) {

                    log.error(
                        `AFK reconciliation failed for ${guild.name} (${guild.id})`,
                        error
                    );
                }
            }

        } catch (error) {

            log.error(
                'AFK reconciliation failed',
                error
            );
        }


        // Giveaway recovery
        //
        // Runs once, before the sweep loop starts below, so any
        // giveaway that should already have ended while the bot was
        // offline gets its winners drawn immediately on boot rather
        // than waiting up to SWEEP_INTERVAL_MS. See
        // services/giveaways.js recover()/start() for why this is
        // safe to run every restart (idempotent, DB-driven).

        try {

            await giveaways.recover(client);

        } catch (error) {

            log.error(
                'Giveaway recovery failed',
                error
            );
        }


        // Invite tracker cache
        //
        // Remembers every server's current invites so the next
        // join can be matched to the invite that was used.

        try {

            await inviteTracker.cacheAll(client);

        } catch (error) {

            log.error(
                'Invite cache failed',
                error
            );
        }


        // Slash command synchronization

        if (app.development?.registerCommandsOnStartup === false) {

            log.warn(
                'REGISTER_COMMANDS_ON_STARTUP is disabled; skipping command synchronization. Run `npm run deploy` manually to update commands.'
            );

        } else {

            try {

                await clearStaleGlobalCommands();
                await syncAllCommands();

            } catch (error) {

                log.error(
                    'Slash command synchronization failed',
                    error
                );
            }
        }


        // Poll closing service

        try {
            polls.start(client);
        } catch (error) {
            log.error('Poll service failed to start', error);
        }

        try {
            birthdays.start(client);
        } catch (error) {
            log.error('Birthday service failed to start', error);
        }

        // Reminder / scheduled task service

        try {

            if (
                reminders &&
                typeof reminders.start === 'function'
            ) {

                reminders.start(
                    client
                );

                log.info(
                    'Reminder service started.'
                );

            } else {

                log.warn(
                    'Reminder service does not expose start(client).'
                );
            }

        } catch (error) {

            log.error(
                'Failed to start reminder service',
                error
            );
        }


        // Giveaway sweep scheduler (ends due giveaways)

        try {

            giveaways.start(client);

            log.info(
                'Giveaway scheduler started.'
            );

        } catch (error) {

            log.error(
                'Failed to start giveaway scheduler',
                error
            );
        }


        // Snipe retention cleanup
        //
        // Removes expired /snipe records now and then hourly. Reads
        // filter on the same day boundary, so this only bounds
        // database size.

        try {

            snipe.startCleanup();
            require('./services/snipeLive').start();
            require('./services/counters').start(client);
            require('./services/tempBans').start(client);
            require('./services/tempChannels').start(client);
            require('./services/ticketInactivity').start(client);
            require('./services/leveling').startVoiceXp(client);
            require('./services/scheduledEvents').start(client);
            require('./services/tempRoles').start(client);
            require('./services/timeCapsules').start(client);
            require('./services/commandUsage').start();
            require('./services/feedbackUI').start(client);
            require('./safety/src/modules/honeypot/appeals').start(client);

            log.info(
                'Snipe cleanup scheduler started.'
            );

        } catch (error) {

            log.error(
                'Failed to start snipe cleanup',
                error
            );
        }

    }
);


// Guild create

client.on(
    'guildCreate',
    guild => {
        log.info(`Joined ${guild.name}`, { id: guild.id, memberCount: guild.memberCount });
        try {
            db.guild(guild.id);
        } catch (error) {
            log.error(`Failed to initialize database for ${guild.name} (${guild.id})`, error);
        }
        inviteTracker.cacheGuild(guild).catch(() => {});
    }
);


// Guild delete

client.on(
    'guildDelete',
    guild => {

        log.info(
            `Left ${guild.name}`,
            {
                id: guild.id
            }
        );
    }
);


// Discord error handlers

client.on(
    'error',
    error => {

        log.error(
            'Discord client error',
            error
        );
    }
);

client.on(
    'warn',
    warning => {

        log.warn(
            `Discord warning: ${warning}`
        );
    }
);


// Health server + authenticated guild dashboard

const dashboard = require('./dashboard/server').createDashboard({ client, db, logger: log });
let server = null;

function startHealthServer() {

    if ((!app.features || !app.features.healthServer) && !dashboard.enabled) {
        return;
    }

    server =
        http.createServer(
            async (req, res) => {

                // Authenticated Oscar dashboard routes.
                if (await dashboard.handle(req, res)) return;

                // Health endpoint
                if (
                    req.url !== '/health' &&
                    req.url !== '/'
                ) {

                    res.writeHead(
                        404,
                        {
                            'Content-Type':
                                'text/plain; charset=utf-8'
                        }
                    );

                    return res.end(
                        'Not found'
                    );
                }


                const memory =
                    process.memoryUsage();


                const payload = {

                    ok:
                        true,

                    bot:
                        client.user?.tag || null,

                    userId:
                        client.user?.id || null,

                    uptime:
                        client.uptime || 0,

                    guilds:
                        client.guilds.cache.size,

                    commands:
                        client.commands.size,

                    ping:
                        client.ws.ping,

                    memory:
                        {
                            rss:
                                memory.rss,

                            heapUsed:
                                memory.heapUsed,

                            heapTotal:
                                memory.heapTotal,

                            external:
                                memory.external
                        },

                    time:
                        new Date().toISOString(),

                    version:
                        appVersion
                };


                res.writeHead(
                    200,
                    {
                        'Content-Type':
                            'application/json; charset=utf-8',

                        'Cache-Control':
                            'no-store',

                        'X-Content-Type-Options':
                            'nosniff'
                    }
                );


                res.end(
                    JSON.stringify(
                        payload
                    )
                );
            }
        );


    server.on(
        'error',
        error => {

            log.error(
                'Health server error',
                error
            );
        }
    );


    server.listen(
        app.port,
        '0.0.0.0',
        () => {

            log.info(
                `Health server listening on ${app.port}`
            );
        }
    );
}

startHealthServer();


// Global process error handling

process.on(
    'unhandledRejection',
    error => {

        log.error(
            'Unhandled promise rejection',
            error
        );
    }
);


process.on(
    'uncaughtException',
    error => {

        log.error(
            'Uncaught exception',
            error
        );
    }
);


// Graceful shutdown

let shuttingDown = false;

async function shutdown(signal) {

    if (shuttingDown) {
        return;
    }

    shuttingDown = true;

    client.shutdown = true;

    log.warn(
        `Received ${signal}; shutting down Oscar...`
    );


    // Stop reminder service
    try {

        if (
            reminders &&
            typeof reminders.stop === 'function'
        ) {

            await reminders.stop();

            log.info(
                'Reminder service stopped.'
            );
        }

        if (
            giveaways &&
            typeof giveaways.stop === 'function'
        ) {

            giveaways.stop();

            log.info(
                'Giveaway scheduler stopped.'
            );
        }

    } catch (error) {

        log.error(
            'Failed to stop reminder service',
            error
        );
    }


    // Final save: Railway sends SIGTERM before every restart/redeploy,
    // so this is the last chance to snapshot the current state.
    try {

        snipeLive.stop();
        persistence.stopAutosave();

        const result = await persistence.saveAll(`shutdown:${signal}`);
        safetyPersistence.saveAll(`shutdown:${signal}`);

        if (result.ok) {
            log.info(`Final save complete (${result.files.length} files).`);
        }

    } catch (error) {

        log.error('Final save failed', error);
    }


    // Clear in-memory dashboard sessions and close the shared HTTP server.
    dashboard.close();

    // Close health server
    if (server) {

        try {

            await new Promise(
                resolve => {

                    server.close(
                        () => resolve()
                    );
                }
            );

            log.info(
                'Health server closed.'
            );

        } catch (error) {

            log.error(
                'Failed to close health server',
                error
            );
        }
    }


    // Destroy Discord connection
    try {

        client.destroy();

        log.info(
            'Discord client destroyed.'
        );

    } catch (error) {

        log.error(
            'Failed to destroy Discord client',
            error
        );
    }


    log.info(
        'Oscar shutdown complete.'
    );

    process.exit(0);
}


for (
    const signal
    of ['SIGINT', 'SIGTERM']
) {

    process.once(
        signal,
        () => shutdown(signal)
    );
}


// Login

async function startBot() {

    try {

        log.info(
            'Starting Oscar...'
        );

        await client.login(
            app.token
        );

    } catch (error) {

        log.error(
            'Discord login failed',
            error
        );

        process.exit(1);
    }
}


// Start

startBot();