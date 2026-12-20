// Applies the saved look before the page paints, so there is no flash of the wrong theme.
(function () {
    var prefs = {};
    try { prefs = JSON.parse(localStorage.getItem('oscar-dash-prefs') || '{}') || {}; } catch (e) { prefs = {}; }
    var root = document.documentElement;
    root.setAttribute('data-theme', prefs.theme || 'system');
    root.setAttribute('data-accent', prefs.accent || 'blue');
    root.setAttribute('data-density', prefs.density || 'comfortable');
    root.setAttribute('data-motion', prefs.motion || 'system');
})();
