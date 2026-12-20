'use strict';

// APPLICATIONS
//
// Custom application forms. A member presses a button on a panel,
// fills in a form, and the answers go to a review channel where a
// reviewer approves or rejects them. Everything is stored, and the
// buttons are identified by their custom IDs, so they keep working
// after a restart.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
    TextInputBuilder, TextInputStyle, PermissionFlagsBits, MessageFlags
} = require('discord.js');

const db = require('./database');
const embeds = require('../utils/embeds');
const log = require('../utils/logger');
const { canBotManageRole } = require('../utils/permissions');

const PREFIX = 'oscar_app:';
const MAX_TYPES = 10;
const MAX_QUESTIONS = 5;
const MAX_LABEL = 45;
const MAX_ANSWER = 1000;

// Types

const parseQuestions = raw =>
    String(raw).split('|').map(q => q.trim()).filter(Boolean);

function validateQuestions(questions) {
    if (!questions.length) return 'Add at least one question.';
    if (questions.length > MAX_QUESTIONS) return `A form can have up to ${MAX_QUESTIONS} questions.`;
    if (questions.some(q => q.length > MAX_LABEL)) return `Each question can be up to ${MAX_LABEL} characters.`;
    return null;
}

const listTypes = guildId => db.db.prepare('SELECT * FROM app_types WHERE guild_id=? ORDER BY name').all(guildId);

const getType = (guildId, name) =>
    db.db.prepare('SELECT * FROM app_types WHERE guild_id=? AND name=? COLLATE NOCASE').get(guildId, name) || null;

const getTypeById = id => db.db.prepare('SELECT * FROM app_types WHERE id=?').get(id) || null;

function createType({ guildId, name, questions, reviewChannelId, acceptRoleId = null }) {
    if (getType(guildId, name)) return 'exists';
    if (listTypes(guildId).length >= MAX_TYPES) return 'full';

    return db.db.prepare(
        'INSERT INTO app_types(guild_id, name, questions, review_channel_id, accept_role_id) VALUES(?,?,?,?,?)'
    ).run(guildId, name, JSON.stringify(questions), reviewChannelId, acceptRoleId).lastInsertRowid;
}

function deleteType(guildId, name) {
    const type = getType(guildId, name);
    if (!type) return false;

    db.db.prepare('DELETE FROM app_types WHERE id=?').run(type.id);
    return true;
}

const setOpen = (typeId, open) => db.db.prepare('UPDATE app_types SET open=? WHERE id=?').run(open ? 1 : 0, typeId);

const questionsOf = type => JSON.parse(type.questions);

// Reviewers

const listReviewers = guildId => db.db.prepare('SELECT role_id FROM app_reviewers WHERE guild_id=?').all(guildId).map(r => r.role_id);
const addReviewer = (guildId, roleId) => db.db.prepare('INSERT OR IGNORE INTO app_reviewers(guild_id, role_id) VALUES(?,?)').run(guildId, roleId).changes > 0;
const removeReviewer = (guildId, roleId) => db.db.prepare('DELETE FROM app_reviewers WHERE guild_id=? AND role_id=?').run(guildId, roleId).changes > 0;

function isReviewer(member) {
    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
    const roles = listReviewers(member.guild.id);
    return roles.some(id => member.roles.cache.has(id));
}

// Submissions

const getSubmission = id => db.db.prepare('SELECT * FROM app_submissions WHERE id=?').get(id) || null;

const pendingFor = (guildId, typeId, userId) =>
    db.db.prepare("SELECT id FROM app_submissions WHERE guild_id=? AND type_id=? AND user_id=? AND status='pending'").get(guildId, typeId, userId) || null;

function submit({ guildId, typeId, userId, answers }, now = Date.now()) {
    return db.db.prepare(
        'INSERT INTO app_submissions(guild_id, type_id, user_id, answers, created_at) VALUES(?,?,?,?,?)'
    ).run(guildId, typeId, userId, JSON.stringify(answers), now).lastInsertRowid;
}

function decide(id, status, reviewerId, note = null, now = Date.now()) {
    return db.db.prepare(
        "UPDATE app_submissions SET status=?, reviewer_id=?, review_note=?, decided_at=? WHERE id=? AND status='pending'"
    ).run(status, reviewerId, note, now, id).changes > 0;
}

const history = (guildId, userId, limit = 10) =>
    db.db.prepare(
        `SELECT s.id, s.status, s.created_at, t.name AS type_name
           FROM app_submissions s LEFT JOIN app_types t ON t.id = s.type_id
          WHERE s.guild_id=? AND s.user_id=? ORDER BY s.created_at DESC LIMIT ?`
    ).all(guildId, userId, limit);

// Messages

function buildPanel(type) {
    const questions = questionsOf(type);

    return {
        embeds: [embeds.card({
            title: type.name,
            description: `Press the button to apply. The form has ${questions.length} question${questions.length === 1 ? '' : 's'}.`
        })],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`${PREFIX}apply:${type.id}`).setLabel('Apply').setStyle(ButtonStyle.Primary)
        )],
        allowedMentions: { parse: [] }
    };
}

function buildReview(submission, type) {
    const questions = questionsOf(type);
    const answers = JSON.parse(submission.answers);
    const pending = submission.status === 'pending';

    const embed = embeds.card({
        title: `${type.name} - application #${submission.id}`,
        description: `Applicant: <@${submission.user_id}>`,
        color: submission.status === 'approved' ? embeds.COLORS.success : submission.status === 'rejected' ? embeds.COLORS.danger : undefined,
        fields: [
            ...questions.map((q, i) => ({ name: q, value: (answers[i] || 'No answer').slice(0, MAX_ANSWER), inline: false })),
            ...(!pending ? [{
                name: submission.status === 'approved' ? 'Approved' : 'Rejected',
                value: `By <@${submission.reviewer_id}>${submission.review_note ? `\n${submission.review_note}` : ''}`,
                inline: false
            }] : [])
        ]
    });

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`${PREFIX}approve:${submission.id}`).setLabel('Approve').setStyle(ButtonStyle.Success).setDisabled(!pending),
        new ButtonBuilder().setCustomId(`${PREFIX}reject:${submission.id}`).setLabel('Reject').setStyle(ButtonStyle.Danger).setDisabled(!pending)
    );

    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

function buildForm(type) {
    const modal = new ModalBuilder().setCustomId(`${PREFIX}form:${type.id}`).setTitle(type.name.slice(0, 45));

    questionsOf(type).forEach((question, i) => {
        modal.addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder()
                .setCustomId(`q${i}`)
                .setLabel(question.slice(0, MAX_LABEL))
                .setStyle(TextInputStyle.Paragraph)
                .setMaxLength(MAX_ANSWER)
                .setRequired(true)
        ));
    });

    return modal;
}

function buildRejectModal(submissionId) {
    return new ModalBuilder().setCustomId(`${PREFIX}reason:${submissionId}`).setTitle('Reject application').addComponents(
        new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('reason').setLabel('Reason (optional)').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false)
        )
    );
}

// Interactions

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

async function notifyApplicant(client, userId, text) {
    try {
        const user = await client.users.fetch(userId);
        await user.send(text);
        return true;
    } catch {
        return false;
    }
}

async function startApplication(interaction, typeId) {
    const type = getTypeById(typeId);

    if (!type || type.guild_id !== interaction.guildId) return interaction.reply(ephemeral('This application is no longer available.'));
    if (!type.open) return interaction.reply(ephemeral('Applications are closed right now.'));
    if (pendingFor(interaction.guildId, type.id, interaction.user.id)) {
        return interaction.reply(ephemeral('You already have an application waiting for review.'));
    }

    return interaction.showModal(buildForm(type));
}

async function receiveForm(interaction, typeId) {
    const type = getTypeById(typeId);

    if (!type || type.guild_id !== interaction.guildId) return interaction.reply(ephemeral('This application is no longer available.'));
    if (!type.open) return interaction.reply(ephemeral('Applications are closed right now.'));
    if (pendingFor(interaction.guildId, type.id, interaction.user.id)) {
        return interaction.reply(ephemeral('You already have an application waiting for review.'));
    }

    const channel = type.review_channel_id
        ? (interaction.guild.channels.cache.get(type.review_channel_id) ?? await interaction.guild.channels.fetch(type.review_channel_id).catch(() => null))
        : null;

    if (!channel) return interaction.reply(ephemeral('The review channel is missing. Tell a staff member.'));

    const answers = questionsOf(type).map((_, i) => interaction.fields.getTextInputValue(`q${i}`).trim());
    const id = submit({ guildId: interaction.guildId, typeId: type.id, userId: interaction.user.id, answers });

    try {
        const sent = await channel.send(buildReview(getSubmission(id), type));
        db.db.prepare('UPDATE app_submissions SET message_id=? WHERE id=?').run(sent.id, id);
    } catch (error) {
        // Nobody could review it, so do not leave a ghost pending entry.
        db.db.prepare('DELETE FROM app_submissions WHERE id=?').run(id);
        log.warn(`Could not post application in ${interaction.guild.name}`, { error: error.message });
        return interaction.reply(ephemeral('Your application could not be delivered. Tell a staff member.'));
    }

    return interaction.reply(ephemeral('Your application was sent. You will get a message when it has been reviewed.'));
}

async function finish(interaction, submission, status, note) {
    const type = getTypeById(submission.type_id);

    if (!decide(submission.id, status, interaction.user.id, note)) {
        return interaction.reply(ephemeral('This application has already been reviewed.'));
    }

    const updated = getSubmission(submission.id);
    let roleNote = '';

    if (status === 'approved' && type?.accept_role_id) {
        const role = interaction.guild.roles.cache.get(type.accept_role_id);
        const member = await interaction.guild.members.fetch(submission.user_id).catch(() => null);

        if (role && member) {
            const check = await canBotManageRole(interaction.guild, role);
            if (check.ok) {
                await member.roles.add(role, `Application #${submission.id} approved`).catch(() => { roleNote = ' The role could not be assigned.'; });
            } else {
                roleNote = ' The role could not be assigned because of my permissions.';
            }
        } else if (!member) {
            roleNote = ' The applicant is no longer in the server.';
        }
    }

    const typeName = type?.name ?? 'application';
    const dmText = status === 'approved'
        ? `Your ${typeName} application in ${interaction.guild.name} was approved.${note ? `\n${note}` : ''}`
        : `Your ${typeName} application in ${interaction.guild.name} was not accepted.${note ? `\nReason: ${note}` : ''}`;

    const dmSent = await notifyApplicant(interaction.client, submission.user_id, dmText);

    const payload = type ? buildReview(updated, type) : { components: [] };

    // Works for both the Approve button and the rejection-reason form,
    // since the form was opened from the review message.
    await interaction.update(payload);

    const suffix = `${dmSent ? '' : ' The applicant has direct messages closed, so they were not notified.'}${roleNote}`;

    return interaction.followUp(ephemeral(`Application #${submission.id} ${status}.${suffix}`)).catch(() => {});
}

async function handle(interaction) {
    const [, action, rawId] = interaction.customId.split(':');
    const id = Number(rawId);

    if (!interaction.guild) return interaction.reply(ephemeral('This only works in a server.'));

    if (interaction.isButton() && action === 'apply') return startApplication(interaction, id);
    if (interaction.isModalSubmit() && action === 'form') return receiveForm(interaction, id);

    // Everything below is a reviewer action.
    const submission = getSubmission(id);

    if (!submission || submission.guild_id !== interaction.guildId) {
        return interaction.reply(ephemeral('This application no longer exists.'));
    }

    if (!isReviewer(interaction.member)) {
        return interaction.reply(ephemeral('Only reviewers can do this.'));
    }

    if (interaction.isButton() && action === 'approve') return finish(interaction, submission, 'approved', null);
    if (interaction.isButton() && action === 'reject') return interaction.showModal(buildRejectModal(submission.id));
    if (interaction.isModalSubmit() && action === 'reason') {
        const note = interaction.fields.getTextInputValue('reason').trim() || null;
        return finish(interaction, submission, 'rejected', note);
    }

    return interaction.reply(ephemeral('That action is not available.'));
}

module.exports = {
    PREFIX, MAX_TYPES, MAX_QUESTIONS, MAX_LABEL,
    parseQuestions, validateQuestions, listTypes, getType, getTypeById, createType, deleteType, setOpen, questionsOf,
    listReviewers, addReviewer, removeReviewer, isReviewer,
    getSubmission, pendingFor, submit, decide, history,
    buildPanel, buildReview, buildForm, handle
};
