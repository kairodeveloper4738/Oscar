'use strict';

// CUSTOM EMBEDS
//
// /embed create and /embed edit open a form. The form submission is
// handled here, so the form works whenever it is opened.

const {
    ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
    PermissionFlagsBits, MessageFlags
} = require('discord.js');

const embeds = require('../utils/embeds');

const PREFIX = 'oscar_embed:';
const LIMITS = { title: 256, description: 4000, color: 7, url: 500 };

const ephemeral = content => ({ content, flags: MessageFlags.Ephemeral });

function parseColor(input) {
    const text = (input ?? '').trim().replace(/^#/, '');
    if (!text) return { ok: true, value: undefined };
    if (!/^[0-9a-f]{6}$/i.test(text)) return { ok: false };
    return { ok: true, value: parseInt(text, 16) };
}

function parseUrl(input) {
    const text = (input ?? '').trim();
    if (!text) return { ok: true, value: undefined };

    try {
        const url = new URL(text);
        return url.protocol === 'https:' && text.length <= LIMITS.url ? { ok: true, value: text } : { ok: false };
    } catch {
        return { ok: false };
    }
}

/** Returns { embed } or { error } for the five form values. */
function build({ title, description, color, image, thumbnail }) {
    const t = (title ?? '').trim();
    const d = (description ?? '').trim();

    if (!t && !d) return { error: 'Add a title or a description.' };
    if (t.length > LIMITS.title) return { error: `The title can be up to ${LIMITS.title} characters.` };
    if (d.length > LIMITS.description) return { error: `The description can be up to ${LIMITS.description} characters.` };

    const c = parseColor(color);
    if (!c.ok) return { error: 'The colour must be a hex code such as #5865F2.' };

    const i = parseUrl(image);
    if (!i.ok) return { error: 'The image must be a link starting with https://.' };

    const th = parseUrl(thumbnail);
    if (!th.ok) return { error: 'The thumbnail must be a link starting with https://.' };

    const embed = embeds.base(c.value === undefined ? {} : { color: c.value });
    if (t) embed.setTitle(t);
    if (d) embed.setDescription(d);
    if (i.value) embed.setImage(i.value);
    if (th.value) embed.setThumbnail(th.value);

    return { embed };
}

function buildForm(customId, titleText, existing = {}) {
    const input = (id, label, style, { required = false, max, value } = {}) => {
        const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required);
        if (max) field.setMaxLength(max);
        if (value) field.setValue(String(value).slice(0, max ?? 4000));
        return new ActionRowBuilder().addComponents(field);
    };

    return new ModalBuilder().setCustomId(customId).setTitle(titleText).addComponents(
        input('title', 'Title', TextInputStyle.Short, { max: LIMITS.title, value: existing.title }),
        input('description', 'Description', TextInputStyle.Paragraph, { max: LIMITS.description, value: existing.description }),
        input('color', 'Colour (hex, optional)', TextInputStyle.Short, { max: LIMITS.color, value: existing.color }),
        input('image', 'Image link (optional)', TextInputStyle.Short, { max: LIMITS.url, value: existing.image }),
        input('thumbnail', 'Thumbnail link (optional)', TextInputStyle.Short, { max: LIMITS.url, value: existing.thumbnail })
    );
}

const newForm = channelId => buildForm(`${PREFIX}new:${channelId}`, 'Create embed');

function editForm(channelId, message) {
    const old = message.embeds[0];

    return buildForm(`${PREFIX}edit:${channelId}:${message.id}`, 'Edit embed', {
        title: old?.title,
        description: old?.description,
        color: old?.color ? `#${old.color.toString(16).padStart(6, '0')}` : undefined,
        image: old?.image?.url,
        thumbnail: old?.thumbnail?.url
    });
}

/** "https://discord.com/channels/g/c/m" or a bare message ID. */
function parseMessageRef(input, fallbackChannelId) {
    const text = (input ?? '').trim();
    const link = /channels\/\d+\/(\d+)\/(\d+)/.exec(text);
    if (link) return { channelId: link[1], messageId: link[2] };
    if (/^\d{17,20}$/.test(text)) return { channelId: fallbackChannelId, messageId: text };
    return null;
}

async function handle(interaction) {
    const [, action, channelId, messageId] = interaction.customId.split(':');

    if (!interaction.guild) return interaction.reply(ephemeral('This only works in a server.'));

    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.reply(ephemeral('You need the Manage Messages permission to do this.'));
    }

    const channel = interaction.guild.channels.cache.get(channelId) ?? await interaction.guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return interaction.reply(ephemeral('That channel no longer exists.'));

    const mine = channel.permissionsFor(interaction.guild.members.me);
    if (!mine?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
        return interaction.reply(ephemeral(`I need View Channel, Send Messages and Embed Links in ${channel}.`));
    }

    const built = build({
        title: interaction.fields.getTextInputValue('title'),
        description: interaction.fields.getTextInputValue('description'),
        color: interaction.fields.getTextInputValue('color'),
        image: interaction.fields.getTextInputValue('image'),
        thumbnail: interaction.fields.getTextInputValue('thumbnail')
    });

    if (built.error) return interaction.reply(ephemeral(built.error));

    if (action === 'edit') {
        const message = await channel.messages.fetch(messageId).catch(() => null);

        if (!message || message.author.id !== interaction.client.user.id) {
            return interaction.reply(ephemeral('I can only edit embeds that I sent.'));
        }

        await message.edit({ embeds: [built.embed], allowedMentions: { parse: [] } });
        return interaction.reply(ephemeral('Embed updated.'));
    }

    await channel.send({ embeds: [built.embed], allowedMentions: { parse: [] } });
    return interaction.reply(ephemeral(`Embed sent in ${channel}.`));
}

module.exports = { PREFIX, LIMITS, parseColor, parseUrl, build, newForm, editForm, parseMessageRef, handle };
