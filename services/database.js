const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const app = require('../config/app');
fs.mkdirSync(app.paths.data,{recursive:true});
// OSCAR_TEST_DB_PATH lets the test suite point at an isolated,
// throwaway database file instead of the real production one. Without
// this, tests/messageActivity.test.js (which
// requires this module directly) would write its test fixtures
// straight into the production database alongside real guild data every
// time they run.
const db = new Database(process.env.OSCAR_TEST_DB_PATH || path.join(app.paths.data,'oscar.sqlite'));
db.pragma('journal_mode = WAL'); db.pragma('foreign_keys = ON'); db.pragma('busy_timeout = 5000');
// WAL mode already avoids most reader/writer blocking; synchronous=NORMAL
// additionally skips an fsync on every commit (SQLite's own guidance for
// WAL databases), which shortens how long each synchronous better-sqlite3
// write call - like the one on the command tracking path - can hold
// up the Node.js event loop. Worst case on power loss is losing the most
// recent transaction, not corruption, since WAL mode is still active.
db.pragma('synchronous = NORMAL');
db.exec(`
CREATE TABLE IF NOT EXISTS guild_config(
 guild_id TEXT PRIMARY KEY, log_channel_id TEXT, welcome_channel_id TEXT, welcome_message TEXT,
 welcome_enabled INTEGER DEFAULT 0, autorole_id TEXT, automod_enabled INTEGER DEFAULT 0, antispam_enabled INTEGER DEFAULT 0,
 antiraid_enabled INTEGER DEFAULT 0, xp_enabled INTEGER DEFAULT 0, xp_cooldown INTEGER DEFAULT 60000,
 starboard_channel_id TEXT, starboard_threshold INTEGER DEFAULT 3, updated_at INTEGER DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS mod_cases(id INTEGER PRIMARY KEY AUTOINCREMENT,guild_id TEXT NOT NULL,user_id TEXT NOT NULL,moderator_id TEXT NOT NULL,action TEXT NOT NULL,reason TEXT,duration INTEGER DEFAULT 0,created_at INTEGER DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS reminders(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,channel_id TEXT NOT NULL,guild_id TEXT,content TEXT NOT NULL,due_at INTEGER NOT NULL,sent INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS xp_users(guild_id TEXT NOT NULL,user_id TEXT NOT NULL,xp INTEGER DEFAULT 0,level INTEGER DEFAULT 0,messages INTEGER DEFAULT 0,last_xp INTEGER DEFAULT 0,PRIMARY KEY(guild_id,user_id));
CREATE TABLE IF NOT EXISTS warnings(id INTEGER PRIMARY KEY AUTOINCREMENT,guild_id TEXT NOT NULL,user_id TEXT NOT NULL,moderator_id TEXT NOT NULL,reason TEXT,active INTEGER DEFAULT 1,created_at INTEGER DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS user_profiles(guild_id TEXT NOT NULL,user_id TEXT NOT NULL,bio TEXT DEFAULT '',color TEXT DEFAULT '#D4AF37',updated_at INTEGER DEFAULT (strftime('%s','now')),PRIMARY KEY(guild_id,user_id));
CREATE TABLE IF NOT EXISTS command_stats(guild_id TEXT,user_id TEXT,command TEXT NOT NULL,uses INTEGER DEFAULT 0,last_used INTEGER DEFAULT 0,PRIMARY KEY(guild_id,user_id,command));
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT,guild_id TEXT NOT NULL,user_id TEXT NOT NULL,author_id TEXT NOT NULL,note TEXT NOT NULL,created_at INTEGER DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS level_config(guild_id TEXT PRIMARY KEY,announce TEXT NOT NULL DEFAULT 'same',channel_id TEXT,message TEXT,xp_min INTEGER NOT NULL DEFAULT 15,xp_max INTEGER NOT NULL DEFAULT 25,cooldown INTEGER NOT NULL DEFAULT 60,keep_roles INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS level_rewards(guild_id TEXT NOT NULL,level INTEGER NOT NULL,role_id TEXT NOT NULL,PRIMARY KEY(guild_id,level));
CREATE TABLE IF NOT EXISTS level_ignored(guild_id TEXT NOT NULL,channel_id TEXT NOT NULL,PRIMARY KEY(guild_id,channel_id));
CREATE TABLE IF NOT EXISTS birthdays(guild_id TEXT NOT NULL,user_id TEXT NOT NULL,day INTEGER NOT NULL,month INTEGER NOT NULL,PRIMARY KEY(guild_id,user_id));
CREATE TABLE IF NOT EXISTS birthday_config(guild_id TEXT PRIMARY KEY,channel_id TEXT,role_id TEXT,message TEXT,utc_offset INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS birthday_done(guild_id TEXT NOT NULL,user_id TEXT NOT NULL,date TEXT NOT NULL,PRIMARY KEY(guild_id,user_id,date));
CREATE TABLE IF NOT EXISTS tags(guild_id TEXT NOT NULL,name TEXT NOT NULL,content TEXT NOT NULL,author_id TEXT NOT NULL,uses INTEGER NOT NULL DEFAULT 0,created_at INTEGER DEFAULT (strftime('%s','now')),PRIMARY KEY(guild_id,name));
CREATE TABLE IF NOT EXISTS role_menus(message_id TEXT PRIMARY KEY,guild_id TEXT NOT NULL,channel_id TEXT NOT NULL,mode TEXT NOT NULL DEFAULT 'toggle');
CREATE TABLE IF NOT EXISTS role_menu_items(message_id TEXT NOT NULL,role_id TEXT NOT NULL,PRIMARY KEY(message_id,role_id));
CREATE TABLE IF NOT EXISTS warn_actions(guild_id TEXT NOT NULL,threshold INTEGER NOT NULL,action TEXT NOT NULL,minutes INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(guild_id,threshold));
CREATE TABLE IF NOT EXISTS bad_words(guild_id TEXT NOT NULL,word TEXT NOT NULL,PRIMARY KEY(guild_id,word));
CREATE TABLE IF NOT EXISTS guild_theme(guild_id TEXT PRIMARY KEY,color INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS polls(id INTEGER PRIMARY KEY AUTOINCREMENT,guild_id TEXT NOT NULL,channel_id TEXT NOT NULL,message_id TEXT,question TEXT NOT NULL,options TEXT NOT NULL,ends_at INTEGER,closed INTEGER DEFAULT 0,created_by TEXT NOT NULL,created_at INTEGER DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS poll_votes(poll_id INTEGER NOT NULL,user_id TEXT NOT NULL,option_index INTEGER NOT NULL,PRIMARY KEY(poll_id,user_id));
CREATE TABLE IF NOT EXISTS starboard_messages(guild_id TEXT NOT NULL,message_id TEXT NOT NULL,channel_id TEXT NOT NULL,star_message_id TEXT,stars INTEGER DEFAULT 0,PRIMARY KEY(guild_id,message_id));
CREATE INDEX IF NOT EXISTS idx_mod_cases_guild_user ON mod_cases(guild_id,user_id);
CREATE INDEX IF NOT EXISTS idx_warnings_guild_user ON warnings(guild_id,user_id,active);
CREATE INDEX IF NOT EXISTS idx_notes_guild_user ON notes(guild_id,user_id);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(sent,due_at);

-- ------------------------------------------------------------
-- GIVEAWAYS
-- Fully normalized rather than one JSON blob per giveaway, so
-- entries/winners can be queried, indexed, and joined cheaply
-- instead of parsing+scanning a blob on every read. bonus_rules is
-- the one deliberately-JSON column: it's small, genuinely variable
-- shape (role bonus / booster bonus / future bonus types), and never
-- queried by SQL itself - only read back whole by services/giveaways.js.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS giveaways(
 id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id TEXT,
 host_id TEXT NOT NULL, prize TEXT NOT NULL, description TEXT, image_url TEXT, color INTEGER,
 winner_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active',
 created_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, ended_at INTEGER,
 required_role_ids TEXT DEFAULT '', blocked_role_ids TEXT DEFAULT '',
 min_account_age_days INTEGER DEFAULT 0, min_join_age_days INTEGER DEFAULT 0, min_level INTEGER DEFAULT 0,
 booster_required INTEGER DEFAULT 0, bonus_rules TEXT DEFAULT '[]',
 created_by TEXT NOT NULL, cancelled_reason TEXT, sponsor TEXT,
 -- Advanced giveaway builder (Oscar giveaway builder v2) columns.
 -- Kept as small, focused JSON columns rather than dozens of extra
 -- normalized columns per the "prefer JSON for flexible UI config"
 -- guidance - none of these are ever filtered/sorted on by SQL, only
 -- read back whole by services/giveawayMessage.js. Every column below
 -- has a safe default so existing rows created before this migration
 -- keep rendering exactly as they did (see configFromRow in
 -- services/giveaways.js).
 mode TEXT DEFAULT 'embed', content TEXT, embed_config TEXT DEFAULT '{}',
 button_config TEXT DEFAULT '{}', allowed_mentions TEXT DEFAULT '{}',
 requirement_mode TEXT DEFAULT 'ALL', result_config TEXT DEFAULT '{}', dm_config TEXT DEFAULT '{}',
 template TEXT DEFAULT 'default', show_entry_count INTEGER DEFAULT 1, edit_on_end INTEGER DEFAULT 1,
 scheduled_post_at INTEGER, duration_ms INTEGER);
CREATE TABLE IF NOT EXISTS giveaway_entries(giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, weight INTEGER NOT NULL DEFAULT 1, entered_at INTEGER NOT NULL, PRIMARY KEY(giveaway_id,user_id), FOREIGN KEY(giveaway_id) REFERENCES giveaways(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS giveaway_winners(id INTEGER PRIMARY KEY AUTOINCREMENT, giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, won_at INTEGER NOT NULL, reroll_id INTEGER, revoked INTEGER DEFAULT 0, FOREIGN KEY(giveaway_id) REFERENCES giveaways(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS giveaway_rerolls(id INTEGER PRIMARY KEY AUTOINCREMENT, giveaway_id INTEGER NOT NULL, performed_by TEXT NOT NULL, performed_at INTEGER NOT NULL, reason TEXT, winner_count INTEGER NOT NULL, FOREIGN KEY(giveaway_id) REFERENCES giveaways(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS giveaway_events(id INTEGER PRIMARY KEY AUTOINCREMENT, giveaway_id INTEGER NOT NULL, action TEXT NOT NULL, actor_id TEXT, details TEXT, created_at INTEGER NOT NULL, FOREIGN KEY(giveaway_id) REFERENCES giveaways(id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS idx_giveaways_guild_status ON giveaways(guild_id,status);
CREATE INDEX IF NOT EXISTS idx_giveaways_status_ends ON giveaways(status,ends_at);
CREATE INDEX IF NOT EXISTS idx_giveaway_entries_giveaway ON giveaway_entries(giveaway_id);
CREATE INDEX IF NOT EXISTS idx_giveaway_winners_giveaway ON giveaway_winners(giveaway_id);
CREATE INDEX IF NOT EXISTS idx_giveaway_events_giveaway ON giveaway_events(giveaway_id);

-- ------------------------------------------------------------
-- AFK
--
-- afk_status: one row per member currently AFK, keyed by
-- (guild_id, user_id) so the same person can independently be AFK
-- in one server and not another. This is the source of truth -
-- services/afk.js never treats an in-memory Map as authoritative,
-- so AFK state, nickname bookkeeping, and timestamps all survive a
-- bot restart.
--
-- base_nickname is NOT necessarily the member's nickname from
-- before AFK was ever enabled - it's whatever server
-- nickname/display name the "[AFK] " prefix should currently be
-- wrapped around, and services/afk.js keeps it in sync if staff
-- change the member's nickname while they're AFK (see
-- guildMemberUpdate handling). had_nickname distinguishes "restore
-- to this exact nickname" (1) from "this came from their global
-- display name because they had no server nickname - restore to
-- null" (0), so AFK removal never restores a null nickname as if
-- it were the username.
--
-- afk_watchers: persistent "tell me when they're back"
-- subscriptions. One row per (guild, AFK user, watcher); cleared
-- once the AFK session they were watching ends (see
-- services/afk.js clearAfk()), or immediately if the watcher
-- themselves leaves the guild.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS afk_status(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 message TEXT NOT NULL DEFAULT 'AFK',
 started_at INTEGER NOT NULL,
 base_nickname TEXT NOT NULL,
 had_nickname INTEGER NOT NULL DEFAULT 0,
 updated_at INTEGER DEFAULT (strftime('%s','now')),
 PRIMARY KEY(guild_id,user_id)
);
CREATE TABLE IF NOT EXISTS afk_watchers(
 guild_id TEXT NOT NULL,
 afk_user_id TEXT NOT NULL,
 watcher_user_id TEXT NOT NULL,
 created_at INTEGER DEFAULT (strftime('%s','now')),
 PRIMARY KEY(guild_id,afk_user_id,watcher_user_id)
);
CREATE INDEX IF NOT EXISTS idx_afk_watchers_target ON afk_watchers(guild_id,afk_user_id);
CREATE INDEX IF NOT EXISTS idx_afk_watchers_watcher ON afk_watchers(guild_id,watcher_user_id);

-- ------------------------------------------------------------
-- SNIPE
--
-- snipe_messages: short-lived cache backing /snipe. A row is written
-- when a guild message is created (deleted_at NULL) so its content is
-- still recoverable if Discord's message cache has evicted it by the
-- time it is deleted; deletion then stamps deleted_at. All timestamps
-- are epoch milliseconds. deleter_id is only ever set when an audit
-- log entry could be matched reliably (see services/snipe.js) and is
-- NULL otherwise - it is never the message author by assumption.
-- attachments is a small JSON array of {name,url,size,contentType};
-- only metadata is kept, never the files themselves.
-- Retention is enforced by services/snipe.js cleanup(): deleted rows
-- are kept for the current day (activity timezone), never-deleted rows
-- for 24h. Every query is scoped by guild_id.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS snipe_messages(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 guild_id TEXT NOT NULL,
 message_id TEXT NOT NULL,
 channel_id TEXT NOT NULL,
 author_id TEXT NOT NULL,
 content TEXT NOT NULL DEFAULT '',
 attachments TEXT,
 created_at INTEGER NOT NULL,
 deleted_at INTEGER,
 deleter_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_snipe_guild_message ON snipe_messages(guild_id,message_id);
CREATE INDEX IF NOT EXISTS idx_snipe_guild_deleted ON snipe_messages(guild_id,deleted_at);
CREATE INDEX IF NOT EXISTS idx_snipe_guild_author_deleted ON snipe_messages(guild_id,author_id,deleted_at);

-- ------------------------------------------------------------
-- INVITE TRACKER
--
-- invite_joins: one row per member (per server) recording which
-- member's invite brought them in. Keyed by (guild_id, user_id) so
-- someone who leaves and rejoins is attributed once, to whoever
-- invited them most recently, instead of inflating the inviter's
-- count. inviter_id's total number of rows is their invite count.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invite_joins(
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 inviter_id TEXT NOT NULL,
 code TEXT,
 joined_at INTEGER NOT NULL,
 PRIMARY KEY(guild_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_invite_joins_inviter ON invite_joins(guild_id,inviter_id);
`);
const columns = db.prepare('PRAGMA table_info(guild_config)').all().map(x=>x.name);
// The per-server module switches were removed: every feature is always available.
db.exec('DROP TABLE IF EXISTS module_state');
const migrations = {welcome_enabled:'INTEGER DEFAULT 0',autorole_id:'TEXT',antiraid_enabled:'INTEGER DEFAULT 1',starboard_channel_id:'TEXT',starboard_threshold:'INTEGER DEFAULT 3',staff_activity_enabled:'INTEGER DEFAULT 0',daily_message_goal:'INTEGER DEFAULT 300',staff_activity_role_ids:"TEXT DEFAULT ''",ticket_staff_role_ids:"TEXT DEFAULT ''",
    // Welcome and goodbye are fully independent: each has its own
    // channel, message and on/off switch.
    goodbye_channel_id:'TEXT',
    goodbye_message:'TEXT',
    goodbye_enabled:'INTEGER DEFAULT 0'
};
for(const [name,type] of Object.entries(migrations)) if(!columns.includes(name)) db.exec(`ALTER TABLE guild_config ADD COLUMN ${name} ${type}`);
// One-time upgrade: before goodbye had its own switch, a configured channel
// was only blocked by the old module toggle. From now on a configured
// channel simply means the message is on, so carry those channels over.
if(!columns.includes('goodbye_enabled')){
    db.exec("UPDATE guild_config SET welcome_enabled=1 WHERE welcome_channel_id IS NOT NULL");
    db.exec("UPDATE guild_config SET goodbye_enabled=1 WHERE goodbye_channel_id IS NOT NULL");
}

// GIVEAWAYS MIGRATION (advanced builder v2)
//
// Idempotent, same pattern as the guild_config migration above:
// installs that already have a `giveaways` table from before this
// version get the new columns added on top of their existing rows;
// a genuinely fresh database already gets them from CREATE TABLE
// above, so ALTER TABLE is skipped for anything already present.
// Existing giveaway rows are never touched/rewritten - they simply
// read back with the defaults below via configFromRow(), so an
// active giveaway created before this migration keeps running and
// ending exactly as it would have. 'scheduled' is also added to the
// STATUS enum's *usage* here, not its historical meaning - no row
// changes status as part of this migration.
const giveawayColumns = db.prepare('PRAGMA table_info(giveaways)').all().map(x=>x.name);
const giveawayMigrations = {
    mode: "TEXT DEFAULT 'embed'", content: 'TEXT', embed_config: "TEXT DEFAULT '{}'",
    button_config: "TEXT DEFAULT '{}'", allowed_mentions: "TEXT DEFAULT '{}'",
    requirement_mode: "TEXT DEFAULT 'ALL'", result_config: "TEXT DEFAULT '{}'", dm_config: "TEXT DEFAULT '{}'",
    template: "TEXT DEFAULT 'default'", show_entry_count: 'INTEGER DEFAULT 1', edit_on_end: 'INTEGER DEFAULT 1',
    scheduled_post_at: 'INTEGER', duration_ms: 'INTEGER'
};
for (const [name, type] of Object.entries(giveawayMigrations)) {
    if (!giveawayColumns.includes(name)) db.exec(`ALTER TABLE giveaways ADD COLUMN ${name} ${type}`);
}
// Server settings are read on almost every message, so rows are kept in
// memory. Every write goes through setGuild(), which drops the cached row;
// callers get a copy, so changing the returned object cannot corrupt it.
const guildCache=new Map();
// Set once the history table exists (bottom of this file). Every setting change is recorded there.
let history=null;
const insertGuild=db.prepare('INSERT OR IGNORE INTO guild_config(guild_id) VALUES(?)');
const selectGuild=db.prepare('SELECT * FROM guild_config WHERE guild_id=?');
function ensureGuild(id){insertGuild.run(id);return selectGuild.get(id)}
function guild(id){let row=guildCache.get(id);if(!row){row=ensureGuild(id);guildCache.set(id,row)}return {...row}}
function setGuild(id,key,value){ensureGuild(id);const allowed=['log_channel_id','welcome_channel_id','welcome_message','welcome_enabled','autorole_id','automod_enabled','antispam_enabled','antiraid_enabled','xp_enabled','xp_cooldown','starboard_channel_id','starboard_threshold','staff_activity_enabled','daily_message_goal','staff_activity_role_ids','ticket_staff_role_ids','goodbye_channel_id','goodbye_message','goodbye_enabled','prefix','ticket_inactivity_hours'];if(!allowed.includes(key))throw new Error('Invalid guild setting');const before=guild(id)[key];db.prepare(`UPDATE guild_config SET ${key}=?,updated_at=strftime('%s','now') WHERE guild_id=?`).run(value,id);guildCache.delete(id);const after=guild(id);if(history)history.record(id,key,before,after[key]);return after}

// Tier-2 of the ticket staff-role resolution hierarchy - a per-guild
// override configurable via /serverconfig ticketstaffrole, stored
// alongside the other comma-separated role-id lists (mirrors
// staff_activity_role_ids). See utils/ticketSystem.js for the full
// resolution order and validation.
function getTicketStaffRoleIds(g){
    const row=guild(g);
    return String(row.ticket_staff_role_ids||'').split(',').map(id=>id.trim()).filter(Boolean);
}
function setTicketStaffRoleIds(g,ids){
    setGuild(g,'ticket_staff_role_ids',(ids||[]).filter(Boolean).join(','));
    return getTicketStaffRoleIds(g);
}
function addCase(g,u,m,a,r='',d=0){const x=db.prepare('INSERT INTO mod_cases(guild_id,user_id,moderator_id,action,reason,duration) VALUES(?,?,?,?,?,?)').run(g,u,m,a,r,d);return db.prepare('SELECT * FROM mod_cases WHERE id=?').get(x.lastInsertRowid)}
function cases(g,u,limit=25){return db.prepare('SELECT * FROM mod_cases WHERE guild_id=? AND user_id=? ORDER BY id DESC LIMIT ?').all(g,u,limit)}
function allCases(g,limit=50){return db.prepare('SELECT * FROM mod_cases WHERE guild_id=? ORDER BY id DESC LIMIT ?').all(g,limit)}
function getCase(g,id){return db.prepare('SELECT * FROM mod_cases WHERE guild_id=? AND id=?').get(g,id)}
function addWarning(g,u,m,r=''){const x=db.prepare('INSERT INTO warnings(guild_id,user_id,moderator_id,reason) VALUES(?,?,?,?)').run(g,u,m,r);return x.lastInsertRowid}
function warnings(g,u){return db.prepare('SELECT * FROM warnings WHERE guild_id=? AND user_id=? AND active=1 ORDER BY id DESC').all(g,u)}
function clearWarnings(g,u){return db.prepare('UPDATE warnings SET active=0 WHERE guild_id=? AND user_id=?').run(g,u)}
function requiredXP(level){return Math.floor(100 + level*75 + Math.pow(level,1.35)*10)}
function addXP(g,u,amount,countMessage=true){const row=db.prepare('SELECT * FROM xp_users WHERE guild_id=? AND user_id=?').get(g,u)||{xp:0,level:0,messages:0};let xp=row.xp+amount,level=row.level,gained=0;while(xp>=requiredXP(level)&&level<500){xp-=requiredXP(level);level++;gained++}db.prepare(`INSERT INTO xp_users(guild_id,user_id,xp,level,messages,last_xp) VALUES(?,?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET xp=excluded.xp,level=excluded.level,messages=xp_users.messages+?,last_xp=excluded.last_xp`).run(g,u,xp,level,(row.messages||0)+(countMessage?1:0),Date.now(),countMessage?1:0);return {xp,level,gained}}
function xp(g,u){return db.prepare('SELECT * FROM xp_users WHERE guild_id=? AND user_id=?').get(g,u)||{xp:0,level:0,messages:0,last_xp:0}}
function topXP(g,limit=10){return db.prepare('SELECT * FROM xp_users WHERE guild_id=? ORDER BY level DESC,xp DESC LIMIT ?').all(g,limit)}
function addReminder(u,c,g,content,due){const x=db.prepare('INSERT INTO reminders(user_id,channel_id,guild_id,content,due_at) VALUES(?,?,?,?,?)').run(u,c,g,content,due);return x.lastInsertRowid}
function dueReminders(now=Date.now()){return db.prepare('SELECT * FROM reminders WHERE sent=0 AND due_at<=? ORDER BY due_at LIMIT 100').all(now)}
function markReminderSent(id){db.prepare('UPDATE reminders SET sent=1 WHERE id=?').run(id)}
function profile(g,u){return db.prepare('SELECT * FROM user_profiles WHERE guild_id=? AND user_id=?').get(g,u)||{guild_id:g,user_id:u,bio:'',color:'#D4AF37'}}
function setProfile(g,u,key,value){if(!['bio','color'].includes(key))throw new Error('Invalid profile field');db.prepare(`INSERT INTO user_profiles(guild_id,user_id,${key},updated_at) VALUES(?,?,?,strftime('%s','now')) ON CONFLICT(guild_id,user_id) DO UPDATE SET ${key}=excluded.${key},updated_at=excluded.updated_at`).run(g,u,value);return profile(g,u)}
function trackCommand(g,u,cmd){db.prepare(`INSERT INTO command_stats(guild_id,user_id,command,uses,last_used) VALUES(?,?,?,?,?) ON CONFLICT(guild_id,user_id,command) DO UPDATE SET uses=uses+1,last_used=excluded.last_used`).run(g,u,cmd,1,Date.now())}
function commandLeaderboard(g,limit=15){return db.prepare('SELECT command,SUM(uses) uses,COUNT(DISTINCT user_id) users FROM command_stats WHERE guild_id=? GROUP BY command ORDER BY uses DESC LIMIT ?').all(g,limit)}
function addNote(g,u,a,n){const x=db.prepare('INSERT INTO notes(guild_id,user_id,author_id,note) VALUES(?,?,?,?)').run(g,u,a,n);return x.lastInsertRowid}
function getNotes(g,u){return db.prepare('SELECT * FROM notes WHERE guild_id=? AND user_id=? ORDER BY id DESC LIMIT 50').all(g,u)}

// AFK
//
// Thin data-access layer only - see services/afk.js for the actual
// business logic (nickname handling, mention detection, watcher
// notification). Everything here just persists/reads what that
// service decides, keyed by (guild_id, user_id) so AFK state is
// always guild-scoped and never leaks across servers.

function getAfk(g,u){return db.prepare('SELECT * FROM afk_status WHERE guild_id=? AND user_id=?').get(g,u)||null}
function isAfk(g,u){return !!getAfk(g,u)}
function getAfkUsers(g){return db.prepare('SELECT * FROM afk_status WHERE guild_id=?').all(g)}

function setAfk(g,u,{message,startedAt,baseNickname,hadNickname}){
    db.prepare(`INSERT INTO afk_status(guild_id,user_id,message,started_at,base_nickname,had_nickname,updated_at)
        VALUES(?,?,?,?,?,?,strftime('%s','now'))
        ON CONFLICT(guild_id,user_id) DO UPDATE SET
            message=excluded.message,
            started_at=excluded.started_at,
            base_nickname=excluded.base_nickname,
            had_nickname=excluded.had_nickname,
            updated_at=excluded.updated_at`)
        .run(g,u,message,startedAt,baseNickname,hadNickname?1:0);
    return getAfk(g,u);
}

function updateAfkMessage(g,u,message){
    db.prepare(`UPDATE afk_status SET message=?,updated_at=strftime('%s','now') WHERE guild_id=? AND user_id=?`).run(message,g,u);
    return getAfk(g,u);
}

// Called when a genuine external nickname change (staff /nick, the
// member editing their own nickname, etc.) is observed while the
// member is AFK - see services/afk.js handleNicknameSync(). Updates
// what the AFK prefix should be wrapped around and what should be
// restored to once AFK ends, without touching message/started_at.
function updateAfkBase(g,u,baseNickname,hadNickname){
    db.prepare(`UPDATE afk_status SET base_nickname=?,had_nickname=?,updated_at=strftime('%s','now') WHERE guild_id=? AND user_id=?`).run(baseNickname,hadNickname?1:0,g,u);
    return getAfk(g,u);
}

// Deletes the row (if any) and returns what was deleted, so callers
// can restore the nickname/notify watchers from the returned record
// without a second read. Idempotent: returns null if nothing to remove.
function removeAfk(g,u){
    const existing=getAfk(g,u);
    if(!existing) return null;
    db.prepare('DELETE FROM afk_status WHERE guild_id=? AND user_id=?').run(g,u);
    return existing;
}

function getWatchers(g,afkUserId){return db.prepare('SELECT * FROM afk_watchers WHERE guild_id=? AND afk_user_id=?').all(g,afkUserId)}
function isWatching(g,afkUserId,watcherId){return !!db.prepare('SELECT 1 FROM afk_watchers WHERE guild_id=? AND afk_user_id=? AND watcher_user_id=?').get(g,afkUserId,watcherId)}

// INSERT OR IGNORE: clicking "Tell me when they are back" twice must
// never duplicate the subscription or throw on the repeat click.
function addWatcher(g,afkUserId,watcherId){
    db.prepare('INSERT OR IGNORE INTO afk_watchers(guild_id,afk_user_id,watcher_user_id) VALUES(?,?,?)').run(g,afkUserId,watcherId);
    return true;
}

function clearWatchers(g,afkUserId){db.prepare('DELETE FROM afk_watchers WHERE guild_id=? AND afk_user_id=?').run(g,afkUserId)}

// Removes every subscription a given user holds as a *watcher* in
// this guild (used when that user leaves the guild - see
// events/guildMemberRemove.js), as distinct from clearWatchers()
// above which clears subscriptions *for* an AFK user's session.
function clearWatcherSubscriptionsFor(g,watcherId){db.prepare('DELETE FROM afk_watchers WHERE guild_id=? AND watcher_user_id=?').run(g,watcherId)}

// SNIPE
//
// Thin data-access layer only - see services/snipe.js for capture,
// retention and audit-log deleter resolution. Every function takes the
// guild id first and filters on it, so one guild can never read or
// modify another guild's rows even if a message/user id were reused.

// INSERT OR IGNORE: messageCreate can be redelivered, and a row may
// already exist from an earlier capture - never overwrite it.
function snipeCapture(g,row){
    return db.prepare('INSERT OR IGNORE INTO snipe_messages(guild_id,message_id,channel_id,author_id,content,attachments,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(g,row.messageId,row.channelId,row.authorId,row.content||'',row.attachments||null,row.createdAt).changes>0;
}

function getSnipe(g,messageId){return db.prepare('SELECT * FROM snipe_messages WHERE guild_id=? AND message_id=?').get(g,messageId)||null}

// Marks a message as deleted. Updates the captured row if there is one
// (preferring fresher content from the event when it has any), or
// inserts one from the event data when the message was never captured.
// Returns the deleted row, or null if this deletion was already
// recorded (duplicate delete events must not move deleted_at).
const snipeRecordDeletionTxn=db.transaction((g,row,deletedAt)=>{
    const existing=getSnipe(g,row.messageId);
    if(existing){
        if(existing.deleted_at!=null)return null;
        db.prepare('UPDATE snipe_messages SET deleted_at=?,content=COALESCE(NULLIF(?,\'\'),content),attachments=COALESCE(?,attachments) WHERE guild_id=? AND message_id=? AND deleted_at IS NULL')
            .run(deletedAt,row.content||'',row.attachments||null,g,row.messageId);
    }else{
        db.prepare('INSERT INTO snipe_messages(guild_id,message_id,channel_id,author_id,content,attachments,created_at,deleted_at) VALUES(?,?,?,?,?,?,?,?)')
            .run(g,row.messageId,row.channelId,row.authorId,row.content||'',row.attachments||null,row.createdAt,deletedAt);
    }
    return getSnipe(g,row.messageId);
});
function snipeRecordDeletion(g,row,deletedAt){return snipeRecordDeletionTxn(g,row,deletedAt)}

// Only ever fills an empty deleter - a resolved deleter is not overwritten.
function snipeSetDeleter(g,messageId,deleterId){
    return db.prepare('UPDATE snipe_messages SET deleter_id=? WHERE guild_id=? AND message_id=? AND deleted_at IS NOT NULL AND deleter_id IS NULL')
        .run(deleterId,g,messageId).changes>0;
}

// Newest deleted first. `since` (epoch ms) is inclusive; authorId is optional.
function snipeDeleted(g,{since=0,authorId=null,limit=1,offset=0}={}){
    return db.prepare(`SELECT * FROM snipe_messages WHERE guild_id=? AND deleted_at IS NOT NULL AND deleted_at>=?${authorId?' AND author_id=?':''} ORDER BY deleted_at DESC,id DESC LIMIT ? OFFSET ?`)
        .all(...[g,since,...(authorId?[authorId]:[]),limit,offset]);
}
function snipeDeletedCount(g,{since=0,authorId=null}={}){
    return db.prepare(`SELECT COUNT(*) AS n FROM snipe_messages WHERE guild_id=? AND deleted_at IS NOT NULL AND deleted_at>=?${authorId?' AND author_id=?':''}`)
        .get(...[g,since,...(authorId?[authorId]:[])]).n;
}

// Retention sweep (all guilds): drop deleted rows older than
// `deletedBefore` and never-deleted rows created before `pendingBefore`.
function snipeCleanup(deletedBefore,pendingBefore){
    return db.prepare('DELETE FROM snipe_messages WHERE (deleted_at IS NOT NULL AND deleted_at<?) OR (deleted_at IS NULL AND created_at<?)')
        .run(deletedBefore,pendingBefore).changes;
}


// INVITE TRACKER
//
// Thin data-access layer only - see services/inviteTracker.js for
// how the inviter is actually worked out.
function recordInviteJoin(g,u,inviterId,code=null){db.prepare('INSERT INTO invite_joins(guild_id,user_id,inviter_id,code,joined_at) VALUES(?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET inviter_id=excluded.inviter_id,code=excluded.code,joined_at=excluded.joined_at,left_at=NULL,rejoins=rejoins+1').run(g,u,inviterId,code,Date.now())}
function inviteCount(g,inviterId){return db.prepare('SELECT COUNT(*) AS n FROM invite_joins WHERE guild_id=? AND inviter_id=?').get(g,inviterId).n}

// Newer tables run last so every older migration above has already finished.
require('./schemaExtra')(db);

// Numbered steps that run once. New tables and columns go here from now on.
require('./migrations').run(db);
history=require('./configHistory')(db);

/** Recent setting changes for a server, newest first (see services/configHistory.js). */
function listSettingChanges(g,options){return history.list(g,options)}

/**
 * Puts a setting back to what it was before a recorded change. Refuses when the
 * change was already reverted or the setting has been changed again since, so a
 * revert never undoes someone else's newer edit.
 */
function revertSettingChange(g,changeId,actor=null){
    const entry=history.get(g,changeId);
    if(!entry)return{ok:false,reason:'not_found'};
    if(entry.reverted_by)return{ok:false,reason:'already_reverted'};
    if(String(guild(g)[entry.key]??'')!==String(entry.new_value??''))return{ok:false,reason:'changed_since'};
    try{
        return require('./configHistory').runAs(actor,'revert',()=>{
            setGuild(g,entry.key,entry.old_value);
            history.markReverted(changeId,history.latestId(g,entry.key));
            return{ok:true,key:entry.key,value:entry.old_value};
        });
    }catch{return{ok:false,reason:'invalid'}}
}

module.exports={db,guild,setGuild,listSettingChanges,revertSettingChange,runAs:require('./configHistory').runAs,addCase,cases,allCases,getCase,addWarning,warnings,clearWarnings,addXP,requiredXP,xp,topXP,addReminder,dueReminders,markReminderSent,profile,setProfile,trackCommand,commandLeaderboard,addNote,getNotes,getTicketStaffRoleIds,setTicketStaffRoleIds,getAfk,isAfk,getAfkUsers,setAfk,updateAfkMessage,updateAfkBase,removeAfk,getWatchers,isWatching,addWatcher,clearWatchers,clearWatcherSubscriptionsFor,snipeCapture,getSnipe,snipeRecordDeletion,snipeSetDeleter,snipeDeleted,snipeDeletedCount,snipeCleanup,recordInviteJoin,inviteCount};