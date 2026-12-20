'use strict';

// Tables added after the original schema. Everything here is
// CREATE IF NOT EXISTS or a guarded ALTER, so it is safe to run on
// every start against an existing database and never touches data
// that is already there.

function addColumn(db, table, column, definition) {
    const exists = db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

module.exports = function init(db) {
    db.exec(`
CREATE TABLE IF NOT EXISTS auto_roles(
 guild_id TEXT NOT NULL,
 role_id TEXT NOT NULL,
 target TEXT NOT NULL DEFAULT 'member',
 PRIMARY KEY(guild_id, role_id, target)
);

CREATE TABLE IF NOT EXISTS invite_rewards(
 guild_id TEXT NOT NULL,
 invites INTEGER NOT NULL,
 role_id TEXT NOT NULL,
 PRIMARY KEY(guild_id, invites)
);

CREATE TABLE IF NOT EXISTS counters(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 channel_id TEXT NOT NULL UNIQUE,
 type TEXT NOT NULL,
 format TEXT NOT NULL,
 role_id TEXT,
 last_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_counters_guild ON counters(guild_id);

CREATE TABLE IF NOT EXISTS events(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 channel_id TEXT NOT NULL,
 message_id TEXT,
 title TEXT NOT NULL,
 description TEXT,
 starts_at INTEGER NOT NULL,
 remind_minutes INTEGER NOT NULL DEFAULT 30,
 reminded INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'scheduled',
 created_by TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_due ON events(status, starts_at);
CREATE TABLE IF NOT EXISTS event_rsvps(
 event_id INTEGER NOT NULL,
 user_id TEXT NOT NULL,
 status TEXT NOT NULL,
 PRIMARY KEY(event_id, user_id)
);

CREATE TABLE IF NOT EXISTS snipe_live(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 kind TEXT NOT NULL CHECK(kind IN ('edit','reaction')),
 channel_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 before_text TEXT,
 after_text TEXT,
 emoji TEXT,
 message_id TEXT NOT NULL,
 url TEXT,
 at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snipe_live_channel ON snipe_live(kind,channel_id,at DESC);
CREATE INDEX IF NOT EXISTS idx_snipe_live_expiry ON snipe_live(at);

CREATE TABLE IF NOT EXISTS app_types(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 name TEXT NOT NULL,
 questions TEXT NOT NULL,
 review_channel_id TEXT,
 accept_role_id TEXT,
 open INTEGER NOT NULL DEFAULT 1,
 UNIQUE(guild_id, name)
);
CREATE TABLE IF NOT EXISTS app_submissions(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 type_id INTEGER NOT NULL,
 user_id TEXT NOT NULL,
 answers TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending',
 reviewer_id TEXT,
 review_note TEXT,
 message_id TEXT,
 created_at INTEGER NOT NULL,
 decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_app_sub_user ON app_submissions(guild_id, user_id);
CREATE TABLE IF NOT EXISTS app_reviewers(
 guild_id TEXT NOT NULL,
 role_id TEXT NOT NULL,
 PRIMARY KEY(guild_id, role_id)
);

CREATE TABLE IF NOT EXISTS suggestion_config(
 guild_id TEXT PRIMARY KEY,
 channel_id TEXT
);
CREATE TABLE IF NOT EXISTS suggestions(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 channel_id TEXT NOT NULL,
 message_id TEXT,
 user_id TEXT NOT NULL,
 content TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open',
 reason TEXT,
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS suggestion_votes(
 suggestion_id INTEGER NOT NULL,
 user_id TEXT NOT NULL,
 vote INTEGER NOT NULL,
 PRIMARY KEY(suggestion_id, user_id)
);

CREATE TABLE IF NOT EXISTS level_multipliers(
 guild_id TEXT NOT NULL,
 kind TEXT NOT NULL,
 target_id TEXT NOT NULL,
 multiplier REAL NOT NULL,
 PRIMARY KEY(guild_id, kind, target_id)
);
CREATE TABLE IF NOT EXISTS level_ignored_roles(
 guild_id TEXT NOT NULL,
 role_id TEXT NOT NULL,
 PRIMARY KEY(guild_id, role_id)
);

CREATE TABLE IF NOT EXISTS temp_bans(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 unban_at INTEGER NOT NULL,
 PRIMARY KEY(guild_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_temp_bans_due ON temp_bans(unban_at);

CREATE TABLE IF NOT EXISTS auto_responses(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 trigger TEXT NOT NULL,
 response TEXT NOT NULL,
 match_type TEXT NOT NULL DEFAULT 'contains',
 cooldown INTEGER NOT NULL DEFAULT 10,
 UNIQUE(guild_id, trigger)
);

CREATE TABLE IF NOT EXISTS reputation(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 points INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(guild_id, user_id)
);
CREATE TABLE IF NOT EXISTS reputation_log(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 giver_id TEXT NOT NULL,
 receiver_id TEXT NOT NULL,
 reason TEXT,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rep_log_giver ON reputation_log(guild_id, giver_id, created_at);

CREATE TABLE IF NOT EXISTS temp_channel_config(
 guild_id TEXT PRIMARY KEY,
 category_id TEXT,
 moderator_role_id TEXT,
 log_channel_id TEXT,
 types TEXT NOT NULL DEFAULT 'text,forum,announcement',
 max_per_member INTEGER NOT NULL DEFAULT 1,
 inactivity_hours INTEGER NOT NULL DEFAULT 24,
 lifetime_hours INTEGER NOT NULL DEFAULT 0,
 private_default INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS temp_channels(
 channel_id TEXT PRIMARY KEY,
 guild_id TEXT NOT NULL,
 owner_id TEXT NOT NULL,
 type TEXT NOT NULL,
 name TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 expires_at INTEGER,
 warned_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_temp_channels_owner ON temp_channels(guild_id, owner_id);

-- One row per member: how they got into the server. Written on every
-- join, so the leave card can still say who invited them (and from
-- which code) long after the invite itself is gone.
CREATE TABLE IF NOT EXISTS member_joins(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 joined_at INTEGER NOT NULL,
 source TEXT NOT NULL DEFAULT 'unknown',
 inviter_id TEXT,
 code TEXT,
 added_by TEXT,
 PRIMARY KEY(guild_id, user_id)
);

-- One row per time someone leaves. Powers the leave card's "returning
-- member" line, the Moderation / Invite buttons and /leavers.
CREATE TABLE IF NOT EXISTS member_departures(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 username TEXT,
 left_at INTEGER NOT NULL,
 joined_at INTEGER,
 kind TEXT NOT NULL DEFAULT 'left',
 action TEXT,
 moderator_id TEXT,
 reason TEXT,
 case_id INTEGER,
 ban_ms INTEGER NOT NULL DEFAULT 0,
 inviter_id TEXT,
 code TEXT,
 source TEXT,
 role_ids TEXT
);
CREATE INDEX IF NOT EXISTS idx_member_departures_guild ON member_departures(guild_id, left_at);
CREATE INDEX IF NOT EXISTS idx_member_departures_user ON member_departures(guild_id, user_id);

CREATE TABLE IF NOT EXISTS sticky_messages(
 channel_id TEXT PRIMARY KEY,
 guild_id TEXT NOT NULL,
 content TEXT NOT NULL,
 message_id TEXT,
 created_by TEXT NOT NULL
);
`);

    addColumn(db, 'events', 'repeat_interval_ms', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'events', 'repeat_until', 'INTEGER');

    addColumn(db, 'guild_config', 'prefix', 'TEXT');
    addColumn(db, 'guild_config', 'ticket_inactivity_hours', 'INTEGER NOT NULL DEFAULT 72');
    addColumn(db, 'level_config', 'voice_xp', 'INTEGER NOT NULL DEFAULT 1');
    addColumn(db, 'level_config', 'voice_xp_rate', 'INTEGER NOT NULL DEFAULT 5');
    addColumn(db, 'xp_users', 'voice_seconds', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(db, 'invite_joins', 'left_at', 'INTEGER');
    addColumn(db, 'invite_joins', 'rejoins', 'INTEGER NOT NULL DEFAULT 0');

    db.exec(`
CREATE TABLE IF NOT EXISTS feature_settings(
 guild_id TEXT NOT NULL,
 feature TEXT NOT NULL,
 key TEXT NOT NULL,
 value TEXT NOT NULL,
 PRIMARY KEY(guild_id, feature, key)
);

CREATE TABLE IF NOT EXISTS temp_roles(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 role_id TEXT NOT NULL,
 granted_by TEXT,
 reason TEXT,
 granted_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 had_before INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(guild_id, user_id, role_id)
);
CREATE INDEX IF NOT EXISTS idx_temp_roles_due ON temp_roles(expires_at);

CREATE TABLE IF NOT EXISTS member_prefs(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 quiet_start INTEGER,
 quiet_end INTEGER,
 tz TEXT,
 dm_level TEXT NOT NULL DEFAULT 'important',
 PRIMARY KEY(guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS time_capsules(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 channel_id TEXT NOT NULL,
 content TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 post_at INTEGER NOT NULL,
 failed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_time_capsules_due ON time_capsules(post_at);
CREATE INDEX IF NOT EXISTS idx_time_capsules_user ON time_capsules(guild_id, user_id);

CREATE TABLE IF NOT EXISTS command_usage(
 guild_id TEXT NOT NULL,
 command TEXT NOT NULL,
 uses INTEGER NOT NULL DEFAULT 0,
 last_used INTEGER NOT NULL,
 PRIMARY KEY(guild_id, command)
);
`);

    db.exec(`
CREATE TABLE IF NOT EXISTS feedback_responses(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 kind TEXT NOT NULL DEFAULT 'feedback',
 rating INTEGER NOT NULL,
 topic TEXT,
 reason TEXT,
 comment TEXT,
 anonymous INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'new',
 status_by TEXT,
 status_at INTEGER,
 inbox_channel_id TEXT,
 inbox_message_id TEXT,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_guild ON feedback_responses(guild_id, created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_user ON feedback_responses(guild_id, user_id);

CREATE TABLE IF NOT EXISTS feedback_state(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 welcomed_at INTEGER,
 last_asked_at INTEGER,
 checkins_sent INTEGER NOT NULL DEFAULT 0,
 opted_out INTEGER NOT NULL DEFAULT 0,
 last_response_at INTEGER,
 exit_asked_at INTEGER,
 PRIMARY KEY(guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS feedback_delivery(
 guild_id TEXT NOT NULL,
 kind TEXT NOT NULL,
 day TEXT NOT NULL,
 sent INTEGER NOT NULL DEFAULT 0,
 failed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(guild_id, kind, day)
);

CREATE TABLE IF NOT EXISTS honeypot_incidents(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 action TEXT NOT NULL,
 ban_days INTEGER NOT NULL DEFAULT 0,
 reasons TEXT,
 snapshot TEXT,
 account_created INTEGER,
 created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_honeypot_incidents_user ON honeypot_incidents(guild_id, user_id);

CREATE TABLE IF NOT EXISTS ticket_type_settings(
 guild_id TEXT NOT NULL,
 type TEXT NOT NULL,
 category_id TEXT,
 code TEXT,
 PRIMARY KEY(guild_id, type)
);

CREATE TABLE IF NOT EXISTS honeypot_appeals(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 incident_id INTEGER NOT NULL UNIQUE,
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open',
 what_happened TEXT,
 secured TEXT,
 decided_by TEXT,
 decided_at INTEGER,
 note TEXT,
 channel_id TEXT,
 message_id TEXT,
 created_at INTEGER NOT NULL
);
`);

    // Move the single legacy autorole into the new multi-role table.
    db.exec(`
INSERT OR IGNORE INTO auto_roles(guild_id, role_id, target)
SELECT guild_id, autorole_id, 'member' FROM guild_config WHERE autorole_id IS NOT NULL;
UPDATE guild_config SET autorole_id = NULL WHERE autorole_id IS NOT NULL;
`);
};
