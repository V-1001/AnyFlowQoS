'use strict';
'require view';

// AnyFlowQoS in LuCI (Network › AnyFlowQoS): the same page as the PC preview (Flow monitor, Policies, Flow library),
// loaded from /luci-static/resources/anyflowqos/. window.AFQ_ROUTER tells afq-env.js to answer the page's requests
// from the router's own rpcd object "anyflowqos" through this LuCI session. CSS is scoped to .afq-app.

const ASSETS = 'anyflowqos';

function loadScript(src) {
	return new Promise((resolve, reject) => {
		const s = document.createElement('script');
		s.src = src;
		s.onload = resolve;
		s.onerror = () => reject(new Error('could not load ' + src));
		document.body.appendChild(s);
	});
}

return view.extend({
	load: function() {
		return Promise.all([
			fetch(L.resource(ASSETS + '/app.html'), { cache: 'no-cache' }).then(r => r.text()),
			fetch(L.resource(ASSETS + '/files.json'), { cache: 'no-cache' }).then(r => r.json())
		]);
	},

	render: function([ html, files ]) {
		const css = E('link', { 'rel': 'stylesheet', 'href': L.resource(ASSETS + '/style.css') + '?v=' + files.version });
		// Page theme saved in this browser (mode-switch.js). Default (nothing saved yet): our own look from theme-afq.css;
		// 'luci' follows the LuCI theme instead.
		let own = true;
		try { own = localStorage.getItem('afq-theme') != 'luci'; } catch (e) {}
		const theme = own ? E('link', { 'rel': 'stylesheet', 'id': 'afqThemeCss', 'href': L.resource(ASSETS + '/theme-afq.css') + '?v=' + files.version }) : '';
		const look = E('link', { 'rel': 'stylesheet', 'id': 'afqConsoleCss', 'href': L.resource(ASSETS + '/console.css') + '?v=' + files.version });
		const root = E('div', { 'class': (own ? 'afq-app afq-own' : 'afq-app') + ' afq-console' });
		root.innerHTML = html;
		window.AFQ_ROUTER = true;
		// Sticky cells and dialogs need a solid background: use the LuCI theme's own page color.
		const paint = () => {
			let el = root.parentElement, bg = null;
			for (; el; el = el.parentElement) {
				const c = getComputedStyle(el).backgroundColor;
				if (c && c != 'rgba(0, 0, 0, 0)' && c != 'transparent') { bg = c; break; }
			}
			root.style.setProperty('--afq-bg', bg || '#fff');
			// A fully opaque version for tooltips and option lists (a theme may use a see-through page color).
			let solid = null;
			for (el = root.parentElement; el; el = el.parentElement) {
				const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(getComputedStyle(el).backgroundColor);
				if (m && (m[4] == null || +m[4] >= 0.95)) { solid = 'rgb(' + m[1] + ',' + m[2] + ',' + m[3] + ')'; break; }
			}
			if (!solid) solid = matchMedia('(prefers-color-scheme: dark)').matches ? '#1e1e1e' : '#fff';
			root.style.setProperty('--afq-solid', solid);
		};
		window.setTimeout(paint, 0);
		// 0.9.64.74: themes with a light/dark switch (Argon's header button sets data-argon-mode on <html>; others change a
		// class) change the page color without a reload. Read it again then, after the theme's color fade has finished.
		let again = null;
		const repaint = () => {
			if (!root.isConnected) { watch.disconnect(); return; }
			window.clearTimeout(again);
			again = window.setTimeout(paint, 450);
			window.setTimeout(paint, 60);
		};
		const watch = new MutationObserver(repaint);
		watch.observe(document.documentElement, { attributes: true, attributeFilter: [ 'class', 'data-argon-mode', 'data-theme', 'data-darkmode', 'data-bs-theme' ] });
		if (document.body) watch.observe(document.body, { attributes: true, attributeFilter: [ 'class', 'data-theme', 'data-darkmode' ] });
		try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint); } catch (e) {}
		// Scripts in the page's order; each one may use globals of the ones before it.
		window.setTimeout(() => files.scripts.reduce((p, name) => p.then(() => loadScript(L.resource(ASSETS + '/' + name) + '?v=' + files.version)), Promise.resolve())
			.catch(e => root.prepend(E('p', { 'class': 'alert-message warning' }, String(e.message || e)))), 0);
		return E('div', {}, [ css, theme, look, root ]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
