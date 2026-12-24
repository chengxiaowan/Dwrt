'use strict';
'require baseclass';
'require rpc';
'require fs';
'require uci';

/*
 * 首页与网络中心共用：流量采集、应用图标、分类汇总、网速图。
 * 不要轮询 `sqm-npu-ctl status`：它每次运行都会在 /tmp/run 漏下一个
 * sqm-npu-oafdb.meta.tmp.* 文件。
 */

const callDevice = rpc.declare({ object: 'network.device', method: 'status', params: [ 'name' ], expect: { '': {} } });

const CTL = '/usr/sbin/sqm-npu-ctl', PERIOD = 3, KEEP = 60, WINDOW = 4, ONLINE_SEC = 600;
const G = 1024 ** 3, M = 1024 ** 2;

/* 路由器把认不出的流量默认归到「影音」，所以 app_id 为 0 的一律显示为未识别 */
const CATS = { 0: '未识别', 1: '游戏', 2: '通话', 3: '直播', 4: '影音', 5: '社交', 6: '网页购物', 7: '办公', 8: '云盘', 9: '下载', 10: '代理隧道', 11: 'BT / P2P', 12: '系统' };
const TYPES = {
	pc: [ '电脑', '<rect x="4" y="5" width="16" height="11" rx="2"/><path d="M2 20h20"/>' ],
	phone: [ '手机、平板', '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>' ],
	tv: [ '电视', '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/>' ],
	game: [ '游戏机', '<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 11v3M5.500 12.500h3M16 12h.01M18 14h.01"/>' ],
	nas: [ 'NAS、服务器', '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6M9 11h6M12 17h.01"/>' ],
	net: [ '路由器、AP', '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.500h.01M11 16.500h.01M12 13V9M8.500 6.500a5 5 0 0 1 7 0M6 4a8.500 8.500 0 0 1 12 0"/>' ],
	cam: [ '摄像头', '<circle cx="12" cy="10" r="7"/><circle cx="12" cy="10" r="2.500"/><path d="M8 21h8"/>' ],
	speaker: [ '音箱', '<rect x="6" y="3" width="12" height="18" rx="4"/><circle cx="12" cy="14" r="3"/><path d="M12 7h.01"/>' ],
	iot: [ '智能家居', '<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="M12 11v4M10 13h4"/>' ],
	other: [ '其他', '<circle cx="12" cy="12" r="8"/><path d="M9.800 9.600a2.300 2.300 0 1 1 3.200 2.200c-.7.3-1 .8-1 1.500M12 16h.01"/>' ]
};
const GUESS = [
	[ 'net', /router|wifi|be6500|mesh|\bap\b|switch-?\d+p/i ], [ 'speaker', /speaker|homepod|音箱/i ], [ 'cam', /camera|cam\b|摄像/i ],
	[ 'game', /^switch|playstation|\bps[45]\b|xbox|游戏/i ], [ 'nas', /nas|server$|synology|diskstation|qnap/i ],
	[ 'tv', /\btv\b|tv$|电视|appletv|shield/i ], [ 'phone', /iphone|ipad|phone|android|pixel|galaxy|redmi|手机|平板/i ],
	[ 'iot', /plug|blanket|roborock|partner|sensor|light|washer|vacuum|^mi-|xiaomi|yeelink|chuangmi|插座/i ],
	[ 'pc', /macbook|imac|mac-?mini|laptop|desktop|-pc$|^pc|windows|eva_|电脑/i ]
];

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const n0 = v => Number(v) || 0;
const pad = v => String(v).padStart(2, '0');
const split = k => k >= 1000 ? [ (k / 1000).toFixed(k >= 1e5 ? 0 : 1), 'Mbps' ] : [ String(Math.round(k)), 'Kbps' ];
const rt = k => split(k).join(' ');
const size = b => b >= G ? `${(b / G).toFixed(1)} GB` : b >= M ? `${Math.round(b / M)} MB` : `${Math.ceil(b / 1024)} KB`;
const ago = s => s < 3600 ? `${Math.max(1, Math.round(s / 60))} 分钟前` : s < 86400 ? `${Math.round(s / 3600)} 小时前` : `${Math.round(s / 86400)} 天前`;

/* 应用名称、图标和页面要用到的配置 */
function load() {
	return Promise.all([
		L.resolveDefault(uci.load('sqm-npu')),
		L.resolveDefault(uci.load('dwrt_center')),
		L.resolveDefault(fs.read_direct('/tmp/run/sqm-npu-apps.json', 'json'), {}),
		L.resolveDefault(fetch(L.resource('zte-sqm-icons/apps.json'), { cache: 'no-cache' }).then(r => r.ok ? r.json() : null), null)
	]);
}

const root = cls => E('div', { 'class': `nc cbi-map${/bootstrap/.test(L.env.media) ? ' nc-plain' : ''}${cls ? ` ${cls}` : ''}` });
const css = () => E('link', { 'rel': 'stylesheet', 'href': `${L.resource('dwrt/network-center.css')}?v=7` });

function kit(data) {
	const appNames = data[2]?.apps ?? {}, icons = data[3]?.apps ? data[3] : null;
	const sprite = `${L.resource('zte-sqm-icons/sprite.webp')}?v=${Object.keys(icons?.apps ?? {}).length}`;
	const icon = d => `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24">${TYPES[d.type][1]}</svg></span>`;
	const catName = id => CATS[n0(id)] ?? CATS[0];
	const appLabel = a => n0(a.app_id) ? (a.app_name || appNames[a.app_id]?.name || '未知应用') : '未识别的流量';
	function appIcon(id, name, cls) {
		const p = icons?.apps?.[id];
		if (n0(id) && Array.isArray(p)) {
			const C = n0(icons.cols), H = n0(icons.rows), at = (v, m) => m > 1 ? n0(v) / (m - 1) * 100 : 0;
			return `<span class="app ${cls ?? ''}" aria-hidden="true" style="background-image:url('${esc(sprite)}');background-size:${C * 100}% ${H * 100}%;background-position:${at(p[0], C)}% ${at(p[1], H)}%"></span>`;
		}
		return `<span class="app ${cls ?? ''}" aria-hidden="true">${n0(id) ? esc([ ...name ][0]) : '·'}</span>`;
	}
	const appTag = (a, cls) => a ? `<span class="an">${appIcon(a.app_id, appLabel(a), cls)}<span class="t">${esc(appLabel(a))}</span></span>` : '';
	const catOf = a => n0(a.app_id) ? n0(a.cat_id) : 0;

	function categories(src) {
		const map = {};
		for (const c of src.clients ?? [])
			for (const a of c.apps ?? []) {
				const id = catOf(a), cat = map[id] ??= { id, b: 0, apps: {} };
				const it = cat.apps[n0(a.app_id)] ??= { app_id: n0(a.app_id), app_name: a.app_name, b: 0, by: {} };
				const b = n0(a.bytes), who = c.hostname && c.hostname !== '*' ? c.hostname : (c.ip || c.mac);
				cat.b += b;
				it.b += b;
				it.by[who] = (it.by[who] ?? 0) + b;
			}
		return Object.values(map).filter(c => c.b > 0).sort((a, b) => b.b - a.b)
			.map(c => ({ ...c, apps: Object.values(c.apps).sort((x, y) => y.b - x.b) }));
	}

	return { icon, catName, appLabel, appIcon, appTag, catOf, categories };
}

/* 实时数据：refresh() 之后读 devices、snap、conns、hist、error */
function live() {
	const wan = uci.get('sqm-npu', 'wan', 'wan_ifname') || 'pppoe-wan';
	const hist = [], samples = [];
	let wanPrev = null, conns = {}, devices = [], snap = {}, error = '';

	const typeOf = d => {
		const saved = uci.get('dwrt_center', d.sid, 'type');
		return TYPES[saved] ? saved : (GUESS.find(g => g[1].test(d.name)) ?? [ 'other' ])[0];
	};
	const limits = () => Object.fromEntries((conns.host_limits ?? []).filter(l => n0(l.up_kbps) || n0(l.down_kbps))
		.map(l => [ String(l.mac).toLowerCase(), { up: n0(l.up_kbps), down: n0(l.down_kbps) } ]));

	const mergeUnknown = apps => {
		const l = apps.filter(a => n0(a.app_id)), b = apps.reduce((s, a) => s + (n0(a.app_id) ? 0 : n0(a.bytes)), 0);
		return (b ? l.concat([ { app_id: 0, bytes: b } ]) : l).sort((x, y) => n0(y.bytes) - n0(x.bytes));
	};

	function buildDevices() {
		const last = samples[samples.length - 1], first = samples[0], dt = (last.t - first.t) / 1000, lim = limits();
		devices = (snap.clients ?? []).map(c => {
			const mac = String(c.mac).toLowerCase(), p = first.c[mac], q = last.c[mac];
			const kb = i => dt > 0 && p && q ? Math.max(0, (q[i] - p[i]) * 8 / 1000 / dt) : 0;
			const d = {
				mac, sid: `d${mac.replace(/[^0-9a-f]/g, '')}`, ip: c.ip || '', idle: n0(c.idle_sec),
				name: c.hostname && c.hostname !== '*' ? c.hostname : (c.ip || mac),
				down: kb(0), up: kb(1), day: n0(c.rx_bytes), dayUp: n0(c.tx_bytes), slots: c.slots ?? [],
				apps: mergeUnknown(c.apps ?? []), lim: lim[mac] ?? null
			};
			d.on = d.idle < ONLINE_SEC;
			d.type = typeOf(d);
			/* 占比太小的识别结果多半是误判，不作为代表应用 */
			d.top = d.apps.find(a => n0(a.app_id) && n0(a.bytes) >= (d.day + d.dayUp) * .05);
			return d;
		});
	}

	function refresh() {
		return Promise.all([
			fs.exec_direct(CTL, [ 'mac-snap' ], 'json'),
			L.resolveDefault(fs.exec_direct(CTL, [ 'connections' ], 'json'), {}),
			L.resolveDefault(callDevice(wan), {})
		]).then(([ s, c, w ]) => {
			const t = Date.now();
			error = s?.available ? '' : '没有拿到流量数据，请确认「设置」里的智能流控已启用。';
			snap = s ?? {};
			conns = c ?? {};
			samples.push({ t, c: Object.fromEntries((snap.clients ?? []).map(x => [ String(x.mac).toLowerCase(), [ n0(x.rx_bytes), n0(x.tx_bytes) ] ])) });
			if (samples.length > WINDOW)
				samples.shift();
			const st = w?.statistics;
			if (st) {
				if (wanPrev && t > wanPrev.t) {
					const f = 8 / (t - wanPrev.t);
					hist.push([ Math.max(0, (st.rx_bytes - wanPrev.rx) * f), Math.max(0, (st.tx_bytes - wanPrev.tx) * f), t ]);
					if (hist.length > KEEP)
						hist.shift();
				}
				wanPrev = { t, rx: st.rx_bytes, tx: st.tx_bytes };
			}
			buildDevices();
		}).catch(e => { error = `读取数据失败：${e?.message ?? e}`; });
	}

	return {
		refresh, hist,
		get devices() { return devices; }, get snap() { return snap; }, get conns() { return conns; },
		get error() { return error; }, get warm() { return samples.length > 1; }
	};
}

/* 网速图：返回重画函数；鼠标停在图上时，除非 force，否则不重画 */
function plot(find, hist) {
	let hover = null;

	function chart() {
		const el = find();
		if (!el)
			return;
		if (hist.length < 2) {
			el.innerHTML = '<div class="wait">正在测量网速…</div>';
			return;
		}
		const W = el.clientWidth, H = el.clientHeight, l = 44, b = 22, t = 8, w = W - l - 4, h = H - t - b, n = hist.length - 1;
		const raw = Math.max(.1, ...hist.map(p => Math.max(p[0], p[1]) / 1000));
		const step = [ .05, .1, .2, .5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000 ].find(s => raw / s <= 4) ?? 2500, max = Math.ceil(raw / step) * step;
		const x = i => l + w - (n - i) / (KEEP - 1) * w, y = v => t + h - v / 1000 / max * h;
		const path = k => hist.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p[k]).toFixed(1)}`).join('');
		let g = '';
		for (let i = 0; i <= Math.round(max / step); i++) {
			const v = +(i * step).toFixed(2);
			g += `<line x1="${l}" x2="${W - 4}" y1="${y(v * 1000)}" y2="${y(v * 1000)}" stroke="var(--line)"/><text x="${l - 8}" y="${y(v * 1000) + 4}" text-anchor="end">${v}</text>`;
		}
		if (hover != null)
			hover = Math.min(hover, n);
		const i = hover ?? n, p = hist[i], dot = (k, c) => `<circle cx="${x(i)}" cy="${y(p[k])}" r="4" fill="${c}" stroke="var(--face)" stroke-width="2"/>`;
		el.innerHTML = `<svg role="img" aria-label="最近 3 分钟的下载和上传网速，单位 Mbps">${g}<path d="${path(0)}L${x(n)} ${y(0)}L${x(0)} ${y(0)}Z" fill="var(--ac)" opacity=".1"/><path d="${path(0)}" fill="none" stroke="var(--ac)" stroke-width="2" stroke-linejoin="round"/><path d="${path(1)}" fill="none" stroke="var(--up)" stroke-width="2" stroke-linejoin="round"/>${hover != null ? `<line x1="${x(i)}" x2="${x(i)}" y1="${t}" y2="${t + h}" stroke="var(--mut)"/>` : ''}${dot(0, 'var(--ac)')}${dot(1, 'var(--up)')}<text x="${l}" y="${H - 4}">3 分钟前</text><text x="${W - 4}" y="${H - 4}" text-anchor="end">现在（Mbps）</text></svg>` +
			(hover != null ? `<div class="tip" style="${x(i) > W / 2 ? `right:${W - x(i) + 10}` : `left:${x(i) + 10}`}px"><div class="mut">${Math.round((hist[n][2] - p[2]) / 1000)} 秒前</div><div><i class="key"></i><b>${rt(p[0])}</b> 下载</div><div><i class="key u"></i><b>${rt(p[1])}</b> 上传</div></div>` : '');
		el.onpointermove = e => { hover = Math.max(0, Math.min(n, Math.round(n - (1 - (e.clientX - el.getBoundingClientRect().left - l) / w) * (KEEP - 1)))); chart(); };
		el.onpointerleave = () => { hover = null; chart(); };
	}

	return force => { if (force || hover == null) chart(); };
}

return baseclass.extend({ CTL, PERIOD, CATS, TYPES, esc, n0, pad, split, rt, size, ago, load, root, css, kit, live, plot });
