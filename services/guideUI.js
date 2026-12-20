'use strict';

// /guide: a short page for every feature, written for the person reading it.
// Members only see what is for them. Staff see everything, with a button to set
// up the features Oscar can switch on by itself.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
    PermissionFlagsBits, MessageFlags
} = require('discord.js');
const embeds = require('../utils/embeds');
const setupActions = require('./setupActions');
const featureStatus = require('./featureStatus');
const { byId, visibleTo } = require('./features');

const PREFIX = 'oscar_guide:';
const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

const AUDIENCE = { members: 'Everyone', both: 'Everyone, with staff controls', staff: 'Staff' };
const STATE_TEXT = { on: 'On', always: 'Always on', off: 'Not set up yet', unknown: 'Set up with its own command' };

const staffCheck = interaction => !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);

function menu(staff, currentId) {
    return new StringSelectMenuBuilder().setCustomId(`${PREFIX}pick`).setPlaceholder('Choose a feature')
        .addOptions(visibleTo(staff).map(f => new StringSelectMenuOptionBuilder()
            .setLabel(f.name).setValue(f.id).setDescription(cut(f.summary, 100)).setDefault(f.id === currentId)));
}

function overview(staff) {
    const lines = visibleTo(staff).map(f => `**${f.name}:** ${f.summary}`);

    return {
        embeds: [embeds.card({
            title: 'Guide',
            description: `${lines.join('\n')}\n\nChoose a feature below to read how it works.`
        })],
        components: [new ActionRowBuilder().addComponents(menu(staff, null))]
    };
}

function page(feature, guild, staff) {
    const commands = feature.commands.filter(c => !['hello', 'test'].includes(c)).map(c => `\`/${c}\``);
    const shown = commands.slice(0, 12).join(' ');
    const more = commands.length > 12 ? ` and ${commands.length - 12} more` : '';

    const fields = [{ name: 'How to use it', value: feature.guide.how.map(line => `• ${line}`).join('\n') }];
    if (commands.length) fields.push({ name: 'Commands', value: shown + more });
    fields.push({ name: 'Who it is for', value: AUDIENCE[feature.audience], inline: true });

    let state = null;
    if (staff && guild) {
        state = featureStatus.stateOf(guild, feature);
        fields.push({ name: 'In this server', value: STATE_TEXT[state], inline: true });
    }

    const rows = [new ActionRowBuilder().addComponents(menu(staff, feature.id))];

    const canSetUp = staff && state === 'off' && setupActions.canAutoSetUp(feature.id);
    rows.push(new ActionRowBuilder().addComponents(
        ...(canSetUp ? [new ButtonBuilder().setCustomId(`${PREFIX}setup:${feature.id}`).setLabel('Set it up for me').setStyle(ButtonStyle.Success)] : []),
        new ButtonBuilder().setCustomId(`${PREFIX}home`).setLabel('All features').setStyle(ButtonStyle.Secondary)
    ));

    return {
        embeds: [embeds.card({ title: feature.name, description: `${feature.summary}\n\n${feature.guide.what}`, fields })],
        components: rows
    };
}

async function open(interaction, featureId = null) {
    const staff = staffCheck(interaction);
    const feature = featureId ? byId(featureId) : null;

    if (feature && !visibleTo(staff).includes(feature)) {
        return interaction.reply(ephemeral('That feature is for staff, so there is no page for it here.'));
    }

    const payload = feature ? page(feature, interaction.guild, staff) : overview(staff);
    return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

async function handle(interaction) {
    const staff = staffCheck(interaction);
    const [, action, extra] = interaction.customId.split(':');

    if (action === 'home') return interaction.update(overview(staff));

    if (action === 'pick') {
        const feature = byId(interaction.values[0]);
        if (!feature || !visibleTo(staff).includes(feature)) return interaction.reply(ephemeral('That page is not available.'));
        return interaction.update(page(feature, interaction.guild, staff));
    }

    if (action === 'setup') {
        if (!staff) return interaction.reply(ephemeral('You need the Manage Server permission to do that.'));

        const feature = byId(extra);
        if (!feature || !setupActions.canAutoSetUp(feature.id)) return interaction.reply(ephemeral('I cannot set that one up for you.'));

        await interaction.deferUpdate();
        const result = await setupActions.run(feature.id, interaction.guild);
        return interaction.editReply({ ...page(feature, interaction.guild, staff), content: result.text });
    }

    return interaction.reply(ephemeral('That option is no longer available.'));
}

module.exports = { PREFIX, overview, page, open, handle };
