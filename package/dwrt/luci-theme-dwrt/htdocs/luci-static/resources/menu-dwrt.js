'use strict';
'require baseclass';
'require ui';

/* 图标按菜单节点的名字取，没有的用默认图标 */
const ICONS = {
	status: '<path d="M4 19V11M10 19V5M16 19v-6M21 19H3"/>',
	system: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.200 2.200M16.200 16.200l2.200 2.200M18.400 5.600l-2.200 2.200M7.800 16.200l-2.200 2.200"/>',
	network: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3.500 3 3.500 15 0 18M12 3c-3.500 3-3.500 15 0 18"/>',
	services: '<rect x="4" y="4" width="6.500" height="6.500" rx="1.800"/><rect x="13.500" y="4" width="6.500" height="6.500" rx="1.800"/><rect x="4" y="13.500" width="6.500" height="6.500" rx="1.800"/><rect x="13.500" y="13.500" width="6.500" height="6.500" rx="1.800"/>',
	vpn: '<path d="M12 3l7 3v5c0 4.500-3 8.300-7 10-4-1.700-7-5.500-7-10V6z"/><path d="M9.500 12l2 2 3.500-4"/>',
	nas: '<rect x="4" y="4" width="16" height="7" rx="2"/><rect x="4" y="13" width="16" height="7" rx="2"/><path d="M8 7.500h.01M8 16.500h.01"/>',
	logout: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
	other: '<circle cx="12" cy="12" r="8"/><path d="M8.500 12h.01M12 12h.01M15.500 12h.01"/>'
};

function icon(name) {
	const span = E('span', { 'class': 'dw-ic', 'aria-hidden': 'true' });
	span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name] ?? ICONS.other}</svg>`;
	return span;
}

/*
 * 分段标签的滑块。位置写进 CSS 变量，由 dwrt.css 画出并过渡。
 * 页面脚本只管切换选中项，这里负责跟过去。
 */
const SEGMENTS = '.tabs, .cbi-tabmenu, .nc .seg';
const sized = new ResizeObserver(list => list.forEach(e => slide(e.target)));

function slide(box) {
	const on = box.querySelector(':scope > .active, :scope > .cbi-tab, :scope > [aria-pressed="true"]');

	/* 还没显示出来时量不到宽度，等 ResizeObserver 再叫 */
	if (!on?.offsetWidth)
		return;

	const x = `${on.offsetLeft}px`, moved = box.classList.contains('dw-seg-move') && box.style.getPropertyValue('--seg-x') !== x;

	box.style.setProperty('--seg-x', x);
	box.style.setProperty('--seg-w', `${on.offsetWidth}px`);

	if (moved) {
		/* 重新触发水滴动画 */
		box.classList.remove('dw-seg-go');
		void box.offsetWidth;
		box.classList.add('dw-seg-go');
	}

	if (!box.classList.contains('dw-seg')) {
		/* 第一次直接就位，之后才有动画 */
		box.classList.add('dw-seg');
		box.scrollLeft = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
		requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('dw-seg-move')));
	}
	else if (box.scrollWidth > box.clientWidth) {
		box.scrollTo({ left: on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
	}
}

/* 右上角的外观菜单。读写和生效由 header.ut 里的 dwAppearance 负责 */
const LOOKS = [
	[ 'auto', '跟随系统', '<circle cx="12" cy="12" r="8.500"/><path d="M12 3.500a8.500 8.500 0 0 1 0 17z" fill="currentColor"/>' ],
	[ 'light', '浅色', '<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M18.700 5.300l-1.400 1.400M6.700 17.300l-1.400 1.400"/>' ],
	[ 'dark', '深色', '<path d="M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z"/>' ]
];

function setupLook() {
	const box = document.querySelector('#dw-look'), look = window.dwAppearance;
	if (!box || !look)
		return;

	const svg = path => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
	box.innerHTML = '<button type="button" class="dw-look-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="dw-look-menu"></button>' +
		`<div class="dw-look-menu" id="dw-look-menu" role="menu" aria-label="外观" hidden>${LOOKS.map(([ id, name, path ]) =>
			`<button type="button" role="menuitemradio" tabindex="-1" data-look="${id}">${svg(path)}<span>${name}</span>${svg('<path d="M5 12.500l4.500 4.500L19 7.500"/>')}</button>`).join('')}</div>`;

	const [ button, menu ] = box.children, items = [ ...menu.children ];

	const sync = () => {
		const [ id, name, path ] = LOOKS.find(x => x[0] === look.get());
		button.innerHTML = svg(path);
		button.title = `外观：${name}`;
		button.setAttribute('aria-label', button.title);
		items.forEach(x => x.setAttribute('aria-checked', String(x.dataset.look === id)));
	};
	const open = on => {
		menu.hidden = !on;
		button.setAttribute('aria-expanded', String(on));
	};
	const pick = id => {
		const run = () => { look.set(id); sync(); };
		open(false);
		button.focus({ preventScroll: true });
		if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches)
			document.startViewTransition(run);
		else
			run();
	};

	button.addEventListener('click', () => {
		open(menu.hidden);
		if (!menu.hidden)
			items.find(x => x.getAttribute('aria-checked') === 'true').focus({ preventScroll: true });
	});
	menu.addEventListener('click', ev => {
		const item = ev.target.closest('[data-look]');
		if (item)
			pick(item.dataset.look);
	});
	box.addEventListener('keydown', ev => {
		if (menu.hidden)
			return;
		const at = items.indexOf(document.activeElement), n = items.length;
		const to = { ArrowDown: (at + 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1 }[ev.key];
		if (to != null) {
			ev.preventDefault();
			items[to].focus();
		}
		else if (ev.key === 'Escape') {
			open(false);
			button.focus();
		}
	});
	box.addEventListener('focusout', ev => { if (ev.relatedTarget && !box.contains(ev.relatedTarget)) open(false); });
	document.addEventListener('pointerdown', ev => { if (!box.contains(ev.target)) open(false); });
	document.documentElement.addEventListener('dw-appearance', sync);
	sync();
}

function watchSegments() {
	const add = node => {
		if (node.nodeType !== 1)
			return;
		for (const box of [ ...(node.matches(SEGMENTS) ? [ node ] : []), ...node.querySelectorAll(SEGMENTS) ])
			sized.observe(box);
	};
	new MutationObserver(list => {
		const changed = new Set();
		for (const m of list) {
			if (m.type === 'childList')
				m.addedNodes.forEach(add);
			else if (m.target.parentNode?.matches?.(SEGMENTS))
				changed.add(m.target.parentNode);
		}
		changed.forEach(slide);
	}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: [ 'class', 'aria-pressed' ] });
	add(document.body);
}

return baseclass.extend({
	__init__() {
		setupLook();
		ui.menu.load().then(tree => this.render(tree));
	},

	render(tree) {
		const path = L.env.dispatchpath, modes = ui.menu.getChildren(tree);
		const mode = modes.find(m => m.name === (L.env.requestpath[0] ?? modes[0]?.name)) ?? modes[0];

		if (mode)
			this.renderMain(mode, path);

		if (modes.length > 1)
			document.querySelector('#mainmenu').append(E('ul', { 'class': 'dw-modes' }, modes.map(m =>
				E('li', {}, [ E('a', { 'href': L.url(m.name), 'aria-current': m === mode ? 'true' : null }, [ _(m.title) ]) ]))));

		let node = tree, url = '';
		for (let i = 0; i < 3 && node; i++) {
			node = path[i] ? node.children?.[path[i]] : null;
			url += `${url ? '/' : ''}${path[i]}`;
		}
		if (node)
			this.renderTabs(node, url, 3);

		this.setupDrawer();
		watchSegments();
	},

	renderMain(mode, path) {
		/* 菜单自己滚动，退出固定在底部 */
		const list = E('ul', { 'class': 'dw-menu' }), foot = E('ul', { 'class': 'dw-menu dw-foot' });

		for (const group of ui.menu.getChildren(mode)) {
			const items = ui.menu.getChildren(group), active = path[1] === group.name;

			if (!items.length) {
				(group.name === 'logout' ? foot : list).append(E('li', {}, [
					E('a', { 'href': L.url(mode.name, group.name), 'aria-current': active ? 'page' : null }, [ icon(group.name), E('span', {}, [ _(group.title) ]) ])
				]));
				continue;
			}

			const id = `dw-group-${group.name}`;
			const sub = E('ul', { 'id': id }, items.map(item =>
				E('li', {}, [ E('a', { 'href': L.url(mode.name, group.name, item.name), 'aria-current': active && path[2] === item.name ? 'page' : null }, [ _(item.title) ]) ])));
			const button = E('button', { 'type': 'button', 'aria-expanded': String(active), 'aria-controls': id, 'click': () => {
				const open = button.getAttribute('aria-expanded') !== 'true';
				button.setAttribute('aria-expanded', String(open));
				sub.hidden = !open;
			} }, [ icon(group.name), E('span', {}, [ _(group.title) ]) ]);

			sub.hidden = !active;
			list.append(E('li', { 'class': active ? 'active' : '' }, [ button, sub ]));
		}

		document.querySelector('#mainmenu').append(list, foot);
		/* 只滚动菜单本身，不影响页面 */
		const current = list.querySelector('ul [aria-current]');
		if (current && current.offsetTop > list.clientHeight - 40)
			list.scrollTop = current.offsetTop - list.clientHeight / 2;
	},

	renderTabs(node, url, level) {
		const box = document.querySelector('#tabmenu'), items = ui.menu.getChildren(node);
		if (!items.length)
			return;

		let active = null;
		box.append(E('ul', { 'class': 'tabs' }, items.map(item => {
			const on = L.env.dispatchpath[level] === item.name;
			if (on)
				active = item;
			return E('li', { 'class': `tabmenu-item-${item.name}${on ? ' active' : ''}` }, [ E('a', { 'href': L.url(url, item.name), 'aria-current': on ? 'page' : null }, [ _(item.title) ]) ]);
		})));
		box.style.display = '';

		/* 这一排是换页面的链接：先让滑块滑过去，新页面随后打开 */
		const list = box.lastElementChild, mark = li => [ ...list.children ].forEach(x => x.classList.toggle('active', x === li));
		const current = list.querySelector('.active');
		list.addEventListener('click', ev => {
			const li = ev.target.closest('li');
			if (li && !ev.defaultPrevented && !ev.button && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey)
				mark(li);
		});
		window.addEventListener('pageshow', ev => { if (ev.persisted) mark(current); });

		if (active)
			this.renderTabs(active, `${url}/${active.name}`, level + 1);
	},

	setupDrawer() {
		const root = document.documentElement, side = document.querySelector('#dw-side'), main = document.querySelector('#dw-main');
		const toggle = document.querySelector('#dw-toggle'), narrow = window.matchMedia('(max-width: 900px)');

		const set = open => {
			const drawer = narrow.matches;
			root.classList.toggle('dw-open', drawer && open);
			side.inert = drawer && !open;
			main.inert = drawer && open;
			toggle.setAttribute('aria-expanded', String(drawer && open));
		};
		const close = () => { if (root.classList.contains('dw-open')) { set(false); toggle.focus(); } };

		toggle.addEventListener('click', () => { set(true); side.querySelector('[aria-current], a, button')?.focus({ preventScroll: true }); });
		document.querySelector('#dw-scrim').addEventListener('click', close);
		document.addEventListener('keydown', ev => { if (ev.key === 'Escape') close(); });
		narrow.addEventListener('change', () => set(false));
		set(false);

		/* 大标题滚出屏幕后，顶栏才显示标题 */
		const scrolled = () => root.classList.toggle('dw-scrolled', window.scrollY > 44);
		window.addEventListener('scroll', scrolled, { passive: true });
		scrolled();
	}
});
