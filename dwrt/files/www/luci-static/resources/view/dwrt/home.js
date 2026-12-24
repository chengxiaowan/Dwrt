'use strict';
'require view';
'require rpc';
'require poll';
'require dwrt.util as util';

/*
 * 卡片式概览。只读，数据全部来自系统已有的接口。
 * 上游的概览页没有改动，挂在「系统详情」下。
 */

const get = (object, method) => {
	const call = rpc.declare({ object, method, expect: { '': {} } });
	return () => L.resolveDefault(call(), {});
};
const callBoard = get('system', 'board'), callInfo = get('system', 'info'), callCpu = get('luci', 'getCPUUsage'), callTemp = get('luci', 'getTempInfo');
const callDevs = get('luci-rpc', 'getNetworkDevices'), callIfaces = get('network.interface', 'dump');
const callPon = get('luci.zte-pon', 'status_json'), callTs = get('tailscale', 'get_status'), callFw = get('luci.fwupdate', 'status');

const { PERIOD, esc, n0, split, rt, size } = util;
const SLOW = 10;	/* 光纤、接口、远程访问每 10 次刷新读一次 */
const RX_MIN = -30, RX_MAX = -5, RX_LOW = -27, RX_HIGH = -8;

const IC = {
	globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
	router: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.500h.01M11 16.500h.01M12 13V9M8.500 6.500a5 5 0 0 1 7 0"/>',
	port: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 16v-5h2.500V8.500h5V11H17v5"/>',
	fiber: '<path d="M3 17c6 0 5-10 11-10h1"/><circle cx="18" cy="7" r="3"/><path d="M3 21c9 0 7-8 12-8"/>',
	link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700L12 17"/>',
	users: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 5a3.500 3.500 0 0 1 0 6.500M18 14.500a6.500 6.500 0 0 1 3.500 5.500"/>',
	grid: '<rect x="4" y="4" width="6.500" height="6.500" rx="1.500"/><rect x="13.500" y="4" width="6.500" height="6.500" rx="1.500"/><rect x="4" y="13.500" width="6.500" height="6.500" rx="1.500"/><rect x="13.500" y="13.500" width="6.500" height="6.500" rx="1.500"/>',
	wifi: '<path d="M2.500 9a14 14 0 0 1 19 0M6 13a9 9 0 0 1 12 0M9.300 16.500a4 4 0 0 1 5.400 0M12 20h.01"/>',
	list: '<path d="M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01"/>',
	forward: '<path d="M4 7h12l-3-3M20 17H8l3 3"/>',
	update: '<path d="M12 4v11M7.500 11 12 15.500 16.500 11M5 20h14"/>',
	term: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
	power: '<path d="M12 3v9M6.500 7a8 8 0 1 0 11 0"/>'
};
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
const LINKS = [
	[ 'wifi', '无线', 'admin/network/wireless' ], [ 'list', '固定 IP', 'admin/network/dhcp' ], [ 'forward', '端口转发', 'admin/network/firewall/forwards' ],
	[ 'update', '固件更新', 'admin/system/fwupdate' ], [ 'term', '终端', 'admin/system/ttyd/ttyd' ], [ 'power', '重启', 'admin/system/reboot' ]
];

const span = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分` : `${m} 分钟`; };
const cgnat = ip => { const [ a, b ] = String(ip).split('.').map(Number); return a === 100 && b >= 64 && b < 128; };
const inner = ip => { const [ a, b ] = String(ip).split('.').map(Number); return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168); };
const pill = (cls, t) => `<span class="pill ${cls}"><i></i>${esc(t)}</span>`;
const linkSpeed = s => s >= 1000 ? `${s / 1000}G` : `${s}M`;

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load() {
		return Promise.all([ util.load(), callBoard() ]);
	},

	render([ common, board ]) {
		if (common[3])
			new Image().src = L.resource('zte-sqm-icons/sprite.webp') + `?v=${Object.keys(common[3].apps ?? {}).length}`;
		const { icon, appLabel, appIcon, appTag, categories } = util.kit(common);
		const live = util.live(), root = util.root('nc-home'), $ = s => root.querySelector(s);
		const chart = util.plot(() => $('#chart'), live.hist);
		const center = h => `${L.url('admin/network/center')}${h ? `#${h}` : ''}`;
		let D = { info: {}, cpu: {}, temp: {}, devs: {}, ifaces: [], pon: {}, ts: {}, fw: {} }, round = 0;
		const seen = {};

		function refresh() {
			const slow = round++ % SLOW === 0;
			return Promise.all([
				live.refresh(), callInfo(), callCpu(), callTemp(), callDevs(),
				slow ? Promise.all([ callIfaces(), callPon(), callTs() ]) : null,
				round === 1 ? callFw() : null
			]).then(([ , info, cpu, temp, devs, s, fw ]) => {
				Object.assign(D, { info, cpu, temp, devs });
				if (s) {
					D.ifaces = s[0].interface ?? [];
					try { D.pon = JSON.parse(s[1].stdout); } catch (e) { D.pon = {}; }
					D.ts = s[2];
				}
				if (fw)
					D.fw = fw;
			});
		}

		/* ---------- 数据 ---------- */
		const byRoute = r => D.ifaces.find(i => i.up && (i.route ?? []).some(x => x.target === r && n0(x.mask) === 0));
		const wan4 = () => byRoute('0.0.0.0'), wan6 = () => byRoute('::');

		/* ---------- 卡片内容 ---------- */
		const wanState = () => wan4() || wan6() ? pill('ok', '已联网') : pill('bad', '未联网');
		const rates = () => [ [ '下载', '', 0 ], [ '上传', 'u', 1 ] ].map(([ t, c, k ]) => {
			const [ v, u ] = split(live.hist[live.hist.length - 1]?.[k] ?? 0);
			return `<div class="rate ${c}"><span class="mut"><i class="key ${c}"></i>${t}</span><b>${v}<small>${u}</small></b></div>`;
		}).join('');
		const wanFacts = () => {
			const w = wan4(), v6 = wan6(), ip = w?.['ipv4-address']?.[0]?.address;
			const pd = v6?.['ipv6-prefix']?.[0], a6 = pd ? `${pd.address}/${pd.mask}` : v6?.['ipv6-address']?.[0]?.address;
			return [
				[ !ip ? 'IPv4' : cgnat(ip) || inner(ip) ? 'IPv4（运营商内网）' : 'IPv4（公网）', ip ?? '没有获取到' ],
				[ pd ? 'IPv6 前缀' : 'IPv6', a6 ?? '没有获取到' ],
				[ '本次已连接', w ? span(n0(w.uptime)) : '—' ],
				[ '连接数', n0(live.conns.total).toLocaleString() ]
			].map(([ k, v ]) => `<div><span class="mut sm">${k}</span><b class="num" title="${esc(v)}">${esc(v)}</b></div>`).join('');
		};

		const ring = (name, pct, note) => {
			const p = Math.max(0, Math.min(100, Math.round(pct))), c = 2 * Math.PI * 30;
			return `<div class="ring ${p >= 90 ? 'hot' : ''}"><svg viewBox="0 0 72 72" role="img" aria-label="${name} ${p}%"><circle cx="36" cy="36" r="30"/><circle class="v" cx="36" cy="36" r="30" stroke-dasharray="${p / 100 * c} ${c}" transform="rotate(-90 36 36)" ${p ? '' : 'visibility="hidden"'}/><text x="36" y="41" text-anchor="middle">${p}%</text></svg><b>${name}</b><span class="mut sm num">${note}</span></div>`;
		};
		const router = () => {
			const m = D.info.memory ?? {}, r = D.info.root ?? {}, used = n0(m.total) - n0(m.available), temp = /([\d.]+)/.exec(String(D.temp.tempinfo ?? '').replace(/^[^:]*:/, ''))?.[1];
			const rows = [ [ '型号', String(board.model ?? '—').replace(/^ZTE ZXEN /, '') ], [ '芯片温度', temp ? `${Math.round(temp)} °C` : '—' ], [ '已运行', span(n0(D.info.uptime)) ], [ '固件', board.release ? `${board.release.version} ${String(board.release.revision).split('-')[0]}` : '—' ] ];
			return `<div class="rings">${ring('处理器', parseFloat(D.cpu.cpuusage) || 0, `${n0(D.info.load?.[0] / 65536).toFixed(2)} 负载`)}${ring('内存', m.total ? used / m.total * 100 : 0, `${size(used)}`)}${ring('存储', r.total ? r.used / r.total * 100 : 0, `${size(n0(r.used) * 1024)}`)}</div>` +
				`<dl>${rows.map(([ k, v ]) => `<div><dt class="mut">${k}</dt><dd class="num">${esc(v)}</dd></div>`).join('')}</dl>`;
		};

		const ponOk = () => /UP|O5|REGISTERED|OPERATION/i.test(D.pon.driver?.onu_state ?? '');
		const ports = () => {
			const l = Object.values(D.devs).filter(d => /^lan\d+$/.test(d.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
			const tile = (ic, name, on, t) => `<div class="port ${on ? 'on' : ''}">${svg(ic)}<b>${esc(name)}</b><span class="sm num">${on ? t : '未连接'}</span></div>`;
			return (D.pon.driver?.present ? tile('fiber', '光口', ponOk(), /^(xg|10g)/i.test(D.pon.driver.mode) ? '10G' : '已连接') : '') +
				l.map(d => tile('port', d.name.toUpperCase(), !!d.link?.carrier, n0(d.link?.speed) > 0 ? linkSpeed(d.link.speed) : '已连接')).join('');
		};

		const fiberState = () => {
			const rx = D.pon.optical?.rx_power_dbm;
			if (!D.pon.driver?.present)
				return pill('off', '没有数据');
			if (!ponOk())
				return pill('bad', '未注册');
			return rx < RX_LOW ? pill('warn', '光偏弱') : rx > RX_HIGH ? pill('warn', '光偏强') : pill('ok', '正常');
		};
		const fiber = () => {
			const o = D.pon.optical ?? {}, rx = o.rx_power_dbm, at = v => (Math.max(RX_MIN, Math.min(RX_MAX, v)) - RX_MIN) / (RX_MAX - RX_MIN) * 100;
			if (!o.ddm_valid || typeof rx !== 'number')
				return '<div class="empty">没有读到光模块数据</div>';
			return `<div class="big num">${rx.toFixed(1)}<small>dBm 接收光功率</small></div>
<div class="scale" role="img" aria-label="接收光功率 ${rx.toFixed(1)} dBm，正常范围 ${RX_LOW} 到 ${RX_HIGH}"><i style="left:${at(RX_LOW)}%;right:${100 - at(RX_HIGH)}%"></i><u style="left:${at(rx)}%"></u></div>
<div class="axis mut sm num"><span>弱</span><span>正常 ${RX_LOW} 至 ${RX_HIGH}</span><span>强</span></div>
<dl><div><dt class="mut">发送光功率</dt><dd class="num">${n0(o.tx_power_dbm).toFixed(1)} dBm</dd></div><div><dt class="mut">光模块温度</dt><dd class="num">${Math.round(n0(o.temp_c))} °C</dd></div></dl>`;
		};

		const remote = () => {
			const zt = D.ifaces.find(i => i.interface === 'zerotier'), peers = Object.values(D.ts.peers ?? {});
			const ztDev = Object.values(D.devs).some(d => /^zt/.test(d.name) && d.up);
			const l = [];
			if (D.ts.status)
				l.push([ 'Tailscale', 'admin/services/tailscale', D.ts.status === 'running', D.ts.status === 'running' ? `另有 ${peers.filter(p => p.online).length} 台设备在线` : '没有登录或未启动' ]);
			if (zt || ztDev)
				l.push([ 'ZeroTier', 'admin/vpn/zerotier', !!zt?.up || ztDev, zt?.up || ztDev ? '已加入网络' : '未连接' ]);
			return l.map(([ n, u, on, t ]) => `<a class="row rem" href="${L.url(u)}"><div><div class="nm">${n}</div><div class="mut sm">${t}</div></div>${on ? pill('ok', '在线') : pill('off', '离线')}</a>`).join('') || '<div class="empty">没有启用远程访问</div>';
		};

		const who = () => {
			const on = live.devices.filter(d => d.on), l = on.sort((a, b) => (b.down + b.up) - (a.down + a.up) || b.day - a.day).slice(0, 5);
			return l.map(d => `<a class="row dv" href="${center(d.mac)}">${icon(d)}<div><div class="nm">${esc(d.name)}</div><div class="mut sm">${d.top ? appTag(d.top) : `今日 ${size(d.day + d.dayUp)}`}</div></div><div class="r num">${live.warm ? rt(d.down + d.up) : '…'}</div></a>`).join('') || `<div class="empty">${esc(live.error || '现在没有设备在用网')}</div>`;
		};
		const whoN = () => `${live.devices.filter(d => d.on).length} 台在线`;

		const apps = () => {
			const l = categories(live.snap).flatMap(c => c.apps).filter(a => a.app_id).sort((a, b) => b.b - a.b).slice(0, 5);
			return l.map(a => `<div class="row dv">${appIcon(a.app_id, appLabel(a), 'xl')}<div><div class="nm">${esc(appLabel(a))}</div><div class="bar" style="width:${a.b / l[0].b * 100}%"></div></div><div class="r num">${size(a.b)}</div></div>`).join('') || `<div class="empty">${esc(live.error || '今天还没有识别到应用')}</div>`;
		};
		const appsN = () => `今日共 ${size(live.devices.reduce((s, d) => s + d.day + d.dayUp, 0))}`;

		const update = () => D.fw.update === 'available' ? `<div class="cbi-section up"><span class="ic">${svg('update')}</span><div><b>有新固件 ${esc(D.fw.release?.image?.parsed?.revision?.split('-')[0] ?? '')}</b><div class="mut sm">当前是 ${esc(D.fw.firmware?.revision?.split('-')[0] ?? '')}</div></div><a class="btn cbi-button cbi-button-action" href="${L.url('admin/system/fwupdate')}">查看更新</a></div>` : '';

		/* ---------- 布局 ---------- */
		const card = (cls, ic, title, right, body) => `<section class="cbi-section ${cls}"><div class="hd"><div class="tt"><span class="ic">${svg(ic)}</span><h3>${title}</h3></div>${right}</div>${body}</section>`;
		const more = (u, t) => `<a class="link" href="${u}">${t}</a>`;
		const PARTS = { '#wst': wanState, '#rates': rates, '#wf': wanFacts, '#rt': router, '#pt': ports, '#fst': fiberState, '#fb': fiber, '#rm': remote, '#who': who, '#whn': whoN, '#ap': apps, '#apn': appsN, '#upd': update };
		const slot = (id, tag, cls) => `<${tag} id="${id}" class="${cls ?? ''}">${PARTS[`#${id}`]()}</${tag}>`;

		function draw() {
			root.innerHTML = `<h2>概览</h2>${slot('upd', 'div')}<div class="cards">
${card('c8', 'globe', '互联网', slot('wst', 'span'), `<div class="now">${slot('rates', 'div')}<div class="chart" id="chart"></div></div>${slot('wf', 'div', 'facts')}`)}
${card('c4', 'router', '路由器', more(L.url('admin/status/details'), '系统详情'), slot('rt', 'div'))}
${card('c4', 'port', '网口', more(L.url('admin/network/network'), '接口设置'), slot('pt', 'div', 'ports'))}
${card('c4', 'fiber', '光纤', slot('fst', 'span'), slot('fb', 'div'))}
${card('c4', 'link', '远程访问', '', slot('rm', 'div'))}
${card('c6', 'users', '谁在用网', `<span class="mut sm">${slot('whn', 'span')}</span>`, `${slot('who', 'div')}<div class="ft">${more(center('devs'), '全部设备')}</div>`)}
${card('c6', 'grid', '今天的应用', `<span class="mut sm">${slot('apn', 'span')}</span>`, `${slot('ap', 'div')}<div class="ft">${more(center('apps'), '应用明细')}</div>`)}
</div><nav class="quick" aria-label="常用入口">${LINKS.map(([ k, t, u ]) => `<a class="cbi-section" href="${L.url(u)}"><span class="ic">${svg(k)}</span>${t}</a>`).join('')}</nav>`;
			chart(true);
		}

		function tick() {
			return refresh().then(() => {
				for (const [ s, f ] of Object.entries(PARTS)) {
					const e = $(s), h = f();
					/* 内容没变就不动；正在操作的卡片等松手后再更新 */
					if (e && seen[s] !== h && !e.matches(':focus-within') && !(s === '#who' && e.matches(':hover'))) {
						e.innerHTML = h;
						seen[s] = h;
					}
				}
				chart();
			});
		}

		window.addEventListener('resize', () => chart(true));
		return refresh().then(() => {
			draw();
			requestAnimationFrame(() => chart(true));
			poll.add(tick, PERIOD);
			return E('div', {}, [ util.css(), root ]);
		});
	}
});
