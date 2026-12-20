const path = require("path");
require("dotenv").config();

const list = (value = "") =>
    String(value)
        .split(",")
        .map(value => value.trim())
        .filter(Boolean);

const bool = (value, fallback = false) => {
    if (value == null) return fallback;

    return [
        "1",
        "true",
        "yes",
        "on"
    ].includes(
        String(value).toLowerCase()
    );
};

const number = (value, fallback) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};

// PERSISTENT STORAGE
// Railway wipes the container filesystem on every restart/redeploy.
// Only a mounted Volume survives. Resolution order:
//   1. DATA_DIR                      (explicit override)
//   2. RAILWAY_VOLUME_MOUNT_PATH     (set automatically by Railway
//                                     when a Volume is attached)
//   3. ./data                        (local development)
const PERSISTENT_ROOT = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || null;
const DATA_PATH = PERSISTENT_ROOT
    ? path.resolve(PERSISTENT_ROOT)
    : path.join(__dirname, "..", "data");

module.exports = {
    // Core

    token: process.env.DISCORD_TOKEN || null,

    clientId: process.env.CLIENT_ID || null,

    guildIds: list(
        process.env.GUILD_IDS ||
        process.env.GUILD_ID ||
        process.env.OSCAR_GUILD_ID
    ),

    environment:
        process.env.NODE_ENV ||
        "development",

    port: number(
        process.env.PORT,
        10000
    ),

    // Owners & staff

    ownerIds: list(
        process.env.OWNER_IDS
    ),

    staffRoleIds: list(
        process.env.STAFF_ROLE_IDS
    ),

    developerRoleIds: list(
        process.env.DEVELOPER_ROLE_IDS
    ),

    moderatorRoleIds: list(
        process.env.MODERATOR_ROLE_IDS
    ),

    helperRoleIds: list(
        process.env.HELPER_ROLE_IDS
    ),

    // Features

    features: {
        automod: bool(
            process.env.AUTOMOD,
            true
        ),

        antiRaid: bool(
            process.env.ANTI_RAID,
            true
        ),

        antiNuke: bool(
            process.env.ANTI_NUKE,
            true
        ),

        leveling: bool(
            process.env.LEVELING,
            true
        ),

        xpMessages: bool(
            process.env.XP_MESSAGES,
            true
        ),

        healthServer: bool(
            process.env.HEALTH_SERVER,
            true
        ),

        analytics: bool(
            process.env.ANALYTICS,
            true
        ),

        automodLogs: bool(
            process.env.AUTOMOD_LOGS,
            true
        ),

        moderationLogs: bool(
            process.env.MODERATION_LOGS,
            true
        ),

        commandLogs: bool(
            process.env.COMMAND_LOGS,
            true
        ),

        reactionRoles: bool(
            process.env.REACTION_ROLES,
            true
        ),

        suggestions: bool(
            process.env.SUGGESTIONS,
            true
        ),

        polls: bool(
            process.env.POLLS,
            true
        )
    },

    // Database

    // Security

    security: {
        antiSpamThreshold: number(
            process.env.ANTI_SPAM_THRESHOLD,
            6
        ),

        antiSpamWindow: number(
            process.env.ANTI_SPAM_WINDOW,
            5000
        ),

        mentionLimit: number(
            process.env.MENTION_LIMIT,
            3
        ),

        raidJoinLimit: number(
            process.env.RAID_JOIN_LIMIT,
            8
        ),

        raidWindow: number(
            process.env.RAID_WINDOW,
            10000
        ),

        maxWarnings: number(
            process.env.MAX_WARNINGS,
            3
        ),

        timeoutOnMaxWarnings: number(
            process.env.TIMEOUT_ON_MAX_WARNINGS,
            86400000
        )
    },

    // Message activity / staff activity

    activity: {
        // IANA timezone used to compute the "daily key" (YYYY-MM-DD)
        // for message activity + staff activity tracking. Every guild
        // currently shares this single timezone; per-guild timezone
        // configuration can be added later by storing a timezone
        // column on guild_config and falling back to this value.
        timezone:
            process.env.ACTIVITY_TIMEZONE ||
            "UTC",

        // Roles that are ALWAYS part of staff activity tracking,
        // regardless of any per-guild staff role list set on the dashboard
        // (see services/messageActivity.js getStaffRoleIds). Staff
        // Activity membership is deliberately separate from command
        // permissions: not every ID here has to be a moderation role
        // in config/permission.js, and nothing here grants any
        // command access.
        staffRoleIds: list(process.env.STAFF_ACTIVITY_ROLE_IDS),

        // Fallback daily message goal used until a guild configures
        // its own on the dashboard.
        defaultDailyMessageGoal: number(
            process.env.DAILY_MESSAGE_GOAL,
            300
        )
    },

    // Rate limits

    limits: {
        commandCooldown:
            number(
                process.env.COMMAND_COOLDOWN,
                1500
            ),

        maxReminderMs:
            31536000000,

        maxMessageLength:
            number(
                process.env.MAX_MESSAGE_LENGTH,
                2000
            )
    },

    // Paths

    paths: {
        root:
            path.join(
                __dirname,
                ".."
            ),

        data: DATA_PATH,

        persistent: Boolean(PERSISTENT_ROOT),

        backups: path.join(DATA_PATH, "backups"),

        logs: PERSISTENT_ROOT ? path.join(DATA_PATH, "logs") : path.join(__dirname, "..", "logs"),

        commands:
            path.join(
                __dirname,
                "..",
                "commands"
            ),

        events:
            path.join(
                __dirname,
                "..",
                "events"
            ),

        handlers:
            path.join(
                __dirname,
                "..",
                "handlers"
            ),

        database: PERSISTENT_ROOT ? DATA_PATH : path.join(__dirname, "..", "database")
    },

    // Bot identity

    bot: {
        name:
            process.env.BOT_NAME ||
            "Oscar",

        emoji:
            process.env.BOT_LOGO_EMOJI ||
            "",

        version:
            process.env.BOT_VERSION ||
            "1.0.0",

        environment:
            process.env.NODE_ENV ||
            "development"
    },

    // Development

    development: {
        debug: bool(
            process.env.DEBUG,
            false
        ),

        verbose: bool(
            process.env.VERBOSE_LOGGING,
            false
        ),

        registerCommandsOnStartup:
            bool(
                process.env.REGISTER_COMMANDS_ON_STARTUP,
                true
            )
    }
};