// Oscar dashboard behaviour. No libraries; every control here is backed by a real endpoint.
(function () {
    'use strict';

    var root = document.documentElement;
    var PREFS_KEY = 'oscar-dash-prefs';
    var DEFAULT_PREFS = { theme: 'system', accent: 'blue', density: 'comfortable', motion: 'system', hour: 'auto', zone: 'auto' };

    function loadPrefs() {
        try { return Object.assign({}, DEFAULT_PREFS, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')); }
        catch (e) { return Object.assign({}, DEFAULT_PREFS); }
    }
    function savePrefs(prefs) {
        try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* private mode: the look just won't persist */ }
    }
    function applyPrefs(prefs) {
        root.setAttribute('data-theme', prefs.theme);
        root.setAttribute('data-accent', prefs.accent);
        root.setAttribute('data-density', prefs.density);
        root.setAttribute('data-motion', prefs.motion);
    }

    function $(selector, scope) { return (scope || document).querySelector(selector); }
    function $all(selector, scope) { return Array.prototype.slice.call((scope || document).querySelectorAll(selector)); }
    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    // Toasts

    var toastBox = $('.toasts');
    function toast(message, kind) {
        if (!toastBox) return;
        var node = el('div', 'toast ' + (kind || ''), message);
        toastBox.appendChild(node);
        setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, kind === 'error' ? 7000 : 3800);
    }

    // Times: shown in the member's own time zone unless they chose otherwise.

    function formatTime(iso) {
        var prefs = loadPrefs();
        var date = new Date(iso);
        if (isNaN(date.getTime())) return iso;
        var options = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
        if (prefs.hour === '24') options.hour12 = false;
        if (prefs.hour === '12') options.hour12 = true;
        if (prefs.zone === 'utc') options.timeZone = 'UTC';
        try { return date.toLocaleString(undefined, options); } catch (e) { return date.toISOString(); }
    }
    function formatTimes(scope) {
        $all('time[datetime]', scope).forEach(function (node) { node.textContent = formatTime(node.getAttribute('datetime')); });
    }

    // Mobile navigation

    var menuButton = $('.menu-btn');
    function setNav(open) {
        document.body.classList.toggle('nav-open', open);
        if (menuButton) menuButton.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (!open && menuButton) menuButton.focus();
    }
    if (menuButton) {
        menuButton.addEventListener('click', function () {
            var open = !document.body.classList.contains('nav-open');
            setNav(open);
            if (open) { var first = $('.nav a'); if (first) first.focus(); }
        });
        var scrim = $('.scrim');
        if (scrim) scrim.addEventListener('click', function () { setNav(false); });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && document.body.classList.contains('nav-open')) setNav(false);
        });
    }

    // Settings forms: unsaved changes, saving and feedback

    function serialize(form) {
        var pairs = [];
        new FormData(form).forEach(function (value, key) { if (key !== 'csrf') pairs.push(key + '=' + value); });
        return pairs.join('&');
    }

    function initSettingsForm(form) {
        var bar = $('.savebar', form);
        var saveButton = $('[type="submit"]', bar);
        var baseline = serialize(form);
        var alertBox = $('.alert', form.parentNode);

        function dirty() { return serialize(form) !== baseline; }
        function refresh() { bar.hidden = !dirty(); }

        form.addEventListener('input', refresh);
        form.addEventListener('change', refresh);

        $('[data-reset]', bar).addEventListener('click', function () {
            form.reset();
            $all('textarea[maxlength]', form).forEach(updateCounter);
            refresh();
        });

        window.addEventListener('beforeunload', function (event) {
            if (dirty()) { event.preventDefault(); event.returnValue = ''; }
        });

        document.addEventListener('keydown', function (event) {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && dirty()) {
                event.preventDefault();
                form.requestSubmit();
            }
        });

        form.addEventListener('submit', function (event) {
            event.preventDefault();
            if (saveButton.disabled) return;
            saveButton.disabled = true;
            saveButton.classList.add('loading');

            var body = new URLSearchParams(new FormData(form)).toString();
            fetch(form.action, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
                body: body
            }).then(function (response) {
                return response.json().catch(function () { return {}; }).then(function (data) { return { status: response.status, data: data }; });
            }).then(function (result) {
                if (result.data && result.data.ok) {
                    baseline = serialize(form);
                    refresh();
                    if (alertBox) alertBox.remove();
                    toast(result.data.message || 'Saved.', 'ok');
                } else {
                    var messages = (result.data && result.data.errors) || [result.status === 429 ? 'Too many requests. Wait a moment and try again.' : (result.status === 403 ? 'Your session expired or you no longer have access. Reload the page.' : 'Could not save. Nothing was changed.')];
                    toast(messages.join(' '), 'error');
                }
            }).catch(function () {
                toast('Could not reach Oscar. Your changes are still here; try again.', 'error');
            }).then(function () {
                saveButton.disabled = false;
                saveButton.classList.remove('loading');
            });
        });
    }

    function updateCounter(area) {
        var counter = area.parentNode.querySelector('.counter');
        if (counter) counter.textContent = area.value.length + ' / ' + area.getAttribute('maxlength');
    }
    $all('textarea[maxlength]').forEach(function (area) {
        updateCounter(area);
        area.addEventListener('input', function () { updateCounter(area); });
    });

    $all('form[data-settings]').forEach(initSettingsForm);

    // Role colours come from data attributes, because inline styles are not allowed here.
    $all('.dot[data-color]').forEach(function (dot) { dot.style.setProperty('background', dot.getAttribute('data-color')); });

    // Appearance page

    var appearance = $('[data-appearance]');
    if (appearance) {
        var prefs = loadPrefs();
        $all('input[type="radio"]', appearance).forEach(function (input) {
            input.checked = prefs[input.name] === input.value;
            input.addEventListener('change', function () {
                prefs[input.name] = input.value;
                savePrefs(prefs);
                applyPrefs(prefs);
                formatTimes();
                toast('Saved on this device.', 'ok');
            });
        });
        var reset = $('[data-prefs-reset]', appearance);
        if (reset) reset.addEventListener('click', function () {
            prefs = Object.assign({}, DEFAULT_PREFS);
            savePrefs(prefs);
            applyPrefs(prefs);
            $all('input[type="radio"]', appearance).forEach(function (input) { input.checked = prefs[input.name] === input.value; });
            formatTimes();
            toast('Appearance reset.', 'ok');
        });
    }

    // Overview: real numbers from the bot, drawn here

    var overview = $('[data-overview]');

    function number(n) { return Number(n || 0).toLocaleString(); }

    function duration(seconds) {
        var d = Math.floor(seconds / 86400), h = Math.floor(seconds % 86400 / 3600), m = Math.floor(seconds % 3600 / 60);
        return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm';
    }

    function stat(key, value, sub) {
        var box = el('div', 'stat');
        box.appendChild(el('div', 'k', key));
        box.appendChild(el('div', 'v', value));
        if (sub) box.appendChild(el('div', 's', sub));
        return box;
    }

    var SVG = 'http://www.w3.org/2000/svg';
    function svg(tag, attrs) {
        var node = document.createElementNS(SVG, tag);
        Object.keys(attrs || {}).forEach(function (name) { node.setAttribute(name, attrs[name]); });
        return node;
    }

    // Grouped bars, one group per day. series: [{ name, values, cls }]
    function chart(days, series, summary) {
        var W = 560, H = 190, left = 34, bottom = 26, top = 10;
        var peak = 1;
        series.forEach(function (s) { s.values.forEach(function (v) { if (v > peak) peak = v; }); });
        var nice = peak <= 4 ? peak : Math.ceil(peak / 4) * 4;

        var root = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'chart', role: 'img', 'aria-label': summary });
        [0, 0.5, 1].forEach(function (f) {
            var y = top + (H - top - bottom) * (1 - f);
            root.appendChild(svg('line', { x1: left, x2: W, y1: y, y2: y, class: 'grid-line' }));
            var label = svg('text', { x: left - 6, y: y + 4, 'text-anchor': 'end' });
            label.textContent = Math.round(nice * f);
            root.appendChild(label);
        });

        var slot = (W - left) / days.length;
        var barW = Math.max(3, Math.min(14, (slot - 6) / series.length));
        days.forEach(function (day, i) {
            series.forEach(function (s, j) {
                var value = s.values[i];
                var h = (H - top - bottom) * (value / nice);
                var x = left + slot * i + (slot - barW * series.length) / 2 + barW * j;
                var rect = svg('rect', { x: x, y: H - bottom - h, width: barW, height: Math.max(h, value ? 1 : 0), rx: 1.5, class: s.cls });
                var title = svg('title');
                title.textContent = day.label + ': ' + value + ' ' + s.name.toLowerCase();
                rect.appendChild(title);
                root.appendChild(rect);
            });
            if (i % 2 === 0) {
                var tick = svg('text', { x: left + slot * i + slot / 2, y: H - 8, 'text-anchor': 'middle' });
                tick.textContent = day.label;
                root.appendChild(tick);
            }
        });
        return root;
    }

    function chartCard(title, days, series, emptyText) {
        var card = el('section', 'card');
        var head = el('div', 'card-head');
        head.appendChild(el('h3', '', title));
        card.appendChild(head);
        var body = el('div', 'card-body');
        var total = 0;
        series.forEach(function (s) { s.values.forEach(function (v) { total += v; }); });
        if (!total) {
            body.appendChild(el('div', 'empty', emptyText));
        } else {
            var summary = title + ': ' + series.map(function (s) { return s.values.reduce(function (a, b) { return a + b; }, 0) + ' ' + s.name.toLowerCase(); }).join(', ') + ' in the last ' + days.length + ' days.';
            body.appendChild(chart(days, series, summary));
            if (series.length > 1) {
                var legend = el('div', 'legend');
                series.forEach(function (s) {
                    var item = el('span');
                    var swatch = el('i'); swatch.className = s.cls === 'bar-a' ? 'a' : 'b';
                    item.appendChild(swatch); item.appendChild(document.createTextNode(s.name));
                    legend.appendChild(item);
                });
                body.appendChild(legend);
            }
        }
        card.appendChild(body);
        return card;
    }

    function listCard(title, items, render, emptyText) {
        var card = el('section', 'card');
        var head = el('div', 'card-head'); head.appendChild(el('h3', '', title)); card.appendChild(head);
        var body = el('div', 'card-body');
        if (!items.length) body.appendChild(el('div', 'empty', emptyText));
        else { var list = el('ul', 'list'); items.forEach(function (item) { list.appendChild(render(item)); }); body.appendChild(list); }
        card.appendChild(body);
        return card;
    }

    function timeNode(iso) { var t = el('time', '', iso); t.setAttribute('datetime', iso); t.textContent = formatTime(iso); return t; }

    function renderOverview(data) {
        var stats = $('[data-slot="stats"]', overview);
        stats.textContent = '';
        stats.appendChild(stat('Members', number(data.server.members), data.server.online != null ? number(data.server.online) + ' online' : ''));
        stats.appendChild(stat('Latency', data.bot.ping >= 0 ? Math.round(data.bot.ping) + ' ms' : 'n/a', 'Connected to Discord'));
        stats.appendChild(stat('Uptime', duration(data.bot.uptimeSeconds), 'Since the last restart'));
        stats.appendChild(stat('Modules on', data.modules.filter(function (m) { return m.enabled; }).length + ' of ' + data.modules.length));

        var modules = $('[data-slot="modules"]', overview);
        modules.textContent = '';
        data.modules.forEach(function (m) {
            var link = el('a', 'pill' + (m.enabled ? ' on' : ''));
            link.href = m.href;
            link.appendChild(el('i'));
            link.appendChild(document.createTextNode(m.label + (m.enabled ? '' : ' (off)')));
            modules.appendChild(link);
        });

        var charts = $('[data-slot="charts"]', overview);
        charts.textContent = '';
        var days = data.series.days;
        charts.appendChild(chartCard('Members joining and leaving', days, [
            { name: 'Joined', values: data.series.joins, cls: 'bar-a' },
            { name: 'Left', values: data.series.leaves, cls: 'bar-b' }
        ], 'No joins or leaves recorded in the last ' + days.length + ' days.'));
        charts.appendChild(chartCard('Messages per day', days, [{ name: 'Messages', values: data.series.messages, cls: 'bar-a' }], 'No message counts yet. Oscar counts messages from staff activity tracking.'));
        charts.appendChild(chartCard('Moderation cases', days, [{ name: 'Cases', values: data.series.cases, cls: 'bar-a' }], 'No moderation cases in the last ' + days.length + ' days.'));

        var commands = el('section', 'card');
        var head = el('div', 'card-head'); head.appendChild(el('h3', '', 'Most used commands')); commands.appendChild(head);
        var body = el('div', 'card-body');
        if (!data.commands.length) body.appendChild(el('div', 'empty', 'No commands used yet.'));
        else {
            var max = data.commands[0].uses || 1;
            var bars = el('ul', 'bars');
            data.commands.forEach(function (c) {
                var li = el('li');
                li.appendChild(el('span', 'name', '/' + c.name));
                var track = el('span', 'track'); var fill = el('span', 'fill');
                fill.style.setProperty('--w', Math.max(3, Math.round(c.uses / max * 100)) + '%');
                track.appendChild(fill); li.appendChild(track);
                li.appendChild(el('span', 'n', number(c.uses)));
                bars.appendChild(li);
            });
            body.appendChild(bars);
        }
        commands.appendChild(body);
        charts.appendChild(commands);

        var recent = $('[data-slot="recent"]', overview);
        recent.textContent = '';
        recent.appendChild(listCard('Recent moderation', data.recentCases, function (c) {
            var li = el('li'); var main = el('div', 'main');
            main.appendChild(el('div', 'title', 'Case ' + c.id + ' · ' + c.action));
            main.appendChild(el('div', 'detail', c.target + ' by ' + c.moderator + (c.reason ? ' · ' + c.reason : '')));
            li.appendChild(main); li.appendChild(timeNode(c.at)); return li;
        }, 'No moderation cases yet.'));
        recent.appendChild(listCard('Recent dashboard and command changes', data.recentChanges, function (c) {
            var li = el('li'); var main = el('div', 'main');
            main.appendChild(el('div', 'title', c.label));
            main.appendChild(el('div', 'detail', c.summary + ' · ' + c.by));
            li.appendChild(main); li.appendChild(timeNode(c.at)); return li;
        }, 'No setting changes recorded yet.'));

        overview.classList.remove('is-loading');
    }

    var slotNames = ['stats', 'modules', 'charts', 'recent'];
    var skeletons = {};

    function showSkeletons() {
        slotNames.forEach(function (name) { $('[data-slot="' + name + '"]', overview).innerHTML = skeletons[name]; });
    }

    function loadOverview() {
        overview.classList.add('is-loading');
        var error = $('[data-slot="error"]', overview);
        error.hidden = true;
        fetch(overview.getAttribute('data-url'), { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
            .then(function (response) { if (!response.ok) throw new Error('status ' + response.status); return response.json(); })
            .then(renderOverview)
            .catch(function () {
                slotNames.forEach(function (name) { $('[data-slot="' + name + '"]', overview).textContent = ''; });
                error.hidden = false;
            });
    }

    if (overview) {
        // The loading placeholders are in the page itself; keep a copy so Retry can bring them back.
        slotNames.forEach(function (name) { skeletons[name] = $('[data-slot="' + name + '"]', overview).innerHTML; });
        $('[data-retry]', overview).addEventListener('click', function () {
            showSkeletons();
            loadOverview();
        });
        loadOverview();
    }

    formatTimes();
})();
