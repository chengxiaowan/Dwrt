'use strict';
'require view';
'require rpc';
'require poll';
'require dwrt.util as util';

/*
 * 概览：先说有没有问题，再给网速和几个关键数字，明细放在后面。
 * 只读，数据全部来自系统已有的接口。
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
const RX_LOW = -27, RX_HIGH = -8;

const HOT = 85, FULL = 90;	/* 芯片温度（°C）和内存、存储占用（%）超过这个数才提醒 */

const IC = {
	users: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 5a3.500 3.500 0 0 1 0 6.500M18 14.500a6.500 6.500 0 0 1 3.500 5.500"/>',
	chart: '<path d="M4 19V11M10 19V5M16 19v-6M21 19H3"/>',
	link: '<path d="M4 7h12l-3-3M20 17H8l3 3"/>',
	fiber: '<path d="M3 17c6 0 5-10 11-10h1"/><circle cx="18" cy="7" r="3"/><path d="M3 21c9 0 7-8 12-8"/>',
	port: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 16v-5h2.500V8.500h5V11H17v5"/>'
};
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;

const span = s => { const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分` : `${m} 分钟`; };
const cgnat = ip => { const [ a, b ] = String(ip).split('.').map(Number); return a === 100 && b >= 64 && b < 128; };
const inner = ip => { const [ a, b ] = String(ip).split('.').map(Number); return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168); };
const rev = r => String(r ?? '').split('-')[0];
const CHEV = '<i class="go" aria-hidden="true"></i>', PON = 'admin/network/zte-pon';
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
		const live = util.live(), root = util.root('nc-ov'), $ = s => root.querySelector(s);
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

		const online = () => live.devices.filter(d => d.on);
		const ponOk = () => /UP|O5|REGISTERED|OPERATION/i.test(D.pon.driver?.onu_state ?? '');
		const rx = () => D.pon.optical?.ddm_valid && typeof D.pon.optical.rx_power_dbm === 'number' ? D.pon.optical.rx_power_dbm : null;
		const temp = () => n0(/([\d.]+)/.exec(String(D.temp.tempinfo ?? '').replace(/^[^:]*:/, ''))?.[1]);
		const memory = () => { const m = D.info.memory ?? {}, used = n0(m.total) - n0(m.available); return { used, pct: m.total ? used / m.total * 100 : 0 }; };
		const storage = () => { const r = D.info.root ?? {}; return { used: n0(r.used) * 1024, pct: r.total ? r.used / r.total * 100 : 0 }; };
		const newFw = () => D.fw.update === 'available' ? rev(D.fw.release?.image?.parsed?.revision) || '新版本' : '';

		/* 需要处理的事，平时为空 */
		function issues() {
			const l = [], add = (t, d, u) => l.push([ t, d, L.url(u) ]), p = rx();
			if (!wan4() && !wan6())
				add('没有连上互联网', '查看 WAN 接口状态', 'admin/network/network');
			if (D.pon.driver?.present && !ponOk())
				add('光猫没有注册成功', '查看 PON 状态', PON);
			else if (p != null && (p < RX_LOW || p > RX_HIGH))
				add(p < RX_LOW ? '光信号偏弱' : '光信号偏强', `现在 ${p.toFixed(1)} dBm，正常是 ${RX_LOW} 至 ${RX_HIGH}`, PON);
			if (temp() >= HOT)
				add('芯片温度偏高', `现在 ${Math.round(temp())} °C，检查散热`, 'admin/status/details');
			if (memory().pct >= FULL)
				add('内存快满了', `已用 ${Math.round(memory().pct)}%`, 'admin/status/processes');
			if (storage().pct >= FULL)
				add('存储快满了', `已用 ${Math.round(storage().pct)}%`, 'admin/system/package-manager');
			return l;
		}

		/* ---------- 内容 ---------- */
		const status = () => {
			const n = issues().length, w = wan4() ?? wan6();
			return `<i class="dot ${n ? 'warn' : 'ok'}"></i>${n ? `有 ${n} 件事需要留意` : '一切正常'}${w ? `<span class="mut">已联网 ${span(n0(w.uptime))}</span>` : ''}`;
		};
		const alerts = () => {
			const l = issues();
			return l.length ? `<div class="cbi-section">${l.map(([ t, d, u ]) => `<a class="li" href="${u}"><i class="dot warn"></i><span class="gr"><b>${t}</b><span class="mut sm">${d}</span></span>${CHEV}</a>`).join('')}</div>` : '';
		};

		const rates = () => [ [ '下载', '', 0 ], [ '上传', 'u', 1 ] ].map(([ t, c, k ]) => {
			const [ v, u ] = split(live.hist[live.hist.length - 1]?.[k] ?? 0);
			return `<div class="rate"><span class="mut"><i class="key ${c}"></i>${t}</span><b class="num">${v}<small>${u}</small></b></div>`;
		}).join('');

		const tiles = () => {
			const day = live.devices.reduce((s, d) => s + d.day, 0), up = live.devices.reduce((s, d) => s + d.dayUp, 0), p = rx();
			const num = v => { const [ a, b ] = String(v).split(' '); return `<b class="num">${a}${b ? `<small>${b}</small>` : ''}</b>`; };
			const l = [
				[ 'users', '在线设备', `${online().length} 台`, `今天有 ${live.devices.length} 台用过网`, center('devs') ],
				[ 'chart', '今日流量', size(day + up), `其中上传 ${size(up)}`, center('apps') ],
				[ 'link', '连接数', n0(live.conns.total).toLocaleString(), `${(n0(live.conns.hw_zcam) + n0(live.conns.hw_ddr)).toLocaleString()} 条走硬件加速`, L.url('admin/status/realtime/connections') ]
			];
			if (D.pon.driver?.present)
				l.push([ 'fiber', '光信号', p != null ? `${p.toFixed(1)} dBm` : '—', !ponOk() ? '没有注册' : p == null ? '没有读到光功率' : p < RX_LOW ? '偏弱' : p > RX_HIGH ? '偏强' : '强度正常', L.url(PON) ]);
			/* 读取失败时不能显示成 0 */
			if (live.error)
				for (const x of l.slice(0, 3))
					x.splice(2, 2, '—', '没有拿到数据');
			return l.map(([ ic, t, v, d, u ]) => `<a class="cbi-section tile" href="${u}"><span class="tl">${svg(ic)}${t}</span>${num(v)}<span class="mut sm">${d}</span></a>`).join('');
		};

		const empty = t => `<div class="empty">${esc(live.error || t)}</div>`;
		const who = () => online().sort((a, b) => (b.down + b.up) - (a.down + a.up) || b.day - a.day).slice(0, 5)
			.map(d => `<a class="li" href="${center(d.mac)}">${icon(d)}<span class="gr"><b>${esc(d.name)}</b><span class="mut sm">${d.top ? appTag(d.top) : `今日 ${size(d.day + d.dayUp)}`}</span></span><span class="num mut">${live.warm ? rt(d.down + d.up) : '…'}</span>${CHEV}</a>`).join('') || empty('现在没有设备在用网');
		const apps = () => {
			const l = categories(live.snap).flatMap(c => c.apps).filter(a => a.app_id).sort((a, b) => b.b - a.b).slice(0, 5);
			return l.map(a => `<div class="li">${appIcon(a.app_id, appLabel(a), 'xl')}<span class="gr"><b>${esc(appLabel(a))}</b><span class="meter"><i style="width:${a.b / l[0].b * 100}%"></i></span></span><span class="num mut v">${size(a.b)}</span></div>`).join('') || empty('今天还没有识别到应用');
		};

		const ports = () => {
			const l = Object.values(D.devs).filter(d => /^lan\d+$/.test(d.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
			const one = (ic, name, on, t, slow) => `<div class="port ${on ? 'on' : ''}">${svg(ic)}<b>${esc(name)}</b><span class="sm num ${slow ? 'slow' : 'mut'}">${on ? t : '未连接'}</span></div>`;
			return (D.pon.driver?.present ? one('fiber', '光口', ponOk(), /^(xg|10g)/i.test(D.pon.driver.mode) ? '10G' : '已连接') : '') +
				l.map(d => { const s = n0(d.link?.speed); return one('port', d.name.toUpperCase(), !!d.link?.carrier, s > 0 ? linkSpeed(s) : '已连接', s > 0 && s <= 100); }).join('');
		};

		const kv = (k, v, u) => `<${u ? `a href="${u}"` : 'div'} class="li kv"><span>${k}</span><span class="num mut v" title="${esc(v)}">${esc(v)}</span>${u ? CHEV : ''}</${u ? 'a' : 'div'}>`;
		const use = (k, pct, v) => `<div class="li kv"><span>${k}</span><span class="meter ${pct >= FULL ? 'hot' : ''}"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></span><span class="num mut v">${v}</span></div>`;
		const net = () => {
			const v6 = wan6(), ip = wan4()?.['ipv4-address']?.[0]?.address, pd = v6?.['ipv6-prefix']?.[0];
			return kv(!ip ? 'IPv4' : cgnat(ip) || inner(ip) ? 'IPv4（运营商内网）' : 'IPv4（公网）', ip ?? '没有获取到') +
				kv(pd ? 'IPv6 前缀' : 'IPv6', pd ? `${pd.address}/${pd.mask}` : v6?.['ipv6-address']?.[0]?.address ?? '没有获取到');
		};
		const remote = () => {
			const zt = !!D.ifaces.find(i => i.interface === 'zerotier')?.up || Object.values(D.devs).some(d => /^zt/.test(d.name) && d.up);
			const ts = D.ts.status === 'running', l = [];
			if (D.ts.status)
				l.push(kv('Tailscale', ts ? `已连接，另有 ${Object.values(D.ts.peers ?? {}).filter(p => p.online).length} 台在线` : '没有登录或未启动', L.url('admin/services/tailscale')));
			if (zt || D.ifaces.some(i => i.interface === 'zerotier'))
				l.push(kv('ZeroTier', zt ? '已连接' : '未连接', L.url('admin/vpn/zerotier')));
			return l.join('') || '<div class="empty">没有启用远程访问</div>';
		};
		const router = () => {
			const cpu = parseFloat(D.cpu.cpuusage) || 0, m = memory(), r = storage(), fw = newFw(), now = rev(board.release?.revision);
			return use('处理器', cpu, `${Math.round(cpu)}%`) + use('内存', m.pct, `${Math.round(m.pct)}%`) + use('存储', r.pct, `${Math.round(r.pct)}%`) +
				kv('芯片温度', temp() ? `${Math.round(temp())} °C` : '—') + kv('已运行', span(n0(D.info.uptime))) +
				`<a class="li kv" href="${L.url('admin/system/fwupdate')}"><span>固件</span><span class="num mut v">${esc(now || '—')}${fw ? `<em>有新版 ${esc(fw)}</em>` : ''}</span>${CHEV}</a>`;
		};

		/* ---------- 布局 ---------- */
		const PARTS = { st: status, al: alerts, rates, tiles, who, apps, ports, net, rem: remote, rt: router };
		const slot = (id, cls) => `<div id="ov-${id}" class="${cls ?? ''}">${PARTS[id]()}</div>`;
		const group = (title, id, cls, link) => `<section><div class="sh"><h3>${title}</h3>${link ? `<a class="link" href="${link[1]}">${link[0]}</a>` : ''}</div>${slot(id, `cbi-section ${cls ?? ''}`)}</section>`;

		function draw() {
			root.innerHTML = `<h2>概览</h2>${slot('st', 'st')}${slot('al', 'al')}
<div class="cbi-section now">${slot('rates', 'rates')}<div class="chart" id="chart"></div></div>
${slot('tiles', 'tiles4')}
<div class="cols">${group('在用网的设备', 'who', '', [ '全部设备', center('devs') ])}${group('今天的应用', 'apps', '', [ '应用明细', center('apps') ])}</div>
${group('网口', 'ports', 'ports')}
<div class="cols"><div>${group('互联网', 'net')}${group('远程访问', 'rem')}</div>${group('路由器', 'rt', '', [ '系统详情', L.url('admin/status/details') ])}</div>`;
			chart(true);
		}

		function tick() {
			return refresh().then(() => {
				for (const [ s, f ] of Object.entries(PARTS)) {
					const e = $(`#ov-${s}`), h = f();
					/* 内容没变就不动；正在操作的部分等松手后再更新 */
					if (e && seen[s] !== h && !e.matches(':focus-within') && !(s === 'who' && e.matches(':hover'))) {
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
