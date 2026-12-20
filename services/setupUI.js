'use strict';

// /setup: the one-minute setup wizard and the checkup. Every control has a custom
// ID that starts with "oscar_setup:", so it keeps working after a restart.

const {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
    PermissionFlagsBits, MessageFlags
} = require('discord.js');
const embeds = require('../utils/embeds');
const featureSettings = require('./featureSettings');
const profile = require('./serverProfile');
const setupActions = require('./setupActions');
const featureStatus = require('./featureStatus');
const { SIZES, TYPES, FEATURES, recommended } = require('./features');

const PREFIX = 'oscar_setup:';
const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

const show = (interaction, payload) =>
    (interaction.isMessageComponent?.() || interaction.isFromMessage?.())
        ? interaction.update(payload)
        : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });

const button = (action, label, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`${PREFIX}${action}`).setLabel(label).setStyle(style);

// The features the wizard offers. The help feature is always there, so it is not a choice.
const choices = () => FEATURES.filter(f => f.id !== 'help');

function selection(guild, current) {
    const saved = featureSettings.get(guild.id, 'setup', 'selection', null);
    const valid = ids => ids.filter(id => choices().some(f => f.id === id));
    if (Array.isArray(saved)) return valid(saved);
    return recommended(current.size.id, current.type?.id ?? null).map(f => f.id).filter(id => choices().some(f => f.id === id));
}

function startScreen(guild, note = null) {
    const current = profile.get(guild);

    const type = new StringSelectMenuBuilder().setCustomId(`${PREFIX}type`).setPlaceholder('What kind of server is this?')
        .addOptions(TYPES.map(t => new StringSelectMenuOptionBuilder().setLabel(t.label).setDescription(t.hint.slice(0, 100)).setValue(t.id).setDefault(current.type?.id === t.id)));

    const size = new StringSelectMenuBuilder().setCustomId(`${PREFIX}size`).setPlaceholder('Does the size look wrong? Change it')
        .addOptions([
            new StringSelectMenuOptionBuilder().setLabel(`Automatic (${current.auto.label})`).setDescription('Use the member count.').setValue('auto').setDefault(!current.overridden),
            ...SIZES.map(s => new StringSelectMenuOptionBuilder().setLabel(s.label).setDescription(s.hint.slice(0, 100)).setValue(s.id).setDefault(current.overridden && current.size.id === s.id))
        ]);

    return {
        content: note ?? undefined,
        embeds: [embeds.card({
            title: 'Set up Oscar',
            description: `**${guild.name}** has ${current.memberCount.toLocaleString('en-US')} member${current.memberCount === 1 ? '' : 's'}, so I treat it as a **${current.size.label}** server. ${current.size.hint}\n\n` +
                'Tell me what kind of server it is and I will suggest what to turn on. It takes about a minute, and you can run it again any time.'
        })],
        components: [new ActionRowBuilder().addComponents(type), new ActionRowBuilder().addComponents(size)]
    };
}

function pickScreen(guild, note = null) {
    const current = profile.get(guild);
    const chosen = new Set(selection(guild, current));

    const menu = new StringSelectMenuBuilder().setCustomId(`${PREFIX}pick`).setPlaceholder('Choose what to set up').setMinValues(0).setMaxValues(choices().length)
        .addOptions(choices().map(f => new StringSelectMenuOptionBuilder()
            .setLabel(f.name).setValue(f.id).setDefault(chosen.has(f.id))
            .setDescription(cut(setupActions.canAutoSetUp(f.id) ? `Set up now. ${f.summary}` : f.summary, 100))));

    return {
        content: note ?? undefined,
        embeds: [embeds.card({
            title: `A good start for a ${current.size.label.toLowerCase()} ${current.type?.label.toLowerCase() ?? ''} server`.replace(/\s+/g, ' '),
            description: 'The features I suggest are already ticked. Change them if you like, then press **Apply**.\n\n' +
                'The ones marked "Set up now" I switch on myself. For the others I will tell you the one command to run.'
        })],
        components: [
            new ActionRowBuilder().addComponents(menu),
            new ActionRowBuilder().addComponents(button('apply', 'Apply', ButtonStyle.Success), button('back', 'Back'))
        ]
    };
}

async function apply(guild) {
    const current = profile.get(guild);
    const chosen = selection(guild, current).map(id => FEATURES.find(f => f.id === id)).filter(Boolean);

    const done = [];
    const next = [];

    for (const feature of chosen) {
        if (setupActions.canAutoSetUp(feature.id)) {
            const result = await setupActions.run(feature.id, guild);
            (result.ok ? done : next).push(result.ok ? `**${feature.name}:** ${result.text}` : `**${feature.name}:** ${result.text}`);
        } else if (feature.kind === 'command') {
            next.push(`**${feature.name}:** ${feature.setup ? `run ${feature.setup}` : 'set it up on the Oscar dashboard'}`);
        }
    }

    profile.markSetupDone(guild.id);

    return {
        embeds: [embeds.card({
            title: 'Setup finished',
            description: (done.length ? `**Done**\n${done.join('\n')}\n\n` : '') +
                (next.length ? `**Next**\n${next.join('\n')}\n\n` : '') +
                'Read about any feature with `/guide`, and check that everything is working with `/setup checkup`.'
        })],
        components: [new ActionRowBuilder().addComponents(button('checkup', 'Run the checkup'), button('back', 'Start again'))]
    };
}

const STATE_TEXT = {
    on: 'On',
    always: 'Always on',
    off: 'Not set up yet',
    unknown: 'Check it in its own command'
};

function checkupScreen(guild) {
    const rows = featureStatus.checkup(guild);
    const problems = rows.filter(r => r.missing.length).length;
    const notSet = rows.filter(r => r.state === 'off').length;

    const lines = rows.map(({ feature, state, missing }) => {
        const where = (state === 'off' || state === 'unknown') ? (feature.setup ? ` Run ${feature.setup}.` : ' Set it up on the Oscar dashboard.') : '';
        const warn = missing.length ? `\n  Needs attention: I am missing ${missing.join(', ')}.` : '';
        return `**${feature.name}:** ${STATE_TEXT[state]}.${where}${warn}`;
    });

    return {
        embeds: [embeds.card({
            title: 'Checkup',
            description: `${lines.join('\n')}\n\n${problems ? `${problems} feature${problems === 1 ? ' needs' : 's need'} attention. ` : 'Oscar has the permissions it needs. '}${notSet ? `${notSet} not set up yet.` : ''}`.trim()
        })],
        components: [new ActionRowBuilder().addComponents(button('back', 'Back to setup'))]
    };
}

const isStaff = interaction => interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);

async function start(interaction) {
    if (!interaction.inGuild()) return interaction.reply(ephemeral('This only works in a server.'));
    if (!isStaff(interaction)) return interaction.reply(ephemeral('You need the Manage Server permission to set up Oscar.'));
    return interaction.reply({ ...startScreen(interaction.guild), flags: MessageFlags.Ephemeral });
}

async function showCheckup(interaction) {
    if (!interaction.inGuild()) return interaction.reply(ephemeral('This only works in a server.'));
    if (!isStaff(interaction)) return interaction.reply(ephemeral('You need the Manage Server permission to run the checkup.'));
    return interaction.reply({ ...checkupScreen(interaction.guild), flags: MessageFlags.Ephemeral });
}

async function handle(interaction) {
    if (!interaction.guild) return interaction.reply(ephemeral('This only works in a server.'));
    if (!isStaff(interaction)) return interaction.reply(ephemeral('You need the Manage Server permission to set up Oscar.'));

    const action = interaction.customId.slice(PREFIX.length);
    const guild = interaction.guild;

    switch (action) {
        case 'type':
            profile.setType(guild.id, interaction.values[0]);
            featureSettings.remove(guild.id, 'setup', 'selection');
            return show(interaction, pickScreen(guild));

        case 'size':
            profile.setSize(guild.id, interaction.values[0] === 'auto' ? null : interaction.values[0]);
            featureSettings.remove(guild.id, 'setup', 'selection');
            return show(interaction, profile.get(guild).type ? pickScreen(guild) : startScreen(guild, 'Size saved. Now choose the kind of server.'));

        case 'pick':
            featureSettings.set(guild.id, 'setup', 'selection', interaction.values);
            return show(interaction, pickScreen(guild));

        case 'apply':
            await interaction.deferUpdate();
            return interaction.editReply(await apply(guild));

        case 'checkup': return show(interaction, checkupScreen(guild));
        case 'back': return show(interaction, startScreen(guild));
        default: return interaction.reply(ephemeral('That option is no longer available.'));
    }
}

module.exports = { PREFIX, startScreen, pickScreen, checkupScreen, apply, start, showCheckup, handle };
