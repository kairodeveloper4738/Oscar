(() => {
    'use strict';

    // Public leaderboard. It only shows what a server chose to make public:
    // a name, a picture, level, XP and message count.
    const root = document.getElementById('board');
    const guildId = root.dataset.guild;

    const el = (tag, attrs = {}, ...kids) => {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, v);
        for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
        return node;
    };
    const number = n => Number(n).toLocaleString();

    async function load() {
        try {
            const response = await fetch(`/dashboard/leaderboard/${guildId}/data`, { headers: { Accept: 'application/json' } });
            if (!response.ok) throw new Error('This leaderboard is not available.');
            const data = await response.json();
            document.title = `${data.name} leaderboard`;

            root.replaceChildren(el('div', { class: 'lb' },
                el('div', { class: 'lb-head' },
                    data.icon ? el('img', { class: 'lb-icon', src: data.icon, alt: '' }) : el('div', { class: 'lb-icon' }, data.name[0] || '?'),
                    el('div', {}, el('h1', {}, data.name), el('p', { class: 'sub' }, 'Leaderboard · top 100'))),
                data.entries.length ? el('div', { class: 'lb-list' }, data.entries.map(e => el('div', { class: `lb-row${e.rank <= 3 ? ' top' : ''}` },
                    el('div', { class: 'lb-rank' }, `#${e.rank}`),
                    e.avatar ? el('img', { class: 'lb-ava', src: e.avatar, alt: '', loading: 'lazy' }) : el('div', { class: 'lb-ava' }),
                    el('div', { class: 'lb-name' }, e.name, el('div', { class: 'lb-bar' }, el('div', { style: `width:${Math.min(100, Math.round((e.xp / (e.need || 1)) * 100))}%` }))),
                    el('div', { class: 'lb-stats' }, el('strong', {}, `Level ${e.level}`), el('span', {}, `${number(e.messages)} message${e.messages === 1 ? '' : 's'}`)))))
                    : el('p', { class: 'sub' }, 'Nobody has earned XP yet.')));
        } catch (error) {
            root.replaceChildren(el('div', { class: 'lb' }, el('h1', {}, 'Leaderboard'), el('p', { class: 'sub' }, error.message)));
        }
    }

    load();
})();
