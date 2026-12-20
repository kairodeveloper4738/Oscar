(() => {
    'use strict';

    // replaceChildren() turns an array or null into the text "[object ...]" or "null".
    // Flatten lists and skip empty values, so every page can pass lists of elements.
    const nativeReplace = Element.prototype.replaceChildren;
    Element.prototype.replaceChildren = function (...kids) {
        return nativeReplace.apply(this, kids.flat(Infinity).filter(kid => kid !== null && kid !== undefined && kid !== false));
    };

    // ---------- look: theme and accent colour, remembered in this browser ----------

    const ACCENTS = {
        gold: ['Gold', '#d4af37', '#17130a'], blue: ['Blue', '#3b82f6', '#ffffff'], green: ['Green', '#22a06b', '#ffffff'],
        teal: ['Teal', '#14a3a3', '#ffffff'], orange: ['Orange', '#f08c00', '#1a1100'], red: ['Red', '#e5484d', '#ffffff']
    };
    const look = (() => {
        try { return { theme: localStorage.getItem('oscar.theme') || 'dark', accent: localStorage.getItem('oscar.accent') || 'gold' }; }
        catch { return { theme: 'dark', accent: 'gold' }; }
    })();
    function applyLook() {
        const dark = look.theme === 'dark' || (look.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        const [, color, ink] = ACCENTS[look.accent] || ACCENTS.gold;
        document.documentElement.style.setProperty('--accent', color);
        document.documentElement.style.setProperty('--accent-text', ink);
        try { localStorage.setItem('oscar.theme', look.theme); localStorage.setItem('oscar.accent', look.accent); } catch { /* private mode */ }
    }
    applyLook();
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => look.theme === 'system' && applyLook());

    const root = document.getElementById('app');
    const botName = root.dataset.bot || 'Oscar';
    let me = null;
    let current = null; // { id, meta, name }

    // ---------- small helpers ----------

    function h(tag, props = {}, ...kids) {
        const el = document.createElement(tag);
        for (const [key, value] of Object.entries(props || {})) {
            if (value === null || value === undefined || value === false) continue;
            if (key === 'class') el.className = value;
            else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
            else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') el[key] = value;
            else el.setAttribute(key, value === true ? '' : value);
        }
        const add = kid => {
            if (kid === null || kid === undefined || kid === false) return;
            if (Array.isArray(kid)) return kid.forEach(add);
            el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
        };
        kids.forEach(add);
        return el;
    }

    async function api(method, path, body) {
        const response = await fetch(`/dashboard/api/${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', ...(me ? { 'X-CSRF-Token': me.csrf } : {}) },
            body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
            credentials: 'same-origin'
        });
        let data = {};
        try { data = await response.json(); } catch { /* empty body */ }
        if (response.status === 401) { location.href = '/dashboard'; throw new Error('Signed out'); }
        if (!response.ok) {
            const message = data.errors?.join(' ') || data.error || 'Something went wrong.';
            throw new Error(message);
        }
        return data;
    }

    // ---------- unsaved changes ----------
    // Pages with a save bar are watched: the bar appears when something changes,
    // one button saves everything on the page, and leaving warns first.

    const form = { dirty: false, bar: null, save: null, savers: [] };
    const resetForm = () => { form.dirty = false; form.bar = null; form.save = null; form.savers = []; };
    function markDirty() {
        if (!form.bar || document.querySelector('.overlay')) return;
        form.dirty = true;
        form.bar.classList.add('show');
    }
    root.addEventListener('input', event => { if (!event.target.closest?.('.search, [data-nodirty]')) markDirty(); }, true);
    root.addEventListener('change', event => { if (!event.target.closest?.('.search, [data-nodirty]')) markDirty(); }, true);
    window.addEventListener('beforeunload', event => { if (form.dirty) { event.preventDefault(); event.returnValue = ''; } });
    document.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && form.bar) { event.preventDefault(); if (form.dirty) form.save(); }
    });

    let toastTimer = null;
    function toast(message, isError = false) {
        document.querySelectorAll('.toast').forEach(t => t.remove());
        const el = h('div', { class: `toast${isError ? ' error' : ''}` }, message);
        document.body.append(el);
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.remove(), isError ? 6000 : 2600);
    }

    function go(path) {
        history.pushState({}, '', path);
        render();
    }
    document.addEventListener('click', event => {
        const link = event.target.closest('a[data-link]');
        if (!link || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        if (form.dirty && !confirm('You have unsaved changes. Leave without saving?')) return;
        go(link.getAttribute('href'));
    });
    window.addEventListener('popstate', render);

    // ---------- form pieces ----------

    const field = (label, control, help) => h('div', { class: 'field' }, label ? h('label', {}, label) : null, control, help ? h('div', { class: 'help' }, help) : null);

    function toggle(value, onChange) {
        return h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: !!value, onchange: e => onChange(e.target.checked) }), h('span'));
    }
    const toggleRow = (title, desc, value, onChange) =>
        h('div', { class: 'toggle-row' }, h('div', {}, h('strong', {}, title), desc ? h('p', {}, desc) : null), toggle(value, onChange));

    const text = (value, onChange, opts = {}) =>
        h('input', { type: opts.type || 'text', value: value ?? '', placeholder: opts.placeholder || '', maxlength: opts.max, oninput: e => onChange(e.target.value) });
    const area = (value, onChange, opts = {}) =>
        h('textarea', { rows: opts.rows || 4, maxlength: opts.max, placeholder: opts.placeholder || '', oninput: e => onChange(e.target.value) }, value ?? '');

    function select(options, value, onChange) {
        const el = h('select', { onchange: e => onChange(e.target.value) },
            options.map(o => h('option', { value: o.value, selected: String(o.value) === String(value ?? '') }, o.label)));
        return el;
    }
    const channelPicker = (list, value, onChange, none = 'Not set') =>
        select([{ value: '', label: none }, ...list.map(c => ({ value: c.id, label: `# ${c.name}` }))], value, onChange);
    const categoryPicker = (list, value, onChange, none = 'No category') =>
        select([{ value: '', label: none }, ...list.map(c => ({ value: c.id, label: c.name }))], value, onChange);

    function rolePicker(roles, ids, onChange, max = 30) {
        const wrap = h('div');
        const draw = () => {
            wrap.replaceChildren(
                h('div', { class: 'chips' }, ids.map(id => {
                    const role = roles.find(r => r.id === id);
                    return h('span', { class: 'chip' },
                        h('i', { class: 'dot', style: role?.color ? `background:${role.color}` : '' }),
                        role ? role.name : 'Deleted role',
                        h('button', { type: 'button', title: 'Remove', onclick: () => { ids.splice(ids.indexOf(id), 1); onChange(ids); draw(); } }, '×'));
                })),
                ids.length >= max ? h('div', { class: 'help' }, `You can pick up to ${max}.`) :
                    select([{ value: '', label: 'Add a role…' }, ...roles.filter(r => !ids.includes(r.id)).map(r => ({ value: r.id, label: r.name }))], '',
                        value => { if (value) { ids.push(value); onChange(ids); draw(); } })
            );
        };
        draw();
        return wrap;
    }

    function saveBar(onSave, label = 'Save changes') {
        const idle = 'You have unsaved changes';
        const msg = h('span', { class: 'msg' }, idle);
        const discard = h('button', { class: 'btn ghost', type: 'button' }, 'Discard');
        const button = h('button', { class: 'btn', type: 'button' }, label);
        const bar = h('div', { class: 'savebar', role: 'status' }, msg, discard, button);

        form.bar = bar;
        form.save = async () => {
            if (button.disabled) return;
            button.disabled = discard.disabled = true;
            bar.classList.remove('error');
            msg.textContent = 'Saving…';
            try {
                await onSave?.();
                for (const saver of form.savers) await saver();
                form.dirty = false;
                bar.classList.add('done');
                msg.textContent = 'All changes saved';
                setTimeout(() => { if (!form.dirty) { bar.classList.remove('show', 'done'); msg.textContent = idle; } }, 1800);
            } catch (error) {
                bar.classList.add('error');
                msg.textContent = error.message;
                toast(error.message, true);
            } finally { button.disabled = discard.disabled = false; }
        };
        button.addEventListener('click', () => form.save());
        discard.addEventListener('click', () => { form.dirty = false; render(); });
        return bar;
    }

    const card = (title, desc, ...body) =>
        h('section', { class: 'card' }, h('div', { class: 'head' }, h('div', {}, h('h2', {}, title), desc ? h('p', {}, desc) : null)), ...body);

    const initial = name => (name || '?').trim().charAt(0).toUpperCase();
    const avatar = (name, icon) => h('div', { class: 'avatar' }, icon ? h('img', { src: icon, alt: '' }) : initial(name));

    // ---------- landing and server list ----------

    function landing() {
        root.replaceChildren(h('div', { class: 'landing' }, h('div', { class: 'box' },
            h('div', { class: 'brand' }, botName.toUpperCase()),
            h('h1', {}, `Manage ${botName} from your browser`),
            h('p', { class: 'sub' }, 'Sign in with Discord to set up moderation, welcome messages, levels and tickets for your servers. No commands needed.'),
            h('a', { class: 'btn', href: '/dashboard/login' }, 'Sign in with Discord'))));
    }

    async function serverList() {
        root.replaceChildren(h('main', { class: 'main', style: 'margin:0 auto' }, h('p', { class: 'sub' }, 'Loading…')));
        const cards = me.guilds.length ? me.guilds.map(g => h('div', { class: 'srv' },
            h('div', { class: 'top' }, avatar(g.name, g.icon), h('div', { class: 'name' }, g.name)),
            g.installed
                ? h('a', { class: 'btn', 'data-link': '', href: `/dashboard/server/${g.id}` }, 'Manage')
                : h('a', { class: 'btn ghost', href: g.inviteUrl }, `Add ${botName}`)))
            : [h('div', { class: 'notice' }, 'You need the Manage Server permission in a server to configure it here.')];
        root.replaceChildren(h('main', { class: 'main', style: 'margin:0 auto' },
            h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' },
                h('div', { class: 'brand', style: 'padding:0' }, botName.toUpperCase()),
                h('div', { class: 'row' }, h('span', { class: 'help' }, me.user.name), h('button', { class: 'btn ghost small', onclick: logout }, 'Log out'))),
            h('h1', {}, 'Select a server'),
            h('p', { class: 'sub' }, `Servers where you can manage ${botName}.`),
            h('div', { class: 'servers' }, cards)));
    }

    async function logout() {
        await fetch('/dashboard/logout', { method: 'POST', headers: { 'X-CSRF-Token': me?.csrf || '' } });
        location.href = '/dashboard';
    }

    // ---------- more form pieces ----------

    const num = (value, onChange, opts = {}) =>
        h('input', { type: 'number', value: value ?? '', min: opts.min, max: opts.max, style: opts.width ? `width:${opts.width}px` : null, oninput: e => onChange(e.target.value === '' ? '' : Number(e.target.value)) });

    function channelChips(channels, ids, onChange, max = 25, placeholder = 'Add a channel…') {
        const wrap = h('div');
        const draw = () => {
            wrap.replaceChildren(
                h('div', { class: 'chips' }, ids.map(id => {
                    const channel = channels.find(c => c.id === id);
                    return h('span', { class: 'chip' }, channel ? `# ${channel.name}` : 'Deleted channel',
                        h('button', { type: 'button', title: 'Remove', onclick: () => { ids.splice(ids.indexOf(id), 1); onChange(ids); draw(); } }, '×'));
                })),
                ids.length >= max ? h('div', { class: 'help' }, `You can pick up to ${max}.`) :
                    select([{ value: '', label: placeholder }, ...channels.filter(c => !ids.includes(c.id)).map(c => ({ value: c.id, label: `# ${c.name}` }))], '',
                        value => { if (value) { ids.push(value); onChange(ids); draw(); } }));
        };
        draw();
        return wrap;
    }

    function pills(options, value, onChange, { filter = false } = {}) {
        const wrap = h('div', { class: 'pills' });
        const draw = () => wrap.replaceChildren(options.map(([id, label]) =>
            h('button', { type: 'button', class: `pillbtn${id === value ? ' active' : ''}`, onclick: () => { value = id; onChange(id); if (!filter) markDirty(); draw(); } }, label)));
        draw();
        return wrap;
    }

    // Saves a form section on its own and shows the result.
    async function run(button, work, done = 'Saved.') {
        if (button) button.disabled = true;
        try { const result = await work(); if (done) toast(done); return result; }
        catch (error) { toast(error.message, true); return null; }
        finally { if (button) button.disabled = false; }
    }

    const when = ms => ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
    const pad = n => String(n).padStart(2, '0');
    const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    function appearance() {
        const body = h('div', {});
        const draw = () => body.replaceChildren(
            field('Theme', pills([['dark', 'Dark'], ['light', 'Light'], ['system', 'Match my device']], look.theme, v => { look.theme = v; applyLook(); }, { filter: true })),
            field('Accent colour', h('div', { class: 'swatches' }, Object.entries(ACCENTS).map(([id, [name, color]]) =>
                h('button', { type: 'button', class: `swatch${look.accent === id ? ' active' : ''}`, title: name, 'aria-label': name, style: `background:${color}`, onclick: () => { look.accent = id; applyLook(); draw(); } }))),
                'Saved in this browser only.'));
        draw();
        modal('Appearance', body);
    }

    function modal(title, body) {
        const close = () => overlay.remove();
        const overlay = h('div', { class: 'overlay', onmousedown: e => { if (e.target === overlay) close(); } },
            h('div', { class: 'modal' }, h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:12px' }, h('h2', { style: 'margin:0' }, title), h('button', { class: 'btn ghost small', type: 'button', onclick: close }, 'Close')), body));
        document.body.append(overlay);
        return close;
    }

    // ---------- layout ----------

    const NAV = [
        ['', 'Dashboard'],
        ['commands', 'Commands'],
        ['general', 'General'],
        ['group', 'Moderation'],
        ['moderation', 'Warnings & words'],
        ['automod', 'AutoMod'],
        ['raid', 'Anti-raid'],
        ['honeypot', 'Honeypot'],
        ['logs', 'Logs'],
        ['group', 'Community'],
        ['welcome', 'Welcome & roles'],
        ['levels', 'Levels & starboard'],
        ['birthdays', 'Birthdays'],
        ['suggestions', 'Suggestions & feedback'],
        ['invites', 'Invite rewards'],
        ['staff', 'Staff activity'],
        ['group', 'Automation'],
        ['automessage', 'Auto Message'],
        ['autoresponder', 'Autoresponder'],
        ['voice', 'Voice rooms'],
        ['embeds', 'Embed messages'],
        ['rolemenus', 'Role menus'],
        ['tags', 'Tags'],
        ['sticky', 'Sticky messages'],
        ['group', 'Support'],
        ['tickets', 'Tickets']
    ];

    function shell(page, content) {
        const base = `/dashboard/server/${current.id}`;
        root.replaceChildren(h('div', { class: 'layout' },
            h('aside', { class: 'side' },
                h('div', { class: 'brand' }, botName.toUpperCase()),
                h('div', { class: 'server-chip' }, avatar(current.meta.name, current.meta.icon),
                    h('div', { style: 'min-width:0' }, h('div', { class: 'name' }, current.meta.name), h('a', { class: 'help', 'data-link': '', href: '/dashboard' }, 'Switch server'))),
                h('nav', { class: 'nav' }, NAV.map(([slug, label]) => slug === 'group' ? h('div', { class: 'group' }, label) :
                    h('a', { 'data-link': '', href: slug ? `${base}/${slug}` : base, class: slug === page ? 'active' : '' }, label))),
                h('div', { class: 'side-foot' }, h('span', {}, me.user.name), h('div', { class: 'row' }, h('button', { class: 'btn ghost small', type: 'button', onclick: appearance }, 'Appearance'), h('button', { class: 'btn ghost small', onclick: logout }, 'Log out')))),
            h('main', { class: 'main' }, content)));
        window.scrollTo(0, 0);
    }

    // ---------- pages ----------

    const WELCOME_HELP = 'You can use {user} to mention the member, {username} for their name and {server} for the server name.';

    // ---------- bot colour, in General ----------

    async function generalPage() {
        const { settings } = await api('GET', `guilds/${current.id}/settings`);
        const { appearance } = await api('GET', `guilds/${current.id}/appearance`);
        const d = { prefix: settings.prefix };
        const colour = { color: appearance.color, reset: false };
        const picker = h('input', { type: 'color', value: colour.color, oninput: e => { colour.color = e.target.value.toUpperCase(); colour.reset = false; hex.value = colour.color; } });
        const hex = h('input', { type: 'text', value: colour.color, maxlength: 7, style: 'width:120px', oninput: e => { colour.color = e.target.value; colour.reset = false; if (/^#[0-9a-f]{6}$/i.test(colour.color)) picker.value = colour.color; } });
        const swatches = h('div', { class: 'swatches' }, appearance.presets.map(p => h('button', { type: 'button', class: 'swatch', title: p.name, 'aria-label': p.name, style: `background:${p.hex}`, onclick: () => { colour.color = p.hex; colour.reset = false; picker.value = p.hex; hex.value = p.hex; markDirty(); } })));
        return [
            h('h1', {}, 'General'), h('p', { class: 'sub' }, 'Basic options for this server.'),
            card('Bot colour', 'The colour Oscar uses on embeds in this server. It does not change the dashboard, which has its own Appearance setting.',
                field('Pick a preset', swatches),
                field('Or choose any colour', h('div', { class: 'row' }, picker, hex, h('button', { class: 'btn ghost small', type: 'button', onclick: () => { colour.reset = true; colour.color = appearance.defaultColor; picker.value = colour.color; hex.value = colour.color; markDirty(); } }, 'Back to default')))),
            card('Text commands', 'Most things happen on this website or with slash commands. This is only for classic text commands.',
                field('Prefix', text(d.prefix, v => d.prefix = v, { max: 5, placeholder: 'Leave empty for ! and ?' }), 'Leave it empty and both ! and ? work.')),
            saveBar(async () => {
                await api('PUT', `guilds/${current.id}/settings`, d);
                await api('PUT', `guilds/${current.id}/appearance`, colour.reset ? { reset: true } : { color: colour.color });
            })
        ];
    }

    // ---------- birthdays ----------

    async function birthdaysPage() {
        const { birthdays: b } = await api('GET', `guilds/${current.id}/birthdays`);
        const d = { ...b };
        const { channels, roles } = current.meta;
        const zones = Array.from({ length: 27 }, (_, i) => i - 12).map(n => ({ value: n, label: `UTC${n >= 0 ? '+' : ''}${n}` }));
        return [
            h('h1', {}, 'Birthdays'), h('p', { class: 'sub' }, 'Members add their birthday with /birthday set. Oscar announces it and can give a role for the day.'),
            card('Announcements', null,
                field('Channel', channelPicker(channels, d.channelId, v => d.channelId = v, 'No announcements'), 'Leave it unset to turn announcements off.'),
                field('Birthday role', rolePicker1(roles.filter(r => !r.managed), d.roleId, v => d.roleId = v), 'Given for the day. Oscar’s role must be above it.'),
                field('Message', text(d.message, v => d.message = v, { max: 300, placeholder: b.defaultMessage }), 'You can use {user}, {username} and {server}.'),
                field('Server time zone', select(zones, d.utcOffset, v => d.utcOffset = Number(v)), 'Decides when the day starts.')),
            saveBar(async () => { await api('PUT', `guilds/${current.id}/birthdays`, d); })
        ];
    }

    // One role, as a plain list with an empty choice.
    const rolePicker1 = (roles, value, onChange) => select([{ value: '', label: 'No role' }, ...roles.map(r => ({ value: r.id, label: r.name }))], value, onChange);

    // ---------- suggestions and feedback ----------

    async function suggestionsPage() {
        const { suggestions: s } = await api('GET', `guilds/${current.id}/suggestions`);
        const d = { suggestionChannelId: s.suggestionChannelId, feedback: { ...s.feedback } };
        const { channels, roles } = current.meta;
        return [
            h('h1', {}, 'Suggestions & feedback'), h('p', { class: 'sub' }, 'Where members send ideas, and how Oscar gathers feedback.'),
            card('Suggestions', 'Members use /suggest. Staff approve or deny from the message.',
                field('Suggestions channel', channelPicker(channels, d.suggestionChannelId, v => d.suggestionChannelId = v, 'Suggestions off'))),
            card('Member feedback', 'Short ratings and comments about the server. Anonymous feedback stays anonymous.',
                toggleRow('Collect feedback', 'Needs an inbox channel.', d.feedback.enabled, v => d.feedback.enabled = v),
                field('Inbox channel', channelPicker(channels, d.feedback.inboxChannelId, v => d.feedback.inboxChannelId = v, 'Choose a channel'), 'Staff read and answer feedback here.'),
                field('Role to mention for new feedback', rolePicker1(roles.filter(r => !r.managed), d.feedback.pingRoleId, v => d.feedback.pingRoleId = v)),
                toggleRow('Welcome message with a feedback button', null, d.feedback.welcomeDm, v => d.feedback.welcomeDm = v),
                toggleRow('Occasional check-ins', 'Ask a few members how it is going.', d.feedback.checkins, v => d.feedback.checkins = v),
                toggleRow('Survey when someone leaves', 'One private question when a member leaves on their own.', d.feedback.exitSurvey, v => d.feedback.exitSurvey = v),
                field('Keep feedback for (days)', num(d.feedback.retentionDays, v => d.feedback.retentionDays = v, { min: 30, max: 730, width: 110 }))),
            saveBar(async () => { await api('PUT', `guilds/${current.id}/suggestions`, d); })
        ];
    }

    // ---------- voice rooms and temporary channels ----------

    async function voicePage() {
        const data = await api('GET', `guilds/${current.id}/voice`);
        const v = { ...data.voice, creatorChannelIds: [...data.voice.creatorChannelIds] };
        const t = { ...data.temp, types: [...data.temp.types] };
        const { channels, categories, roles, voiceChannels } = current.meta;
        const voices = voiceChannels || [];
        const kinds = [['text', 'Text channels'], ['forum', 'Forums'], ['announcement', 'Announcement channels']];
        return [
            h('h1', {}, 'Voice rooms'), h('p', { class: 'sub' }, 'Members join a channel and get a room of their own. They can also make temporary text channels.'),
            card('Join to create', 'When someone joins this voice channel, Oscar makes a room for them and moves them in. It is removed when empty.',
                field('Join to create channel', channelPicker(voices, v.hubChannelId, x => v.hubChannelId = x, 'Not set')),
                field('More creator channels', channelChips(voices, v.creatorChannelIds, x => v.creatorChannelIds = x, 10, 'Add a voice channel')),
                field('Category for new rooms', categoryPicker(categories, v.categoryId, x => v.categoryId = x, 'Same as the channel')),
                field('Room name', text(v.nameTemplate, x => v.nameTemplate = x, { max: 100, placeholder: "{username}'s room" }), 'You can use {username} and {count}.'),
                h('div', { class: 'grid' },
                    field('Member limit', num(v.defaultLimit, x => v.defaultLimit = x, { min: 0, max: 99 }), '0 means no limit.'),
                    field('Role that can manage every room', rolePicker1(roles.filter(r => !r.managed), v.moderatorRoleId, x => v.moderatorRoleId = x))),
                toggleRow('New rooms start locked', 'Only people the owner lets in can join.', v.defaultLocked, x => v.defaultLocked = x),
                field('Log channel', channelPicker(channels, v.logChannelId, x => v.logChannelId = x, 'No log'))),
            card('Temporary text channels', 'Members make a text channel, forum or announcement channel for a while. Oscar removes it when it is idle or old.',
                field('Allowed kinds', h('div', { class: 'row' }, kinds.map(([id, label]) => h('label', { class: 'q-req' }, h('input', { type: 'checkbox', checked: t.types.includes(id), onchange: e => { e.target.checked ? t.types.push(id) : t.types.splice(t.types.indexOf(id), 1); } }), label))), 'Forums and announcement channels need a Community server.'),
                field('Category for new channels', categoryPicker(categories, t.categoryId, x => t.categoryId = x, 'Same as the channel')),
                h('div', { class: 'grid' },
                    field('Channels per member', num(t.maxPerMember, x => t.maxPerMember = x, { min: 1, max: 5 })),
                    field('Remove when idle for (hours)', num(t.inactivityHours, x => t.inactivityHours = x, { min: 0, max: 720 }), '0 turns it off.'),
                    field('Remove after (hours)', num(t.lifetimeHours, x => t.lifetimeHours = x, { min: 0, max: 720 }), '0 means no limit.')),
                toggleRow('Private by default', 'Only the owner and invited members can see it.', t.privateDefault, x => t.privateDefault = x),
                field('Role that can manage every channel', rolePicker1(roles.filter(r => !r.managed), t.moderatorRoleId, x => t.moderatorRoleId = x)),
                field('Log channel', channelPicker(channels, t.logChannelId, x => t.logChannelId = x, 'No log'))),
            saveBar(async () => { await api('PUT', `guilds/${current.id}/voice`, { voice: v, temp: t }); })
        ];
    }

    // ---------- invite rewards ----------

    async function invitesPage() {
        const data = await api('GET', `guilds/${current.id}/invites`);
        const d = { rewards: data.rewards.map(r => ({ ...r })) };
        const { roles } = current.meta;
        const box = h('div');
        const draw = () => box.replaceChildren(
            d.rewards.length ? null : h('div', { class: 'help', style: 'margin-bottom:10px' }, 'No invite rewards yet.'),
            d.rewards.map((r, i) => h('div', { class: 'row', style: 'margin-bottom:8px' }, 'At',
                num(r.invites, v => r.invites = v, { min: 1, max: 10000, width: 100 }), 'invites give',
                select([{ value: '', label: 'Choose a role' }, ...roles.filter(x => !x.managed).map(x => ({ value: x.id, label: x.name }))], r.roleId, v => r.roleId = v),
                h('button', { class: 'btn danger small', type: 'button', onclick: () => { d.rewards.splice(i, 1); markDirty(); draw(); } }, 'Remove'))),
            h('button', { class: 'btn ghost small', type: 'button', disabled: d.rewards.length >= data.max, onclick: () => { d.rewards.push({ invites: (d.rewards.at(-1)?.invites || 0) + 5, roleId: '' }); markDirty(); draw(); } }, 'Add a reward'));
        draw();
        return [
            h('h1', {}, 'Invite rewards'), h('p', { class: 'sub' }, 'Give a role to members who have invited enough people who are still in the server.'),
            card('Rewards', 'Counted from members who joined with the person’s invite and have not left. Oscar’s role must be above the reward roles.', box),
            saveBar(async () => { await api('PUT', `guilds/${current.id}/invites`, d); })
        ];
    }

    async function welcomePage() {
        const data = await api('GET', `guilds/${current.id}/welcome`);
        designData = await api('GET', `guilds/${current.id}/designs`);
        const s = data.settings; const ar = data.autoroles;
        const d = Object.fromEntries(['welcome_enabled', 'welcome_channel_id', 'welcome_message', 'goodbye_enabled', 'goodbye_channel_id', 'goodbye_message'].map(k => [k, s[k]]));
        const auto = { member: [...ar.member], bot: [...ar.bot] };
        const { channels, roles } = current.meta;
        return [
            h('h1', {}, 'Welcome & roles'), h('p', { class: 'sub' }, 'Greet new members, say goodbye, and give roles automatically. Design the messages below with a live preview.'),
            card('Welcome', null,
                toggleRow('Send a welcome message', 'Posted when someone joins.', d.welcome_enabled, v => d.welcome_enabled = v),
                field('Channel', channelPicker(channels, d.welcome_channel_id, v => d.welcome_channel_id = v)),
                field('Words on Oscar’s card', area(d.welcome_message, v => d.welcome_message = v, { max: 1000, placeholder: 'Welcome {user} to **{server}**!' }), 'Used when the style below is Oscar card. ' + WELCOME_HELP)),
            card('Welcome message design', 'Pick how the message looks. Changes are saved with the Save button.', designer('welcome', designData.designs.welcome)),
            card('Goodbye', null,
                toggleRow('Send a goodbye message', 'Posted when someone leaves.', d.goodbye_enabled, v => d.goodbye_enabled = v),
                field('Channel', channelPicker(channels, d.goodbye_channel_id, v => d.goodbye_channel_id = v)),
                field('Words on Oscar’s card', area(d.goodbye_message, v => d.goodbye_message = v, { max: 1000, placeholder: '**{username}** has left **{server}**.' }), 'Used when the style below is Oscar card. ' + WELCOME_HELP)),
            card('Goodbye message design', 'Pick how the message looks. Changes are saved with the Save button.', designer('goodbye', designData.designs.goodbye)),
            card('Auto roles', `Given automatically when someone joins. Up to ${ar.max} each. Oscar's role must be above these roles.`,
                h('div', { class: 'grid' },
                    field('Members', rolePicker(roles.filter(r => !r.managed), auto.member, v => auto.member = v, ar.max)),
                    field('Bots', rolePicker(roles, auto.bot, v => auto.bot = v, ar.max)))),
            saveBar(async () => {
                await api('PUT', `guilds/${current.id}/settings`, d);
                await api('PUT', `guilds/${current.id}/autoroles`, auto);
            })
        ];
    }

    // ---------- dashboard home: every feature, like a module list ----------

    async function modulesPage() {
        const { modules } = await api('GET', `guilds/${current.id}/modules`);
        const base = `/dashboard/server/${current.id}`;
        const groups = ['All', ...new Set(modules.map(m => m.group))];
        let group = 'All';
        let query = '';
        const grid = h('div', { class: 'modgrid' });

        const draw = () => grid.replaceChildren(modules
            .filter(m => (group === 'All' || m.group === group) && (!query || `${m.name} ${m.text}`.toLowerCase().includes(query)))
            .map(m => {
                const sw = m.toggle ? toggle(m.on, async value => {
                    try { const result = await api('PUT', `guilds/${current.id}/modules`, { id: m.id, on: value }); result.modules.forEach(x => { const own = modules.find(y => y.id === x.id); if (own) own.on = x.on; }); toast(`${m.name} is ${value ? 'on' : 'off'}.`); draw(); }
                    catch (error) { toast(error.message, true); draw(); }
                }) : h('span', { class: `pill${m.on ? ' on' : ''}` }, m.on ? 'Set up' : 'Not set up');
                return h('div', { class: `modcard${m.on ? ' on' : ''}` },
                    h('div', { class: 'row', style: 'justify-content:space-between' }, h('strong', {}, m.name), sw),
                    h('p', {}, m.text),
                    h('a', { class: 'btn ghost small', 'data-link': '', href: `${base}/${m.page}` }, 'Settings'));
            }));
        draw();

        return [
            h('h1', {}, current.meta.name),
            card('Server info', null, h('div', { class: 'stats' },
                [['Members', current.meta.memberCount ?? '—'], ['Text channels', current.meta.channels.length], ['Categories', current.meta.categories.length], ['Roles', current.meta.roles.length]]
                    .map(([label, value]) => h('div', { class: 'stat' }, h('div', { class: 'v' }, String(value)), h('div', { class: 'l' }, label))))),
            h('h2', { style: 'margin:22px 0 10px' }, 'Features'),
            h('div', { class: 'row', style: 'margin-bottom:14px' },
                pills(groups.map(g => [g, g]), group, v => { group = v; draw(); }, { filter: true }),
                h('input', { type: 'text', class: 'search', placeholder: 'Search features…', oninput: e => { query = e.target.value.trim().toLowerCase(); draw(); } })),
            grid
        ];
    }

    // ---------- commands ----------

    async function commandsPage() {
        const data = await api('GET', `guilds/${current.id}/commands`);
        const disabled = new Set(data.disabled);
        const locked = new Set(data.protected);
        const ORDER = ['Moderation', 'Staff', 'Server Management', 'Support', 'Community', 'Giveaways', 'Utility', 'Voice', 'Getting Started'];
        const categories = [...new Set(data.commands.map(c => c.category))].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
        let category = categories[0];
        let query = '';
        const grid = h('div', { class: 'cmdgrid' });
        const head = h('div', { class: 'row', style: 'margin-bottom:14px' });
        let saving = Promise.resolve();

        const persist = () => {
            const snapshot = [...disabled];
            saving = saving.then(() => api('PUT', `guilds/${current.id}/commands`, { disabled: snapshot })).catch(error => toast(error.message, true));
            return saving;
        };

        const visible = () => data.commands.filter(c => query ? `${c.name} ${c.description}`.toLowerCase().includes(query) : c.category === category);

        const draw = () => {
            head.replaceChildren(
                pills(categories.map(c => [c, c]), category, v => { category = v; query = ''; search.value = ''; draw(); }, { filter: true }),
                search);
            grid.replaceChildren(
                h('div', { class: 'row', style: 'grid-column:1/-1' },
                    h('button', { class: 'btn ghost small', type: 'button', onclick: () => { visible().forEach(c => disabled.delete(c.name)); draw(); persist(); } }, 'Enable all'),
                    h('button', { class: 'btn danger small', type: 'button', onclick: () => { visible().filter(c => !locked.has(c.name)).forEach(c => disabled.add(c.name)); draw(); persist(); } }, 'Disable all'),
                    h('span', { class: 'help' }, 'Turning a command off also turns off its text version, like !ban. Changes save as you click.')),
                visible().map(c => h('div', { class: `cmdcard${disabled.has(c.name) ? ' off' : ''}` },
                    h('div', { class: 'row', style: 'justify-content:space-between' }, h('strong', {}, `/${c.name}`),
                        locked.has(c.name) ? h('span', { class: 'pill' }, 'Always on') : toggle(!disabled.has(c.name), value => { value ? disabled.delete(c.name) : disabled.add(c.name); draw(); persist(); })),
                    h('p', {}, c.description),
                    c.subcommands.length ? h('div', { class: 'help' }, c.subcommands.join(' · ')) : null)));
        };
        const search = h('input', { type: 'text', class: 'search', placeholder: 'Search commands…', oninput: e => { query = e.target.value.trim().toLowerCase(); draw(); } });
        draw();

        return [h('h1', {}, 'Commands'), h('p', { class: 'sub' }, 'Choose which commands members can use in this server.'), head, grid];
    }

    // ---------- warnings, blocked words and the moderation log ----------

    async function moderationPage() {
        const data = await api('GET', `guilds/${current.id}/moderation`);
        const state = { words: data.words.join('\n'), actions: data.actions.map(a => ({ threshold: a.threshold, action: a.action, minutes: a.minutes || 60 })) };
        const actionsBox = h('div');
        const drawActions = () => {
            actionsBox.replaceChildren(
                state.actions.length ? null : h('div', { class: 'help', style: 'margin-bottom:10px' }, 'No automatic actions yet.'),
                state.actions.map((row, i) => h('div', { class: 'row', style: 'margin-bottom:8px' },
                    h('span', {}, 'At'),
                    h('input', { type: 'number', min: 1, max: 50, value: row.threshold, style: 'width:80px', oninput: e => row.threshold = Number(e.target.value) }),
                    h('span', {}, 'warnings:'),
                    select([{ value: 'timeout', label: 'Timeout' }, { value: 'kick', label: 'Kick' }, { value: 'ban', label: 'Ban' }], row.action, v => { row.action = v; drawActions(); }),
                    row.action === 'timeout' ? [h('input', { type: 'number', min: 1, max: 40320, value: row.minutes, style: 'width:100px', oninput: e => row.minutes = Number(e.target.value) }), h('span', {}, 'minutes')] : null,
                    h('button', { class: 'btn danger small', type: 'button', onclick: () => { state.actions.splice(i, 1); drawActions(); } }, 'Remove'))),
                h('button', { class: 'btn ghost small', type: 'button', onclick: () => { state.actions.push({ threshold: (state.actions.at(-1)?.threshold || 0) + 1, action: 'timeout', minutes: 60 }); drawActions(); } }, 'Add an action'));
        };
        drawActions();
        return [
            h('h1', {}, 'Warnings & words'), h('p', { class: 'sub' }, 'What happens when members collect warnings, and which words are removed.'),
            h('div', { class: 'notice' }, 'Looking for links, spam, mentions or raids? Those are on the ', h('a', { class: 'link', 'data-link': '', href: `/dashboard/server/${current.id}/automod` }, 'AutoMod'), ' and ', h('a', { class: 'link', 'data-link': '', href: `/dashboard/server/${current.id}/raid` }, 'Anti-raid'), ' pages. Log channels are on the ', h('a', { class: 'link', 'data-link': '', href: `/dashboard/server/${current.id}/logs` }, 'Logs'), ' page.'),
            card('Blocked words', 'Messages containing these are removed. One word per line. Members with Manage Messages are never affected.',
                field(null, area(state.words, v => state.words = v, { rows: 6, placeholder: 'word' }))),
            card('Warning actions', 'Punish automatically when someone reaches a number of active warnings.', actionsBox),
            saveBar(async () => {
                await api('PUT', `guilds/${current.id}/badwords`, { words: state.words.split('\n').map(w => w.trim()).filter(Boolean) });
                await api('PUT', `guilds/${current.id}/warnactions`, { actions: state.actions });
            })
        ];
    }

    // ---------- AutoMod ----------

    const RULE_FOR = { antiSpam: 'flood', antiDuplicate: 'duplicates', antiMention: 'mentions', antiEmoji: 'emojis', antiGif: 'gifs', antiSticker: 'stickers', antiAttachment: 'attachments' };
    const RULE_WORDS = { flood: 'messages', duplicates: 'repeats', mentions: 'mentions', emojis: 'emojis', gifs: 'GIFs', stickers: 'stickers', attachments: 'attachments' };

    async function automodPage() {
        const { automod: a } = await api('GET', `guilds/${current.id}/automod`);
        const { channels, roles } = current.meta;
        const d = {
            protection: a.protection, toggles: { ...a.toggles }, rules: JSON.parse(JSON.stringify(a.rules)), settings: { ...a.settings },
            exemptRoleIds: [...a.exemptRoleIds], exemptChannelIds: [...a.exemptChannelIds], enforceChannelIds: [...a.enforceChannelIds],
            domains: a.whitelistedDomains.join('\n'), channelAllow: a.channelAllow.map(r => ({ channelId: r.channelId, types: [...r.types] }))
        };
        const rows = h('div');
        const allowBox = h('div');

        const ruleLine = key => {
            const rule = RULE_FOR[key];
            if (!rule) return null;
            const r = d.rules[rule];
            return h('div', { class: 'row inline' }, 'Allow', num(r.allowed, v => r.allowed = v, { min: 0, max: 1000, width: 80 }), RULE_WORDS[rule], 'in', num(r.seconds, v => r.seconds = v, { min: 1, max: 86400, width: 90 }), 'seconds. Then time out for', num(r.timeout, v => r.timeout = v, { min: 1, max: 2419200, width: 100 }), 'seconds.');
        };
        const extraLine = key => {
            if (key === 'antiDuplicate') return h('div', { class: 'row inline' }, 'Count as the same when', num(d.settings.dupSimilarity, v => d.settings.dupSimilarity = v, { min: 50, max: 100, width: 80 }), '% alike.');
            if (key === 'antiCaps') return h('div', { class: 'row inline' }, 'At least', num(d.settings.capsMinLetters, v => d.settings.capsMinLetters = v, { min: 1, max: 1000, width: 80 }), 'letters and', num(d.settings.capsPercent, v => d.settings.capsPercent = v, { min: 50, max: 100, width: 80 }), '% capitals.');
            if (key === 'antiScam') return h('div', { class: 'row inline' }, 'Time out for', num(d.settings.timeoutMinutes, v => d.settings.timeoutMinutes = v, { min: 1, max: 40320, width: 90 }), 'minutes.');
            return null;
        };
        const drawRows = () => rows.replaceChildren(a.toggleInfo.map(t => h('div', { class: 'rule' },
            toggleRow(t.label, t.text, d.toggles[t.key], v => d.toggles[t.key] = v),
            ruleLine(t.key), extraLine(t.key))));
        drawRows();

        const drawAllow = () => {
            allowBox.replaceChildren(
                d.channelAllow.length ? null : h('div', { class: 'help', style: 'margin-bottom:10px' }, 'No channel allowances.'),
                d.channelAllow.map((row, i) => h('div', { class: 'allow' },
                    channelPicker(channels, row.channelId, v => row.channelId = v, 'Pick a channel'),
                    h('div', { class: 'row' }, a.allowTypes.map(type => h('label', { class: 'q-req' },
                        h('input', { type: 'checkbox', checked: row.types.includes(type), onchange: e => { e.target.checked ? row.types.push(type) : row.types.splice(row.types.indexOf(type), 1); } }), type))),
                    h('button', { class: 'btn danger small', type: 'button', onclick: () => { d.channelAllow.splice(i, 1); drawAllow(); } }, 'Remove'))),
                h('button', { class: 'btn ghost small', type: 'button', onclick: () => { d.channelAllow.push({ channelId: '', types: ['links'] }); drawAllow(); } }, 'Add a channel'));
        };
        drawAllow();

        const applyPreset = async level => {
            if (!confirm(level === 'off' ? 'Pause all AutoMod? Your rule settings are kept.' : `Switch to the ${level} preset? This changes which rules are on.`)) return;
            const result = await run(null, () => api('PUT', `guilds/${current.id}/automod`, { preset: level }), 'Preset applied.');
            if (result) { await render(); }
        };

        return [
            h('h1', {}, 'AutoMod'), h('p', { class: 'sub' }, 'Oscar removes unwanted messages and times members out. Members with Manage Server are never affected.'),
            card('Presets', 'Switch a group of rules on in one go. You can still change every rule afterwards.',
                h('div', { class: 'row' }, [['off', 'Off'], ['light', 'Light'], ['standard', 'Standard'], ['strict', 'Strict']].map(([id, label]) => h('button', { class: 'btn ghost', type: 'button', onclick: () => applyPreset(id) }, label)))),
            card('AutoMod', null, toggleRow('AutoMod is on', 'The master switch. Turning it off keeps every rule below for later.', d.protection, v => d.protection = v)),
            card('Rules', null, rows),
            card('Exemptions', 'Who and where AutoMod leaves alone.',
                field('Exempt roles', rolePicker(roles, d.exemptRoleIds, v => d.exemptRoleIds = v, 50)),
                field('Exempt channels', channelChips(channels, d.exemptChannelIds, v => d.exemptChannelIds = v, 100)),
                field('Only run in these channels', channelChips(channels, d.enforceChannelIds, v => d.enforceChannelIds = v, 100), 'Leave empty to run everywhere.')),
            card('Allowed links', 'Links to these sites stay even when link blocking is on. One per line, like youtube.com.',
                field(null, area(d.domains, v => d.domains = v, { rows: 4, placeholder: 'youtube.com' }))),
            card('Channel allowances', 'Let normal members post certain things in a channel, such as links in #share.', allowBox),
            saveBar(async () => {
                const body = { protection: d.protection, toggles: d.toggles, rules: d.rules, settings: d.settings, exemptRoleIds: d.exemptRoleIds, exemptChannelIds: d.exemptChannelIds, enforceChannelIds: d.enforceChannelIds, whitelistedDomains: d.domains.split('\n').map(x => x.trim()).filter(Boolean), channelAllow: d.channelAllow.filter(r => r.channelId) };
                await api('PUT', `guilds/${current.id}/automod`, body);
            })
        ];
    }

    // ---------- anti-raid ----------

    async function raidPage() {
        const { raid } = await api('GET', `guilds/${current.id}/raid`);
        const d = Object.fromEntries(['antiRaid', 'raidPauseInvites', 'raidAutoLockdown', 'raidJoins', 'raidWindowSec', 'raidModeMinutes', 'raidTimeoutMinutes', 'raidAction', 'minAccountAgeDays'].map(k => [k, raid[k]]));
        const n = { ...raid.nuke, trustedText: raid.nuke.trustedIds.join('\n') };
        const lock = !n.canEdit;
        const nuke = [
            h('div', { class: 'notice' }, lock ? 'Only the server owner can change these, so a hacked admin account cannot switch the protection off.' : 'You are the server owner, so you can change these.'),
            toggleRow('Anti-nuke', 'Stops someone deleting many channels, roles or members in a short time, and restores what they removed.', n.antiNuke, v => n.antiNuke = v),
            toggleRow('Block bots added by untrusted members', null, n.antiBotAdd, v => n.antiBotAdd = v),
            toggleRow('Block admin-level permission grants by untrusted members', null, n.antiDangerousPerms, v => n.antiDangerousPerms = v),
            h('div', { class: 'grid', style: 'margin-top:12px' },
                field('Actions allowed per window', num(n.nukeLimit, v => n.nukeLimit = v, { min: 1, max: 100 })),
                field('Window (seconds)', num(n.nukeWindowSec, v => n.nukeWindowSec = v, { min: 1, max: 600 }))),
            field('When it triggers', select([{ value: 'strip', label: 'Remove their roles and time them out' }, { value: 'kick', label: 'Kick' }, { value: 'ban', label: 'Ban' }], n.nukePunishment, v => n.nukePunishment = v)),
            field('Trusted members (user IDs, one per line)', area(n.trustedText, v => n.trustedText = v, { rows: 3 }), 'The server owner is always trusted.')
        ];
        if (lock) nuke.forEach(el => el.querySelectorAll?.('input,select,textarea').forEach(i => i.disabled = true));
        return [
            h('h1', {}, 'Anti-raid'), h('p', { class: 'sub' }, 'Protect the server when many accounts join at once.'),
            card('Raid protection', null,
                toggleRow('Anti-raid', 'Starts raid mode when too many accounts join too fast.', d.antiRaid, v => d.antiRaid = v),
                toggleRow('Pause invites during a raid', null, d.raidPauseInvites, v => d.raidPauseInvites = v),
                toggleRow('Lock channels during a raid', 'Stops @everyone sending messages until it ends.', d.raidAutoLockdown, v => d.raidAutoLockdown = v)),
            card('Triggers', null, h('div', { class: 'grid' },
                field('Joins that start raid mode', num(d.raidJoins, v => d.raidJoins = v, { min: 2, max: 1000 })),
                field('Within (seconds)', num(d.raidWindowSec, v => d.raidWindowSec = v, { min: 1, max: 3600 })),
                field('Raid mode lasts (minutes)', num(d.raidModeMinutes, v => d.raidModeMinutes = v, { min: 1, max: 1440 })),
                field('Minimum account age (days)', num(d.minAccountAgeDays, v => d.minAccountAgeDays = v, { min: 0, max: 365 }), '0 turns it off.'))),
            card('What happens to people who join during a raid', null,
                field('Action', select([{ value: 'timeout', label: 'Time out' }, { value: 'kick', label: 'Kick' }, { value: 'ban', label: 'Ban' }], d.raidAction, v => d.raidAction = v)),
                field('Timeout length (minutes)', num(d.raidTimeoutMinutes, v => d.raidTimeoutMinutes = v, { min: 1, max: 40320 }), 'Used when the action is Time out.')),
            card('Anti-nuke', null, ...nuke),
            saveBar(async () => {
                await api('PUT', `guilds/${current.id}/raid`, d);
                if (!lock) await api('PUT', `guilds/${current.id}/raid/nuke`, { antiNuke: n.antiNuke, antiBotAdd: n.antiBotAdd, antiDangerousPerms: n.antiDangerousPerms, nukeLimit: n.nukeLimit, nukeWindowSec: n.nukeWindowSec, nukePunishment: n.nukePunishment, trustedIds: n.trustedText.split(/[\s,]+/).filter(Boolean) });
            })
        ];
    }

    // ---------- logs ----------

    async function logsPage() {
        const { logs } = await api('GET', `guilds/${current.id}/logs`);
        const d = { ...logs };
        const { channels } = current.meta;
        return [
            h('h1', {}, 'Logs'), h('p', { class: 'sub' }, 'Where Oscar writes down what happens in your server.'),
            card('Channels', null,
                field('Moderation log', channelPicker(channels, d.modLogChannelId, v => d.modLogChannelId = v), 'Bans, kicks, timeouts and warnings.'),
                field('Protection log', channelPicker(channels, d.logChannelId, v => d.logChannelId = v), 'AutoMod, raids, anti-nuke and joins and leaves.'),
                field('Message and role log', channelPicker(channels, d.eventLogChannelId, v => d.eventLogChannelId = v, 'Same as the protection log'), 'Deleted messages and role changes can go to their own channel.')),
            card('What is recorded', null,
                toggleRow('Members joining', null, d.logJoins, v => d.logJoins = v),
                toggleRow('Members leaving', null, d.logLeaves, v => d.logLeaves = v),
                toggleRow('Edited and deleted messages', null, d.logMessages, v => d.logMessages = v),
                toggleRow('Roles given and taken', null, d.logRoles, v => d.logRoles = v)),
            saveBar(async () => { await api('PUT', `guilds/${current.id}/logs`, d); })
        ];
    }

    // ---------- honeypot ----------

    async function honeypotPage() {
        const { honeypot: hp } = await api('GET', `guilds/${current.id}/honeypot`);
        const d = { ...hp };
        const { channels } = current.meta;
        const list = h('div');
        const pick = { id: '' };
        const drawList = () => list.replaceChildren(
            h('div', { class: 'chips' }, hp.channelIds.length ? hp.channelIds.map(id => h('span', { class: 'chip' }, `# ${channels.find(c => c.id === id)?.name || 'deleted'}`,
                h('button', { type: 'button', title: 'Stop using as a honeypot', onclick: async () => { const r = await run(null, () => api('POST', `guilds/${current.id}/honeypot/remove`, { channelId: id }), 'Removed.'); if (r) { hp.channelIds = r.honeypot.channelIds; drawList(); } } }, '×'))) : h('span', { class: 'help' }, 'No honeypot channels yet.')),
            h('div', { class: 'row' }, h('div', { class: 'grow' }, channelPicker(channels.filter(c => !hp.channelIds.includes(c.id)), '', v => pick.id = v, 'Choose a channel')),
                h('button', { class: 'btn', type: 'button', onclick: async e => { if (!pick.id) return toast('Choose a channel first.', true); const r = await run(e.target, () => api('POST', `guilds/${current.id}/honeypot/add`, { channelId: pick.id }), 'Honeypot channel added and the panel posted.'); if (r) { hp.channelIds = r.honeypot.channelIds; drawList(); } } }, 'Make it a honeypot')));
        drawList();
        const actionBox = h('div');
        const drawAction = () => actionBox.replaceChildren(
            field('When someone posts a file or link there', select([['delete', 'Delete the message only'], ['timeout', 'Time them out'], ['kick', 'Kick'], ['softban', 'Softban (ban, then unban to remove their messages)'], ['ban', 'Ban']].map(([value, label]) => ({ value, label })), d.action, v => { d.action = v; drawAction(); })),
            d.action === 'timeout' ? field('Timeout length (hours)', num(d.timeoutHours, v => d.timeoutHours = v, { min: 1, max: 672 })) : null,
            d.action === 'ban' ? field('Ban length (days)', num(d.banDays, v => d.banDays = v, { min: 0, max: 365 }), '0 means permanent.') : null,
            d.action === 'ban' || d.action === 'softban' ? field('Days of their messages to remove', num(d.banDeleteDays, v => d.banDeleteDays = v, { min: 0, max: 7 })) : null);
        drawAction();
        return [
            h('h1', {}, 'Honeypot'), h('p', { class: 'sub' }, 'A trap channel no real member needs. Hacked accounts and spam bots post in it and are dealt with automatically.'),
            card('Honeypot channels', 'Oscar posts and pins a warning panel in each one.', list),
            card('What happens', null, actionBox,
                field('Plain text messages', select([['delete', 'Delete them, no punishment'], ['punish', 'Punish like anything else'], ['ignore', 'Leave them alone']].map(([value, label]) => ({ value, label })), d.plainText, v => d.plainText = v)),
                field('Also remove their recent messages (minutes)', num(d.purgeMinutes, v => d.purgeMinutes = v, { min: 0, max: 1440 }), '0 turns it off.')),
            card('Warning message', null,
                toggleRow('Send a DM to the member', 'Explains what happened and, if appeals are on, gives them a button to appeal.', d.dm, v => d.dm = v),
                field('Extra note in the DM', area(d.dmNote, v => d.dmNote = v, { rows: 3, max: 300 }))),
            card('Channels', null,
                field('Honeypot log', channelPicker(channels, d.logChannelId, v => d.logChannelId = v, 'Same as the protection log')),
                field('Appeals channel', channelPicker(channels, d.appealChannelId, v => d.appealChannelId = v, 'Appeals off'), 'Members who were caught can ask staff to review it. Staff approve or deny from this channel.')),
            h('div', { class: 'notice' }, hp.invite ? `Invite link in the DM: ${hp.invite.url}. ` : 'No invite link is sent in the DM. ', 'The invite link and its expiry are still set from the honeypot panel in Discord.'),
            saveBar(async () => { const { channelIds, invite, ...body } = d; await api('PUT', `guilds/${current.id}/honeypot`, body); })
        ];
    }

    async function staffPage() {
        const { settings: s } = await api('GET', `guilds/${current.id}/settings`);
        const d = { staff_activity_enabled: s.staff_activity_enabled, daily_message_goal: s.daily_message_goal, staff_activity_role_ids: [...s.staff_activity_role_ids] };
        return [
            h('h1', {}, 'Staff activity'), h('p', { class: 'sub' }, 'See how active your team is.'),
            card('Tracking', null,
                toggleRow('Track staff activity', 'Counts staff messages each day.', d.staff_activity_enabled, v => d.staff_activity_enabled = v),
                field('Daily message goal', text(d.daily_message_goal, v => d.daily_message_goal = v, { type: 'number' })),
                field('Staff roles', rolePicker(current.meta.roles, d.staff_activity_role_ids, v => d.staff_activity_role_ids = v), 'Members with these roles are tracked.')),
            saveBar(async () => { await api('PUT', `guilds/${current.id}/settings`, d); })
        ];
    }

    // ---------- levels and starboard ----------

    async function levelsPage() {
        const { levels } = await api('GET', `guilds/${current.id}/levels`);
        designData = await api('GET', `guilds/${current.id}/designs`);
        const d = { ...levels, rewards: levels.rewards.map(r => ({ ...r })) };
        const { channels, roles } = current.meta;
        const rewardBox = h('div');
        const drawRewards = () => rewardBox.replaceChildren(
            d.rewards.length ? null : h('div', { class: 'help', style: 'margin-bottom:10px' }, 'No level rewards yet.'),
            d.rewards.map((r, i) => h('div', { class: 'row', style: 'margin-bottom:8px' }, 'At level',
                num(r.level, v => r.level = v, { min: 1, max: 500, width: 90 }), 'give',
                select([{ value: '', label: 'Choose a role' }, ...roles.filter(x => !x.managed).map(x => ({ value: x.id, label: x.name }))], r.roleId, v => r.roleId = v),
                h('button', { class: 'btn danger small', type: 'button', onclick: () => { d.rewards.splice(i, 1); drawRewards(); } }, 'Remove'))),
            h('button', { class: 'btn ghost small', type: 'button', onclick: () => { d.rewards.push({ level: (d.rewards.at(-1)?.level || 0) + 5, roleId: '' }); drawRewards(); } }, 'Add a reward'));
        drawRewards();
        const announceBox = h('div');
        const drawAnnounce = () => announceBox.replaceChildren(
            field('Announce level-ups', select([['same', 'In the channel where they chatted'], ['channel', 'In one channel'], ['off', 'Do not announce']].map(([value, label]) => ({ value, label })), d.announce, v => { d.announce = v; drawAnnounce(); })),
            d.announce === 'channel' ? field('Level-up channel', channelPicker(channels, d.channelId, v => d.channelId = v, 'Choose a channel')) : null);
        drawAnnounce();
        return [
            h('h1', {}, 'Levels & starboard'), h('p', { class: 'sub' }, 'Reward activity and highlight the best messages.'),
            card('Levels', null,
                toggleRow('Levels are on', 'Members earn XP for chatting and level up.', d.on, v => d.on = v),
                announceBox,
                h('div', { class: 'grid' },
                    field('Least XP per message', num(d.xpMin, v => d.xpMin = v, { min: 1, max: 100 })),
                    field('Most XP per message', num(d.xpMax, v => d.xpMax = v, { min: 1, max: 100 })),
                    field('Seconds between XP gains', num(d.cooldown, v => d.cooldown = v, { min: 0, max: 3600 }))),
                toggleRow('XP for voice channels', null, d.voiceXp, v => d.voiceXp = v),
                field('Voice XP per minute', num(d.voiceXpRate, v => d.voiceXpRate = v, { min: 1, max: 100 }))),
            card('Level-up message design', 'Make it plain text, or an embed with the member’s avatar and an XP progress bar. Changes are saved with the Save button.', designer('levelup', designData.designs.levelup)),
            card('Level rewards', 'Roles given when a member reaches a level.', toggleRow('Keep earlier reward roles', 'Off means only the newest reward role is kept.', d.keepRoles, v => d.keepRoles = v), rewardBox),
            card('Public leaderboard', 'A page anyone with the link can open, showing your top 100 members. Off by default.',
                toggleRow('Make the leaderboard public', null, d.publicLeaderboard, v => d.publicLeaderboard = v),
                d.publicLeaderboard ? h('div', { class: 'help' }, 'Link: ', h('a', { class: 'link', href: d.leaderboardPath, target: '_blank', rel: 'noopener' }, location.origin + d.leaderboardPath)) : null),
            card('Starboard', 'Messages that collect enough ⭐ reactions are copied to the starboard channel.',
                field('Starboard channel', channelPicker(channels, d.starboardChannelId, v => d.starboardChannelId = v), 'Leave it unset to turn the starboard off.'),
                field('Stars needed', num(d.starboardThreshold, v => d.starboardThreshold = v, { min: 1, max: 100 }))),
            saveBar(async () => {
                const { defaultMessage, message, leaderboardPath, ...body } = d;
                await api('PUT', `guilds/${current.id}/levels`, body);
            })
        ];
    }

    // ---------- auto message ----------

    function scheduleText(m) {
        if (m.mode === 'daily') {
            const days = m.weekdays.length && m.weekdays.length < 7 ? ` on ${m.weekdays.map(d => WEEKDAYS[d]).join(', ')}` : ' every day';
            return `At ${m.times.join(', ')}${days} (${m.timezone})`;
        }
        const mins = m.intervalMinutes;
        return mins % 1440 === 0 ? `Every ${mins / 1440} day${mins === 1440 ? '' : 's'}` : mins % 60 === 0 ? `Every ${mins / 60} hour${mins === 60 ? '' : 's'}` : `Every ${mins} minutes`;
    }

    async function autoMessagePage() {
        let data = (await api('GET', `guilds/${current.id}/automessage`)).automessage;
        const { channels } = current.meta;
        const listBox = h('div');
        const channelName = id => channels.find(c => c.id === id)?.name;

        const refresh = result => { data = result.automessage; drawList(); };

        function drawList() {
            listBox.replaceChildren(data.messages.length ? data.messages.map(m => h('div', { class: `amcard${m.enabled ? '' : ' off'}` },
                h('div', { class: 'row', style: 'justify-content:space-between' },
                    h('div', {}, h('strong', {}, m.name), h('div', { class: 'help' }, `# ${channelName(m.channelId) || 'deleted channel'} · ${scheduleText(m)}`)),
                    toggle(m.enabled, async value => { const r = await run(null, () => api('POST', `guilds/${current.id}/automessage/toggle`, { id: m.id, on: value }), null); r ? refresh(r) : drawList(); })),
                h('div', { class: 'amtext' }, m.messages[0].slice(0, 220) + (m.messages[0].length > 220 ? '…' : ''), m.messages.length > 1 ? h('span', { class: 'help' }, `  +${m.messages.length - 1} more`) : null),
                h('div', { class: 'help' }, m.enabled ? `Next post: ${when(m.nextRunAt)}` : 'Switched off', ` · Posted ${m.sentCount} time${m.sentCount === 1 ? '' : 's'}`, m.minMessages ? ` · Waits for ${m.minMessages} messages` : ''),
                h('div', { class: 'row', style: 'margin-top:10px' },
                    h('button', { class: 'btn ghost small', type: 'button', onclick: () => editor(m) }, 'Edit'),
                    h('button', { class: 'btn ghost small', type: 'button', onclick: async e => { const r = await run(e.target, () => api('POST', `guilds/${current.id}/automessage/post`, { id: m.id }), 'Posted.'); if (r) refresh(r); } }, 'Post now'),
                    h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (!confirm(`Delete “${m.name}”?`)) return; const r = await run(null, () => api('POST', `guilds/${current.id}/automessage/delete`, { id: m.id }), 'Deleted.'); if (r) refresh(r); } }, 'Delete'))))
                : h('div', { class: 'notice' }, 'No auto messages yet. Press “New auto message” to make one.'));
        }
        drawList();

        function editor(existing) {
            const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
            const m = existing ? JSON.parse(JSON.stringify(existing)) : {
                name: '', channelId: '', enabled: true, mode: 'interval', intervalMinutes: 60, startAt: null, times: ['18:00'], weekdays: [],
                timezone: data.timezones.includes(browserZone) ? browserZone : 'UTC', minMessages: 0, messages: [''], order: 'in-order', useEmbed: false, embedTitle: '', embedColor: '#D4AF37', deletePrevious: false
            };
            const start = { kind: existing?.startAt ? 'pick' : 'later', value: '' };
            let unit = m.intervalMinutes % 1440 === 0 ? 1440 : m.intervalMinutes % 60 === 0 ? 60 : 1;
            let amount = m.intervalMinutes / unit;
            if (existing?.startAt) { const dt = new Date(existing.startAt); start.value = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`; }
            const sync = () => { m.intervalMinutes = Math.round(Number(amount) * unit) || 0; };

            const body = h('div', { class: 'editor' });
            const draw = () => {
                const timesBox = h('div', { class: 'chips' }, m.times.map(t => h('span', { class: 'chip' }, t, h('button', { type: 'button', onclick: () => { m.times.splice(m.times.indexOf(t), 1); draw(); } }, '×'))));
                const timeInput = h('input', { type: 'time', value: '09:00', style: 'width:130px' });
                const textsBox = h('div', {}, m.messages.map((t, i) => h('div', { class: 'row', style: 'align-items:flex-start;margin-bottom:8px' },
                    h('div', { class: 'grow' }, area(t, v => m.messages[i] = v, { rows: 3, max: data.limits.text, placeholder: 'What should Oscar post?' })),
                    m.messages.length > 1 ? h('button', { class: 'btn danger small', type: 'button', onclick: () => { m.messages.splice(i, 1); draw(); } }, '×') : null)),
                    h('button', { class: 'btn ghost small', type: 'button', disabled: m.messages.length >= data.limits.texts, onclick: () => { m.messages.push(''); draw(); } }, 'Add another message'),
                    m.messages.length > 1 ? field('Order', select([{ value: 'in-order', label: 'Take turns, in order' }, { value: 'random', label: 'Pick one at random' }], m.order, v => m.order = v)) : null);

                body.replaceChildren(
                    h('div', { class: 'grid' },
                        field('Name', text(m.name, v => m.name = v, { max: 40, placeholder: 'Weekly reminder' })),
                        field('Channel', channelPicker(channels, m.channelId, v => m.channelId = v, 'Choose a channel'))),
                    field('When', pills([['interval', 'Every so often'], ['daily', 'At set times of the day']], m.mode, v => { m.mode = v; draw(); })),
                    m.mode === 'interval' ? [
                        field('Time between messages', h('div', { class: 'row' }, num(amount, v => { amount = v; sync(); }, { min: 1, width: 100 }),
                            select([{ value: 1, label: 'minutes' }, { value: 60, label: 'hours' }, { value: 1440, label: 'days' }], unit, v => { unit = Number(v); sync(); })),
                            `At least ${data.limits.minInterval} minutes.`),
                        field('First message', select([{ value: 'later', label: 'After the first wait' }, { value: 'now', label: 'Right away when I save' }, { value: 'pick', label: 'At a time I choose' }], start.kind, v => { start.kind = v; draw(); })),
                        start.kind === 'pick' ? field('Start at (your computer’s time)', h('input', { type: 'datetime-local', value: start.value, oninput: e => start.value = e.target.value }), 'After that it repeats using the time between messages.') : null
                    ] : [
                        field('Times', h('div', {}, timesBox, h('div', { class: 'row' }, timeInput, h('button', { class: 'btn ghost small', type: 'button', disabled: m.times.length >= data.limits.times, onclick: () => { if (timeInput.value && !m.times.includes(timeInput.value)) { m.times.push(timeInput.value); m.times.sort(); draw(); } } }, 'Add time')))),
                        field('Days', h('div', { class: 'row' }, WEEKDAYS.map((label, day) => h('label', { class: 'daybtn' }, h('input', { type: 'checkbox', checked: m.weekdays.includes(day), onchange: e => { e.target.checked ? m.weekdays.push(day) : m.weekdays.splice(m.weekdays.indexOf(day), 1); } }), h('span', {}, label)))), 'Pick none for every day.'),
                        field('Timezone', h('div', {}, h('input', { type: 'text', list: 'tzlist', value: m.timezone, oninput: e => m.timezone = e.target.value.trim() }), h('datalist', { id: 'tzlist' }, data.timezones.map(z => h('option', { value: z })))), 'Times above are in this timezone, for example Asia/Kathmandu.')
                    ],
                    field('Wait for the channel to be active', num(m.minMessages, v => m.minMessages = v, { min: 0, max: 1000, width: 100 }), 'Only post once members have sent this many messages in the channel since the last post. 0 posts on schedule.'),
                    field(m.messages.length > 1 ? 'Messages' : 'Message', textsBox, 'You can use {server}, {membercount} and {channel}.'),
                    field('Look', pills([['text', 'Plain text'], ['embed', 'Embed']], m.useEmbed ? 'embed' : 'text', v => { m.useEmbed = v === 'embed'; draw(); })),
                    m.useEmbed ? h('div', { class: 'grid' }, field('Embed title', text(m.embedTitle, v => m.embedTitle = v, { max: 256 })), field('Colour', h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(m.embedColor) ? m.embedColor : '#D4AF37', oninput: e => m.embedColor = e.target.value.toUpperCase() }))) : null,
                    toggleRow('Delete the previous post first', 'Keeps the channel tidy: only the newest post stays.', m.deletePrevious, v => m.deletePrevious = v));
            };
            draw();

            const close = modal(existing ? 'Edit auto message' : 'New auto message', h('div', {}, body, h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' },
                h('button', { class: 'btn', type: 'button', onclick: async e => {
                    sync();
                    const payload = { ...m };
                    payload.startAt = m.mode === 'interval' && start.kind === 'pick' && start.value ? new Date(start.value).getTime() : null;
                    payload.postNow = m.mode === 'interval' && start.kind === 'now';
                    const result = await run(e.target, () => api('PUT', `guilds/${current.id}/automessage`, { id: existing?.id ?? null, message: payload }), 'Saved.');
                    if (result) { close(); refresh(result); }
                } }, existing ? 'Save changes' : 'Create'))));
        }

        return [
            h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('h1', {}, 'Auto Message'), h('p', { class: 'sub' }, 'Post messages by themselves, on a timer or at set times of the day.')),
                h('button', { class: 'btn', type: 'button', disabled: data.messages.length >= data.limits.max, onclick: () => editor(null) }, 'New auto message')),
            listBox
        ];
    }

    // ---------- autoresponder ----------

    const MATCH_LABELS = { contains: 'Contains', exact: 'Exact message', startswith: 'Starts with', word: 'Whole word' };

    async function autoresponderPage() {
        let data = (await api('GET', `guilds/${current.id}/autoresponder`)).autoresponder;
        const { channels } = current.meta;
        const box = h('div');
        const refresh = result => { data = result.autoresponder; draw(); };

        function draw() {
            box.replaceChildren(
                card('Autoresponder', null, toggleRow('Autoresponder is on', 'Turn it off to pause every reply without deleting them.', data.on, async value => { const r = await run(null, () => api('PUT', `guilds/${current.id}/autoresponder`, { on: value }), null); if (r) refresh(r); })),
                data.rules.length ? data.rules.map(r => h('div', { class: `amcard${r.enabled ? '' : ' off'}` },
                    h('div', { class: 'row', style: 'justify-content:space-between' },
                        h('div', {}, h('strong', {}, r.trigger), h('div', { class: 'help' }, `${MATCH_LABELS[r.match_type]} · ${r.channelIds.length ? `${r.channelIds.length} channel${r.channelIds.length === 1 ? '' : 's'}` : 'All channels'} · ${r.cooldown}s cooldown`)),
                        toggle(r.enabled, async value => { const r2 = await run(null, () => api('PUT', `guilds/${current.id}/autoresponder`, { id: r.id, rule: { ...ruleBody(r), enabled: value } }), null); r2 ? refresh(r2) : draw(); })),
                    h('div', { class: 'amtext' }, r.response.slice(0, 220)),
                    h('div', { class: 'row', style: 'margin-top:10px' },
                        h('button', { class: 'btn ghost small', type: 'button', onclick: () => editor(r) }, 'Edit'),
                        h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (!confirm(`Delete the reply to “${r.trigger}”?`)) return; const r2 = await run(null, () => api('POST', `guilds/${current.id}/autoresponder/delete`, { id: r.id }), 'Deleted.'); if (r2) refresh(r2); } }, 'Delete'))))
                    : h('div', { class: 'notice' }, 'No automatic replies yet.'));
        }
        const ruleBody = r => ({ trigger: r.trigger, response: r.response, matchType: r.match_type, cooldown: r.cooldown, enabled: r.enabled, channelIds: r.channelIds, reply: r.reply, deleteTrigger: r.deleteTrigger });
        draw();

        function editor(existing) {
            const r = existing ? { ...ruleBody(existing), channelIds: [...existing.channelIds] } : { trigger: '', response: '', matchType: 'contains', cooldown: 10, enabled: true, channelIds: [], reply: true, deleteTrigger: false };
            const close = modal(existing ? 'Edit reply' : 'New reply', h('div', {},
                field('When a message', select(data.matchTypes.map(v => ({ value: v, label: MATCH_LABELS[v] })), r.matchType, v => r.matchType = v)),
                field('Trigger', text(r.trigger, v => r.trigger = v, { max: data.limits.trigger, placeholder: 'server ip' }), 'Not case sensitive.'),
                field('Oscar replies', area(r.response, v => r.response = v, { rows: 4, max: data.limits.response, placeholder: 'The IP is play.example.net' }), 'You can use {user}, {username}, {server} and {channel}.'),
                field('Only in these channels', channelChips(channels, r.channelIds, v => r.channelIds = v, data.limits.channels), 'Leave empty for every channel.'),
                field('Seconds before it can answer again in the same channel', num(r.cooldown, v => r.cooldown = v, { min: 0, max: 3600, width: 100 })),
                toggleRow('Reply to the message', 'Off posts a normal message instead.', r.reply, v => r.reply = v),
                toggleRow('Delete the member’s message', 'Removes the message that matched.', r.deleteTrigger, v => r.deleteTrigger = v),
                h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' }, h('button', { class: 'btn', type: 'button', onclick: async e => {
                    const result = await run(e.target, () => api('PUT', `guilds/${current.id}/autoresponder`, { id: existing?.id ?? null, rule: r }), 'Saved.');
                    if (result) { close(); refresh(result); }
                } }, existing ? 'Save changes' : 'Create'))));
        }

        return [
            h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('h1', {}, 'Autoresponder'), h('p', { class: 'sub' }, 'Reply automatically when a message matches a word or phrase.')),
                h('button', { class: 'btn', type: 'button', onclick: () => editor(null) }, 'New reply')),
            box
        ];
    }

    // ---------- tags ----------

    async function tagsPage() {
        let data = await api('GET', `guilds/${current.id}/tags`);
        const box = h('div');
        const draw = () => box.replaceChildren(data.tags.length ? data.tags.map(t => h('div', { class: 'amcard' },
            h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('strong', {}, t.name), h('div', { class: 'help' }, `Used ${t.uses} time${t.uses === 1 ? '' : 's'} · /tag use ${t.name}`)),
                h('div', { class: 'row' },
                    h('button', { class: 'btn ghost small', type: 'button', onclick: () => editor(t) }, 'Edit'),
                    h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (!confirm(`Delete the tag “${t.name}”?`)) return; const r = await run(null, () => api('POST', `guilds/${current.id}/tags/delete`, { name: t.name }), 'Deleted.'); if (r) { data = r; draw(); } } }, 'Delete'))),
            h('div', { class: 'amtext' }, t.content.slice(0, 220)))) : h('div', { class: 'notice' }, 'No tags yet.'));
        draw();
        function editor(existing) {
            const t = { name: existing?.name || '', content: existing?.content || '', original: existing?.name || null };
            const close = modal(existing ? 'Edit tag' : 'New tag', h('div', {},
                field('Name', text(t.name, v => t.name = v.toLowerCase(), { max: 32, placeholder: 'rules' }), 'Lowercase letters, numbers, - and _.'),
                field('Text', area(t.content, v => t.content = v, { rows: 6, max: data.limits.content })),
                h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' }, h('button', { class: 'btn', type: 'button', onclick: async e => {
                    const r = await run(e.target, () => api('PUT', `guilds/${current.id}/tags`, t), 'Saved.');
                    if (r) { close(); data = r; draw(); }
                } }, 'Save'))));
        }
        return [h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('h1', {}, 'Tags'), h('p', { class: 'sub' }, 'Saved snippets anyone can send with /tag use.')), h('button', { class: 'btn', type: 'button', onclick: () => editor(null) }, 'New tag')), box];
    }

    // ---------- sticky messages ----------

    async function stickyPage() {
        let data = await api('GET', `guilds/${current.id}/sticky`);
        const { channels } = current.meta;
        const box = h('div');
        const draw = () => box.replaceChildren(data.stickies.length ? data.stickies.map(s => h('div', { class: 'amcard' },
            h('div', { class: 'row', style: 'justify-content:space-between' }, h('strong', {}, `# ${channels.find(c => c.id === s.channelId)?.name || 'deleted channel'}`),
                h('div', { class: 'row' },
                    h('button', { class: 'btn ghost small', type: 'button', onclick: () => editor(s) }, 'Edit'),
                    h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (!confirm('Remove this sticky message?')) return; const r = await run(null, () => api('POST', `guilds/${current.id}/sticky/delete`, { channelId: s.channelId }), 'Removed.'); if (r) { data = r; draw(); } } }, 'Remove'))),
            h('div', { class: 'amtext' }, s.content.slice(0, 220)))) : h('div', { class: 'notice' }, 'No sticky messages yet.'));
        draw();
        function editor(existing) {
            const s = { channelId: existing?.channelId || '', content: existing?.content || '' };
            const close = modal(existing ? 'Edit sticky message' : 'New sticky message', h('div', {},
                field('Channel', channelPicker(channels, s.channelId, v => s.channelId = v, 'Choose a channel')),
                field('Message', area(s.content, v => s.content = v, { rows: 5, max: data.limits.content }), 'Oscar keeps it at the bottom of the channel.'),
                h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' }, h('button', { class: 'btn', type: 'button', onclick: async e => {
                    const r = await run(e.target, () => api('PUT', `guilds/${current.id}/sticky`, s), 'Saved.');
                    if (r) { close(); data = r; draw(); }
                } }, 'Save'))));
        }
        return [h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('h1', {}, 'Sticky messages'), h('p', { class: 'sub' }, 'A message that stays at the bottom of a channel.')), h('button', { class: 'btn', type: 'button', disabled: data.stickies.length >= data.limits.max, onclick: () => editor(null) }, 'New sticky message')), box];
    }

    // ---------- message previews and the message designer ----------

    // Turns **bold** and a mention marker into elements, the way Discord shows them.
    function chat(text) {
        const parts = String(text).split(/(\*\*[^*]+\*\*|\u0001)/g).filter(Boolean);
        return parts.map(part => part === '\u0001' ? h('span', { class: 'mention' }, '@Sam')
            : part.startsWith('**') ? h('strong', {}, part.slice(2, -2)) : part);
    }

    function embedView(e, links = []) {
        const color = /^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#D4AF37';
        const kids = [];
        if (e.author) kids.push(h('div', { class: 'de-author' }, chat(e.author)));
        if (e.title) kids.push(h('div', { class: 'de-title' }, chat(e.title)));
        if (e.description) kids.push(h('div', { class: 'de-desc' }, chat(e.description)));
        if (e.fields?.length) kids.push(h('div', { class: 'de-fields' }, e.fields.map(f => h('div', { class: f.inline ? 'de-field inline' : 'de-field' }, h('div', { class: 'de-fname' }, chat(f.name)), h('div', {}, chat(f.value))))));
        if (e.image) kids.push(h('div', { class: 'de-image' }, 'Picture'));
        return h('div', {},
            h('div', { class: 'dembed', style: `border-left-color:${color}` }, h('div', { class: 'de-body' }, kids), e.thumbnail ? h('div', { class: 'de-thumb' }, '🙂') : null),
            links.length ? h('div', { class: 'dlinks' }, links.map(l => h('span', { class: 'dbtn' }, l.label || 'Button', ' ↗'))) : null);
    }

    function messageView(contentText, embed, links, bot = true) {
        return h('div', { class: 'dmsg' }, h('div', { class: 'dava' }, bot ? 'O' : 'S'),
            h('div', { class: 'dbody' }, h('div', { class: 'dname' }, botName, h('span', { class: 'dtag' }, 'APP')),
                contentText ? h('div', { class: 'dtext' }, chat(contentText)) : null, embed ? embedView(embed, links) : null));
    }

    const SAMPLE = { username: 'Sam', userid: '123456789012345678', duration: '3 days', reason: 'no reason given', moderator: '@Alex', level: '5' };
    function sampleFill(text, extra = {}) {
        let out = String(text ?? '').replaceAll('{user}', '\u0001').replaceAll('{server}', current.meta.name).replaceAll('{membercount}', String(current.meta.memberCount ?? 100));
        for (const [k, v] of Object.entries({ ...SAMPLE, ...extra })) out = out.replaceAll(`{${k}}`, v);
        return out;
    }

    const KIND_TITLES = { welcome: 'Welcome message', goodbye: 'Goodbye message', levelup: 'Level-up message' };

    // One editor for all three messages, with a preview that updates as you type.
    function designer(kind, payload, onSaved) {
        const d = { ...payload.design };
        const info = designData;
        let touched = false;
        form.savers.push(async () => {
            if (!touched) return;
            designData = await api('PUT', `guilds/${current.id}/designs`, { kind, design: d });
            touched = false;
            onSaved?.(designData);
        });
        const wrap = h('div');
        const preview = h('div', { class: 'dpreview' });

        const drawPreview = () => {
            const ping = d.ping && !`${d.content}${d.description}`.includes('{user}') ? '\u0001 ' : '';
            if (d.style === 'card') {
                const defs = designData.rowDefs[kind] || [];
                const on = key => d.rows?.[key]?.show !== false;
                const labelFor = def => (d.rows?.[key(def)]?.label || def.label);
                const key = def => def.key;
                const sentences = defs.filter(x => x.sentence && on(x.key)).map(x => x.sample).join(' ');
                const lines = defs.filter(x => !x.sentence && on(x.key)).map(x => `**${labelFor(x)}${x.counted ? ' (2)' : ''}** ${x.sample}`);
                const intro = kind === 'goodbye' ? '**Sam** has left **{server}**.' : 'Welcome {user} to **{server}**!';
                preview.replaceChildren(messageView('', {
                    title: sampleFill(d.cardTitle), description: `${sampleFill(`${intro} ${sentences}`.trim())}\n\n${lines.map(l => sampleFill(l)).join('\n')}`,
                    color: d.cardColor || '#4f545c', thumbnail: d.showAvatar !== false
                }, []));
                return;
            }
            if (d.style === 'text') { preview.replaceChildren(messageView(ping + sampleFill(d.description), null, [])); return; }
            const extra = kind === 'levelup' && d.progress ? '\n\n██████░░░░░░░░  420 / 1000 XP' : '';
            preview.replaceChildren(messageView(ping + sampleFill(d.content), {
                title: sampleFill(d.title), description: sampleFill(d.description) + extra, color: d.color,
                thumbnail: d.thumbnail !== 'none', image: !!d.imageUrl
            }, []));
        };
        const set = key => value => { d[key] = value; touched = true; markDirty(); drawPreview(); };

        // Oscar's own card: heading, edge colour, picture, and every line can be hidden or renamed.
        const cardEditor = () => {
            const defs = designData.rowDefs[kind] || [];
            d.rows = d.rows || {};
            const entry = key => (d.rows[key] = d.rows[key] || {});
            const rows = defs.map(def => {
                const shown = d.rows[def.key]?.show !== false;
                return h('div', { class: `cardrow${shown ? '' : ' off'}` },
                    h('label', { class: 'cr-check', 'aria-label': `Show ${def.label}` }, h('input', { type: 'checkbox', checked: shown, onchange: e => { entry(def.key).show = e.target.checked; touched = true; markDirty(); draw(); } })),
                    def.sentence ? h('div', { class: 'cr-name' }, def.label) : text(d.rows[def.key]?.label || def.label, v => { entry(def.key).label = v; touched = true; markDirty(); drawPreview(); }, { max: 40 }),
                    h('div', { class: 'cr-sample' }, def.sample));
            });
            return h('div', {},
                h('div', { class: 'grid' },
                    field('Card heading', text(d.cardTitle, set('cardTitle'), { max: 100 })),
                    field('Edge colour', h('div', { class: 'row' }, h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(d.cardColor) ? d.cardColor : '#4f545c', oninput: e => set('cardColor')(e.target.value.toUpperCase()) }),
                        h('button', { class: 'btn ghost small', type: 'button', onclick: () => { d.cardColor = ''; touched = true; markDirty(); draw(); } }, 'None')))),
                toggleRow('Show the member’s picture', null, d.showAvatar !== false, set('showAvatar')),
                h('div', { class: 'dlabel' }, 'Lines on the card'),
                h('div', { class: 'help', style: 'margin-bottom:8px' }, 'Untick a line to hide it. Type a new name to rename it.'),
                h('div', { class: 'cardrows' }, rows));
        };

        const draw = () => {
            const styles = [['embed', 'Embed'], ['text', 'Plain text']];
            if (kind !== 'levelup') styles.unshift(['card', 'Oscar card']);
            wrap.replaceChildren(
                field('Style', pills(styles, d.style, v => { d.style = v; touched = true; draw(); })),
                d.style === 'card' ? cardEditor() : null,
                d.style === 'embed' ? [
                    field('Text above the embed (optional)', text(d.content, set('content'), { max: designData.limits.content })),
                    h('div', { class: 'grid' }, field('Title', text(d.title, set('title'), { max: 256 })), field('Colour', h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#D4AF37', oninput: e => set('color')(e.target.value.toUpperCase()) }))),
                    field('Message', area(d.description, set('description'), { rows: 4, max: 2000 })),
                    h('div', { class: 'grid' },
                        field('Small picture', select([{ value: 'avatar', label: 'The member’s avatar' }, { value: 'server', label: 'The server icon' }, { value: 'none', label: 'None' }], d.thumbnail, set('thumbnail'))),
                        field('Big picture link', text(d.imageUrl, set('imageUrl'), { max: 500, placeholder: 'https://… or {avatar}' }), 'An https link, {avatar} or {servericon}.')),
                ] : null,
                d.style === 'text' ? field('Message', area(d.description, set('description'), { rows: 4, max: 2000 })) : null,
                kind === 'levelup' && d.style === 'embed' ? toggleRow('Show an XP progress bar', 'Like Arcane: how far the member is towards the next level.', d.progress, set('progress')) : null,
                toggleRow('Mention the member', 'Pings them even if {user} is not in the text.', d.ping, set('ping')),
                kind === 'welcome' ? toggleRow('Also send it to them in a private message', 'Sent as an embed or text. Members with DMs closed are skipped.', d.dm, set('dm')) : null,
                field('Delete after (seconds)', num(d.deleteAfter, set('deleteAfter'), { min: 0, max: 3600, width: 110 }), '0 keeps it. Only works while Oscar stays online.'),
                h('div', { class: 'help' }, `You can use: ${info.placeholders[kind].join('  ')}`),
                h('div', { class: 'dlabel' }, 'Preview'), preview,
                h('div', { class: 'row', style: 'margin-top:14px' },
                    h('button', { class: 'btn ghost', type: 'button', onclick: async e => { if (!confirm('Go back to the default look?')) return; const r = await run(e.target, () => api('POST', `guilds/${current.id}/designs/reset`, { kind }), 'Reset.'); if (r) { designData = r; touched = false; Object.assign(d, r.designs[kind].design); draw(); } } }, 'Reset to default')));
            drawPreview();
        };
        draw();
        return wrap;
    }
    let designData = null;

    // ---------- embed messages ----------

    async function embedsPage() {
        let data = await api('GET', `guilds/${current.id}/embeds`);
        const { channels } = current.meta;
        const box = h('div');
        const refresh = r => { data = r; draw(); };
        const draw = () => box.replaceChildren(data.posts.length ? data.posts.map(p => h('div', { class: 'amcard' },
            h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('strong', {}, p.name), h('div', { class: 'help' }, `# ${channels.find(c => c.id === p.channelId)?.name || 'deleted channel'} · posted ${when(p.createdAt)}`)),
                h('div', { class: 'row' },
                    h('button', { class: 'btn ghost small', type: 'button', onclick: () => editor(p) }, 'Edit'),
                    h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (!confirm(`Delete “${p.name}” and its message in Discord?`)) return; const r = await run(null, () => api('POST', `guilds/${current.id}/embeds/delete`, { id: p.id }), 'Deleted.'); if (r) refresh(r); } }, 'Delete'))),
            h('div', { style: 'margin-top:10px' }, embedView({ title: p.data.title, description: (p.data.description || '').slice(0, 160), color: p.data.color, fields: [], image: false, thumbnail: false }, p.data.links || [])))) : h('div', { class: 'notice' }, 'Nothing posted yet. Press “New embed” to design a message and post it to a channel.'));
        draw();

        function editor(existing) {
            const e = existing ? JSON.parse(JSON.stringify(existing.data)) : { name: '', content: '', title: '', titleUrl: '', description: '', color: '#D4AF37', author: '', thumbnailUrl: '', imageUrl: '', fields: [], links: [] };
            const target = { channelId: existing?.channelId || '' };
            const body = h('div', { class: 'editor' });
            const preview = h('div', { class: 'dpreview' });
            const drawPreview = () => preview.replaceChildren(messageView(e.content, { title: e.title, description: e.description, color: e.color, author: e.author, fields: e.fields.filter(f => f.name || f.value), image: !!e.imageUrl, thumbnail: !!e.thumbnailUrl }, e.links.filter(l => l.label || l.url)));
            const set = k => v => { e[k] = v; drawPreview(); };
            const draw = () => {
                body.replaceChildren(
                    h('div', { class: 'grid' },
                        field('Name (only you see this)', text(e.name, set('name'), { max: 60, placeholder: 'Server rules' })),
                        existing ? h('div') : field('Channel', channelPicker(channels, target.channelId, v => target.channelId = v, 'Choose a channel'))),
                    field('Text above the embed', text(e.content, set('content'), { max: 2000 }), 'Optional. Good for pinging a role.'),
                    h('div', { class: 'grid' }, field('Title', text(e.title, set('title'), { max: 256 })), field('Colour', h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#D4AF37', oninput: ev => set('color')(ev.target.value.toUpperCase()) }))),
                    field('Message', area(e.description, set('description'), { rows: 5, max: 4000 })),
                    h('div', { class: 'grid' }, field('Author line', text(e.author, set('author'), { max: 256 })), field('Title link', text(e.titleUrl, set('titleUrl'), { placeholder: 'https://…' }))),
                    h('div', { class: 'grid' }, field('Small picture link', text(e.thumbnailUrl, set('thumbnailUrl'), { placeholder: 'https://…' })), field('Big picture link', text(e.imageUrl, set('imageUrl'), { placeholder: 'https://…' }))),
                    field('Fields', h('div', {}, e.fields.map((f, i) => h('div', { class: 'row', style: 'margin-bottom:8px;align-items:flex-start' },
                        h('div', { class: 'grow' }, text(f.name, v => { f.name = v; drawPreview(); }, { max: 256, placeholder: 'Name' })), h('div', { class: 'grow' }, text(f.value, v => { f.value = v; drawPreview(); }, { max: 1024, placeholder: 'Value' })),
                        h('label', { class: 'q-req' }, h('input', { type: 'checkbox', checked: f.inline, onchange: ev => { f.inline = ev.target.checked; drawPreview(); } }), 'Side by side'),
                        h('button', { class: 'btn danger small', type: 'button', onclick: () => { e.fields.splice(i, 1); draw(); } }, '×'))),
                        h('button', { class: 'btn ghost small', type: 'button', disabled: e.fields.length >= data.limits.fields, onclick: () => { e.fields.push({ name: '', value: '', inline: false }); draw(); } }, 'Add a field'))),
                    field('Link buttons', h('div', {}, e.links.map((l, i) => h('div', { class: 'row', style: 'margin-bottom:8px' },
                        h('div', { class: 'grow' }, text(l.label, v => { l.label = v; drawPreview(); }, { max: 80, placeholder: 'Button name' })), h('div', { class: 'grow' }, text(l.url, v => { l.url = v; drawPreview(); }, { placeholder: 'https://…' })),
                        h('button', { class: 'btn danger small', type: 'button', onclick: () => { e.links.splice(i, 1); draw(); } }, '×'))),
                        h('button', { class: 'btn ghost small', type: 'button', disabled: e.links.length >= data.limits.links, onclick: () => { e.links.push({ label: '', url: '' }); draw(); } }, 'Add a button'))),
                    h('div', { class: 'dlabel' }, 'Preview'), preview);
                drawPreview();
            };
            draw();
            const close = modal(existing ? 'Edit embed' : 'New embed', h('div', {}, body, h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' },
                h('button', { class: 'btn', type: 'button', onclick: async b => {
                    const result = await run(b.target, () => existing ? api('PUT', `guilds/${current.id}/embeds`, { id: existing.id, embed: e }) : api('POST', `guilds/${current.id}/embeds`, { channelId: target.channelId, embed: e }), existing ? 'Message updated.' : 'Posted.');
                    if (result) { close(); refresh(result); }
                } }, existing ? 'Save changes' : 'Post to channel'))));
        }
        return [h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('h1', {}, 'Embed messages'), h('p', { class: 'sub' }, 'Design a message, post it to a channel, and edit it later without posting again.')), h('button', { class: 'btn', type: 'button', disabled: data.posts.length >= data.limits.max, onclick: () => editor(null) }, 'New embed')), box];
    }

    // ---------- role menus ----------

    async function roleMenusPage() {
        let data = await api('GET', `guilds/${current.id}/rolemenus`);
        const { channels, roles } = current.meta;
        const pickable = roles.filter(r => !r.managed);
        const box = h('div');
        const refresh = r => { data = r; draw(); };
        const roleName = id => roles.find(r => r.id === id)?.name || 'Deleted role';
        const draw = () => box.replaceChildren(data.menus.length ? data.menus.map(m => h('div', { class: 'amcard' },
            h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('strong', {}, m.data.title || 'Role menu'), h('div', { class: 'help' }, `# ${channels.find(c => c.id === m.channelId)?.name || 'deleted channel'} · ${m.mode === 'single' ? 'one role at a time' : 'members can pick several'}`)),
                h('div', { class: 'row' },
                    m.editable ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => editor(m) }, 'Edit') : h('span', { class: 'pill' }, 'Made with /rolemenu'),
                    h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (!confirm('Delete this menu and its message in Discord?')) return; const r = await run(null, () => api('POST', `guilds/${current.id}/rolemenus/delete`, { messageId: m.messageId }), 'Deleted.'); if (r) refresh(r); } }, 'Delete'))),
            h('div', { class: 'chips', style: 'margin-top:10px' }, m.roleIds.map(id => h('span', { class: 'chip' }, roleName(id)))))) : h('div', { class: 'notice' }, 'No role menus yet. Press “New menu” to make one.'));
        draw();

        function editor(existing) {
            const m = existing ? JSON.parse(JSON.stringify(existing.data)) : { title: '', description: '', color: '#D4AF37', mode: 'toggle', items: [{ roleId: '', label: '', emoji: '' }] };
            const target = { channelId: existing?.channelId || '' };
            const body = h('div', { class: 'editor' });
            const preview = h('div', { class: 'dpreview' });
            const drawPreview = () => preview.replaceChildren(messageView('', { title: m.title || 'Menu title', description: m.description || (m.mode === 'single' ? 'Pick one role.' : 'Press a button to add or remove a role.'), color: m.color }, m.items.filter(i => i.roleId).map(i => ({ label: `${i.emoji ? i.emoji + ' ' : ''}${i.label || roleName(i.roleId)}` }))));
            const set = k => v => { m[k] = v; drawPreview(); };
            const draw = () => {
                body.replaceChildren(
                    existing ? null : field('Channel', channelPicker(channels, target.channelId, v => target.channelId = v, 'Choose a channel')),
                    h('div', { class: 'grid' }, field('Title', text(m.title, set('title'), { max: 256, placeholder: 'Pick your roles' })), field('Colour', h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#D4AF37', oninput: ev => set('color')(ev.target.value.toUpperCase()) }))),
                    field('Text', area(m.description, set('description'), { rows: 3, max: 2000 }), 'Optional.'),
                    field('How it works', pills([['toggle', 'Members can pick several'], ['single', 'One role at a time']], m.mode, v => { m.mode = v; drawPreview(); })),
                    field('Roles', h('div', {}, m.items.map((item, i) => h('div', { class: 'row', style: 'margin-bottom:8px' },
                        select([{ value: '', label: 'Choose a role' }, ...pickable.map(r => ({ value: r.id, label: r.name }))], item.roleId, v => { item.roleId = v; drawPreview(); }),
                        h('div', { style: 'width:170px' }, text(item.label, v => { item.label = v; drawPreview(); }, { max: 80, placeholder: 'Button name' })),
                        h('div', { style: 'width:80px' }, text(item.emoji, v => { item.emoji = v; drawPreview(); }, { max: 64, placeholder: '😀' })),
                        h('button', { class: 'btn danger small', type: 'button', onclick: () => { m.items.splice(i, 1); draw(); } }, '×'))),
                        h('button', { class: 'btn ghost small', type: 'button', disabled: m.items.length >= data.limits.roles, onclick: () => { m.items.push({ roleId: '', label: '', emoji: '' }); draw(); } }, 'Add a role')),
                        'Oscar’s role must be above these roles. Roles with staff permissions are refused.'),
                    h('div', { class: 'dlabel' }, 'Preview'), preview);
                drawPreview();
            };
            draw();
            const close = modal(existing ? 'Edit role menu' : 'New role menu', h('div', {}, body, h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:16px' },
                h('button', { class: 'btn', type: 'button', onclick: async b => {
                    const clean = { ...m, items: m.items.filter(i => i.roleId) };
                    const result = await run(b.target, () => existing ? api('PUT', `guilds/${current.id}/rolemenus`, { messageId: existing.messageId, menu: clean }) : api('POST', `guilds/${current.id}/rolemenus`, { channelId: target.channelId, menu: clean }), existing ? 'Menu updated.' : 'Menu posted.');
                    if (result) { close(); refresh(result); }
                } }, existing ? 'Save changes' : 'Post menu'))));
        }
        return [h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', {}, h('h1', {}, 'Role menus'), h('p', { class: 'sub' }, 'Members press a button to give themselves a role.')), h('button', { class: 'btn', type: 'button', disabled: data.menus.length >= data.limits.max, onclick: () => editor(null) }, 'New menu')), box];
    }

    // ---------- tickets ----------

    const TICKET_TABS = [['settings', 'Settings'], ['panel', 'Panel'], ['categories', 'Categories'], ['messages', 'Messages']];

    async function ticketsPage() {
        const { tickets } = await api('GET', `guilds/${current.id}/tickets`);
        const ts = { ...tickets.settings, staffRoleIds: [...tickets.staffRoleIds], inactivityHours: tickets.inactivityHours };
        const types = tickets.types.map(t => ({ ...t, staffRoleIds: [...t.staffRoleIds], questions: t.questions.map(q => ({ ...q })) }));
        const panelState = { channelId: tickets.panel.channelId, messageId: tickets.panel.messageId };
        const { channels, categories, roles, name } = { ...current.meta };
        let tab = (location.hash || '#settings').slice(1);
        if (!TICKET_TABS.some(t => t[0] === tab)) tab = 'settings';

        const body = h('div');
        const tabs = h('div', { class: 'tabs' });
        const show = next => { tab = next; history.replaceState({}, '', `#${next}`); drawTabs(); draw(); };
        const drawTabs = () => tabs.replaceChildren(TICKET_TABS.map(([id, label]) => h('button', { type: 'button', class: id === tab ? 'active' : '', onclick: () => show(id) }, label)));

        const sample = (tag, n = 25) => `username-125${tag || 'XX'}${n}`;

        function panelPreview() {
            const fill = t => String(t || '').replace(/\{(server|guild)\}/gi, name);
            const box = h('div', { class: 'preview', style: `border-left-color:${ts.panel_color || '#D4AF37'}` });
            if (ts.panel_thumbnail) box.append(h('img', { class: 'thumb', src: ts.panel_thumbnail, alt: '' }));
            box.append(h('div', { class: 't' }, fill(ts.panel_title)), h('div', { class: 'd' }, fill(ts.panel_description)));
            if (ts.panel_image) box.append(h('img', { src: ts.panel_image, alt: '' }));
            const buttonColors = { primary: '#5865f2', secondary: '#4e5058', success: '#248046', danger: '#da373c' };
            box.append(ts.panel_style === 'menu'
                ? h('div', { class: 'fakebtn', style: 'background:#1e1f22;border:1px solid #3a3d44;display:block' }, `${fill(ts.panel_placeholder) || 'Select a support category'} ▾`)
                : h('div', { class: 'fakebtn', style: `background:${buttonColors[ts.panel_button_style] || buttonColors.primary}` }, `${ts.panel_button_emoji ? ts.panel_button_emoji + ' ' : ''}${fill(ts.panel_button_label)}`));
            return box;
        }

        function drawSettings() {
            return [
                card('Where tickets go', 'Each category can use its own Discord category (see Categories). This one is used when a category has none.',
                    field('Default Discord category', categoryPicker(categories, ts.category_id, v => ts.category_id = v, 'No category'), 'New ticket channels are created inside it.'),
                    field('Ticket log channel', channelPicker(channels, ts.log_channel_id, v => ts.log_channel_id = v), 'Opened, claimed, closed and deleted tickets are recorded here.'),
                    field('Transcript channel', channelPicker(channels, ts.transcript_channel_id, v => ts.transcript_channel_id = v, 'Same as the log channel'), 'Where the transcript of a closed ticket is saved.')),
                card('Staff', null,
                    field('Staff roles', rolePicker(roles, ts.staffRoleIds, v => ts.staffRoleIds = v), 'These roles can see and manage every ticket. Members with Manage Server always can.')),
                card('Limits', null, h('div', { class: 'grid' },
                    field('Open tickets per member', text(ts.max_open, v => ts.max_open = v, { type: 'number' })),
                    field('Close idle tickets after (hours)', text(ts.inactivityHours, v => ts.inactivityHours = v, { type: 'number' }), '0 turns it off.')))
            ];
        }

        function drawPanel() {
            const preview = h('div', {}, panelPreview());
            const refresh = () => preview.replaceChildren(panelPreview());
            const bind = (key, opts) => v => { ts[key] = v; refresh(); };
            const hexInput = h('input', { type: 'text', value: ts.panel_color, style: 'width:120px', oninput: e => { ts.panel_color = e.target.value; refresh(); } });
            const colorInput = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(ts.panel_color) ? ts.panel_color : '#D4AF37', oninput: e => { ts.panel_color = e.target.value.toUpperCase(); hexInput.value = ts.panel_color; refresh(); } });
            const channelSelect = channelPicker(channels, panelState.channelId, v => { panelState.channelId = v; postButton.textContent = label(); }, 'Choose a channel');
            const label = () => panelState.channelId && panelState.channelId === tickets.panel.channelId && tickets.panel.messageId ? 'Update panel' : 'Post panel';
            const postButton = h('button', { class: 'btn', type: 'button' }, label());
            postButton.addEventListener('click', async () => {
                postButton.disabled = true;
                try {
                    await save(false);
                    const result = await api('POST', `guilds/${current.id}/tickets/panel`, { channelId: panelState.channelId });
                    tickets.panel = result.panel;
                    postButton.textContent = label();
                    toast(result.updated ? 'Panel updated.' : 'Panel posted.');
                } catch (error) { toast(error.message, true); }
                finally { postButton.disabled = false; }
            });
            return [
                card('Look', 'This is what members see.',
                    field('Style', select([{ value: 'button', label: 'Button, then a category menu' }, { value: 'menu', label: 'Category menu on the panel' }], ts.panel_style, v => { ts.panel_style = v; refresh(); })),
                    field('Title', text(ts.panel_title, bind('panel_title'), { max: 256 })),
                    field('Description', area(ts.panel_description, bind('panel_description'), { rows: 6, max: 2000 }), 'Use {server} for the server name.'),
                    h('div', { class: 'grid' },
                        field('Colour', h('div', { class: 'row' }, colorInput, hexInput)),
                        field('Button text', text(ts.panel_button_label, bind('panel_button_label'), { max: 80 }))),
                    h('div', { class: 'grid' },
                        field('Button colour', select([{ value: 'primary', label: 'Blue' }, { value: 'secondary', label: 'Grey' }, { value: 'success', label: 'Green' }, { value: 'danger', label: 'Red' }], ts.panel_button_style, v => { ts.panel_button_style = v; refresh(); })),
                        field('Button emoji', text(ts.panel_button_emoji, bind('panel_button_emoji'), { max: 64, placeholder: 'Paste one emoji' }), 'One emoji. Leave empty for the default.')),
                    field('Menu placeholder', text(ts.panel_placeholder, bind('panel_placeholder'), { max: 150 }), 'The grey text on the category menu.'),
                    h('div', { class: 'grid' },
                        field('Big image link', text(ts.panel_image, bind('panel_image'), { type: 'url', placeholder: 'https://…' }), 'Shown under the text. Leave empty for none.'),
                        field('Small image link', text(ts.panel_thumbnail, bind('panel_thumbnail'), { type: 'url', placeholder: 'https://…' }), 'Shown in the corner.'))),
                card('Preview', null, preview),
                card('Post it', 'Choose the channel members open tickets from. Posting again in the same channel updates the existing panel.' + (tickets.serverNumber ? ` Ticket names in this server end in S${tickets.serverNumber}.` : ' This server gets its number, the S at the end of ticket names, when the panel is first posted.'),
                    h('div', { class: 'row' }, h('div', { class: 'grow' }, channelSelect), postButton))
            ];
        }

        function drawCategories() {
            const list = h('div');
            const drawList = () => {
                list.replaceChildren(types.map((type, i) => typeCard(type, i)), h('div', { class: 'row' },
                    h('button', { class: 'btn ghost', type: 'button', disabled: types.length >= tickets.limits.maxTypes, onclick: () => { types.push({ key: '', label: 'New category', description: '', tag: '', color: '#5865F2', categoryId: '', staffRoleIds: [], questions: [{ id: '', label: 'How can we help?', style: 'paragraph', required: true }], enabled: true, _open: true }); drawList(); } }, 'Add category'),
                    h('button', { class: 'btn danger', type: 'button', onclick: resetTypes }, 'Reset to defaults')));
            };
            const move = (i, dir) => { const j = i + dir; if (j < 0 || j >= types.length) return; [types[i], types[j]] = [types[j], types[i]]; drawList(); };

            function typeCard(type, i) {
                const exampleName = h('code', {}, sample(type.tag));
                const questions = h('div');
                const drawQuestions = () => {
                    questions.replaceChildren(type.questions.map((q, qi) => h('div', { class: 'question' },
                        text(q.label, v => q.label = v, { max: 45, placeholder: 'Question' }),
                        select([{ value: 'short', label: 'Short answer' }, { value: 'paragraph', label: 'Long answer' }], q.style, v => q.style = v),
                        h('label', { class: 'q-req' }, h('input', { type: 'checkbox', checked: q.required !== false, onchange: e => q.required = e.target.checked }), 'Required'),
                        h('button', { class: 'btn danger small', type: 'button', onclick: () => { type.questions.splice(qi, 1); drawQuestions(); } }, '×'))),
                        h('button', { class: 'btn ghost small', type: 'button', disabled: type.questions.length >= tickets.limits.maxQuestions, onclick: () => { type.questions.push({ id: '', label: '', style: 'short', required: true }); drawQuestions(); } }, 'Add question'),
                        type.questions.length ? null : h('div', { class: 'help' }, 'With no questions the ticket opens straight away.'));
                };
                drawQuestions();
                const body = h('div', { class: 'body' },
                    h('div', { class: 'grid', style: 'margin-top:14px' },
                        field('Name', text(type.label, v => { type.label = v; titleEl.textContent = v || 'Untitled'; }, { max: 80 })),
                        field('Short code', text(type.tag, v => { type.tag = v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5); exampleName.textContent = sample(type.tag); }, { max: 5, placeholder: 'Made from the name' }), h('span', {}, 'Ticket names look like ', exampleName))),
                    field('Description', text(type.description, v => type.description = v, { max: 100 }), 'Shown under the name in the menu.'),
                    h('div', { class: 'grid' },
                        field('Colour', h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(type.color) ? type.color : '#5865F2', oninput: e => type.color = e.target.value.toUpperCase() })),
                        field('Create tickets in', categoryPicker(categories, type.categoryId, v => type.categoryId = v, 'Use the default category'))),
                    field('Extra staff roles', rolePicker(roles, type.staffRoleIds, v => type.staffRoleIds = v, 20), 'Added on top of the main staff roles, only for this category.'),
                    h('div', { class: 'field' }, h('label', {}, 'Questions'), h('div', { class: 'help' }, 'Members answer these before the ticket opens (up to 5).'), questions),
                    h('div', { class: 'row', style: 'margin-top:10px' },
                        h('button', { class: 'btn ghost small', type: 'button', onclick: () => move(i, -1) }, 'Move up'),
                        h('button', { class: 'btn ghost small', type: 'button', onclick: () => move(i, 1) }, 'Move down'),
                        h('button', { class: 'btn danger small', type: 'button', onclick: () => { if (confirm(`Delete “${type.label}”? Existing tickets are kept.`)) { types.splice(i, 1); drawList(); } } }, 'Delete')));
                body.hidden = !type._open;
                const titleEl = h('div', { class: 'title' }, type.label || 'Untitled');
                const bar = h('div', { class: 'bar', onclick: e => { if (e.target.closest('.switch')) return; type._open = !type._open; body.hidden = !type._open; } },
                    h('i', { class: 'dot', style: `background:${type.color}` }), titleEl,
                    h('span', { class: 'help' }, type.enabled ? 'Shown' : 'Hidden'), toggle(type.enabled, v => { type.enabled = v; bar.querySelector('.help').textContent = v ? 'Shown' : 'Hidden'; }));
                return h('div', { class: 'type' }, bar, body);
            }

            async function resetTypes() {
                if (!confirm('Replace all categories with the defaults? Existing tickets are kept.')) return;
                try {
                    const result = await api('POST', `guilds/${current.id}/tickets/reset`, {});
                    types.splice(0, types.length, ...result.tickets.types.map(t => ({ ...t, staffRoleIds: [...t.staffRoleIds], questions: t.questions.map(q => ({ ...q })) })));
                    drawList();
                    toast('Categories reset.');
                } catch (error) { toast(error.message, true); }
            }

            drawList();
            return [
                h('div', { class: 'notice' }, 'Ticket channels are named ', h('code', {}, 'username-125GS25'), ': 125 is how many tickets this server has had in total, GS is the category’s short code, and 25 is how many tickets that category has had. Discord shows channel names in lowercase.'),
                list
            ];
        }

        function drawMessages() {
            return [
                card('Message inside a new ticket', 'The first message in every ticket.',
                    field('Title', text(ts.welcome_title, v => ts.welcome_title = v, { max: 256 }), 'You can use {server}.'),
                    field('Message', area(ts.welcome_message, v => ts.welcome_message = v, { rows: 5, max: 1500 }), 'You can use {user}, {server} and {category}.'),
                    field('Image link', text(ts.welcome_image, v => ts.welcome_image = v, { type: 'url', placeholder: 'https://…' }), 'Shown at the bottom. Leave empty for none.')),
                card('Guidelines', 'A second message with the rules for the ticket. Leave it empty to skip it.',
                    field(null, area(ts.guidelines, v => ts.guidelines = v, { rows: 6, max: 1500 })))
            ];
        }

        const draw = () => body.replaceChildren(...[drawSettings, drawPanel, drawCategories, drawMessages][TICKET_TABS.findIndex(t => t[0] === tab)]().flat());

        async function save(notify = true) {
            const payload = {
                category_id: ts.category_id, log_channel_id: ts.log_channel_id, transcript_channel_id: ts.transcript_channel_id,
                max_open: Number(ts.max_open), panel_style: ts.panel_style, panel_title: ts.panel_title, panel_description: ts.panel_description,
                panel_color: ts.panel_color, panel_image: ts.panel_image, panel_thumbnail: ts.panel_thumbnail, panel_button_label: ts.panel_button_label,
                welcome_message: ts.welcome_message, guidelines: ts.guidelines,
                panel_button_style: ts.panel_button_style, panel_button_emoji: ts.panel_button_emoji, panel_placeholder: ts.panel_placeholder,
                welcome_title: ts.welcome_title, welcome_image: ts.welcome_image, staffRoleIds: ts.staffRoleIds, inactivityHours: Number(ts.inactivityHours)
            };
            await api('PUT', `guilds/${current.id}/tickets/settings`, payload);
            const result = await api('PUT', `guilds/${current.id}/tickets/types`, { types: types.map(({ _open, ...t }) => t) });
            result.tickets.types.forEach((saved, i) => { if (types[i]) { types[i].key = saved.key; types[i].tag = saved.tag; } });
            if (tab === 'categories') draw();
        }

        drawTabs(); draw();
        return [h('h1', {}, 'Tickets'), h('p', { class: 'sub' }, 'Panels, categories, questions and where tickets are created.'), tabs, body, saveBar(() => save())];
    }

    const PAGES = {
        '': modulesPage, commands: commandsPage, general: generalPage, moderation: moderationPage, automod: automodPage, raid: raidPage,
        honeypot: honeypotPage, logs: logsPage, welcome: welcomePage, levels: levelsPage, staff: staffPage,
        automessage: autoMessagePage, autoresponder: autoresponderPage, embeds: embedsPage, rolemenus: roleMenusPage, birthdays: birthdaysPage, suggestions: suggestionsPage, voice: voicePage, invites: invitesPage, tags: tagsPage, sticky: stickyPage, tickets: ticketsPage
    };

    // ---------- router ----------

    let metaLoadedAt = 0;

    async function render() {
        resetForm();
        const parts = location.pathname.replace(/\/+$/, '').split('/').filter(Boolean); // dashboard, server, id, page
        try {
            if (root.dataset.error === 'login') {
                root.replaceChildren(h('div', { class: 'landing' }, h('div', { class: 'box' }, h('h1', {}, 'Login failed'), h('p', { class: 'sub' }, 'The login could not be verified. Please try again.'), h('a', { class: 'btn', href: '/dashboard/login' }, 'Sign in with Discord'))));
                return;
            }
            if (!me) {
                try { me = await api('GET', 'me'); } catch { return landing(); }
            }
            if (parts[1] !== 'server' || !parts[2]) return serverList();

            const guild = me.guilds.find(g => g.id === parts[2]);
            if (!guild || !guild.installed) return serverList();
            const data = await api('GET', `guilds/${guild.id}/overview`);
            current = { id: guild.id, meta: data.meta };
            metaLoadedAt = Date.now();
            const page = parts[3] || '';
            const build = PAGES[page] || modulesPage;
            const content = await build();
            shell(PAGES[page] ? page : '', content);
        } catch (error) {
            toast(error.message, true);
        }
    }

    // Coming back to the tab: pick up channels and roles that changed in Discord meanwhile.
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible' || !current || form.dirty || document.querySelector('.overlay')) return;
        if (Date.now() - metaLoadedAt < 60000) return;
        try {
            const data = await api('GET', `guilds/${current.id}/overview`);
            metaLoadedAt = Date.now();
            if (JSON.stringify(data.meta) !== JSON.stringify(current.meta) && !form.dirty) { await render(); toast('Channels and roles were updated.'); }
        } catch { /* try again next time */ }
    });

    render();
})();
