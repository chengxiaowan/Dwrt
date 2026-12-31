'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';
'require dwrt.util as util';

/*
 * 网络拓扑：路由器 → 上网线路 / 网桥 / 虚拟组网 → VLAN、网口、Wi-Fi → AP 或交换机 → 设备。
 * 除了「网口后面的 AP 或交换机」是推测或用户指定的，其余关系都来自路由器自己的状态。
 * 内网口的网速用网口自己的计数（含硬件转发和内网流量），设备的网速用流控的统计。
 * 上网线路用拨号接口的计数：光口的计数混有 PON 广播，会偏大。
 */

const get = (object, method) => {
	const call = rpc.declare({ object, method, expect: { '': {} } });
	return () => L.resolveDefault(call(), {});
};
const callDevs = get('luci-rpc', 'getNetworkDevices'), callWifi = get('luci-rpc', 'getWirelessDevices'), callIfaces = get('network.interface', 'dump');
const callInfo = get('system', 'info'), callCpu = get('luci', 'getCPUUsage'), callTemp = get('luci', 'getTempInfo'), callTs = get('tailscale', 'get_status');
const bridge = (...a) => L.resolveDefault(fs.exec('/usr/sbin/bridge', [ '-j', ...a, 'show' ]).then(r => JSON.parse(r.stdout || '[]')), []);

const { esc, n0, rt, ago, size, TYPES } = util;
const SLOW = 30000, FOLD = 4;
const MODES = [ [ 'all', '全部' ], [ 'phys', '物理' ], [ 'logic', '逻辑' ], [ 'flow', '流量' ] ];
const PROTO = { pppoe: '宽带拨号', dhcp: '自动获取地址', static: '固定地址' };
const BAND = { '2g': '2.4G', '5g': '5G', '6g': '6G' };
const ICON = {
	globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
	router: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 16.500h.01M11 16.500h.01M17 13V6M7 13V6"/>',
	dial: '<path d="M4 12a8 8 0 0 1 16 0M8 12a4 4 0 0 1 8 0M12 12v8"/>',
	vlan: '<path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5"/>',
	fiber: '<path d="M3 12h7M14 12h7"/><circle cx="12" cy="12" r="2.500"/><path d="M12 4v2M12 18v2"/>',
	bridge: '<circle cx="12" cy="5" r="2.500"/><circle cx="5" cy="19" r="2.500"/><circle cx="19" cy="19" r="2.500"/><path d="M12 7.500V13M5 16.500V13h14v3.500"/>',
	port: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 19v-5h8v5M9 8v2M12 8v2M15 8v2"/>',
	wifi: '<path d="M3 9.500a13 13 0 0 1 18 0M6 13a8.500 8.500 0 0 1 12 0M9 16.500a4 4 0 0 1 6 0M12 20h.01"/>',
	hub: '<rect x="3" y="8" width="18" height="8" rx="2"/><path d="M7 12h.01M11 12h.01M15 12h.01"/>',
	vpn: '<path d="M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6z"/>'
};
const portName = n => { const m = n.match(/^(lan|wan|eth)(\d*)$/); return m ? `${m[1].toUpperCase()}${m[2]}` : /^fttr/.test(n) ? '下联光口' : /^pon/.test(n) ? '光口' : n; };
const speed = s => s >= 1000 ? `${s / 1000} Gbps` : `${s} Mbps`;
const parentOf = d => d?.parent ?? d?.name?.match(/^(.+)\.\d+$/)?.[1];
const addr = i => { const a = i['ipv4-address']?.[0]; return a ? (a.mask < 32 ? `${a.address}/${a.mask}` : a.address) : ''; };
/* 内网和运营商级 NAT（100.64.0.0/10）地址 */
const inner = i => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(i['ipv4-address']?.[0]?.address ?? '');
const isDefault = r => (r.target === '0.0.0.0' || r.target === '::') && !n0(r.mask);

const span = s => { const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分钟` : `${m} 分钟`; };

/*
 * 整理成一棵树。节点：{ id, kind, icon, name, sub, more, tags, link, zone, port, kids, devs, info }
 * link 是它和上一级之间的连线：guess 推测、off 没连接、warn 可能异常、vpn 虚拟网络；info 是抽屉里的内容。
 */
function build(raw, devices, seen, via) {
	const devs = raw.devs ?? {}, ifaces = (raw.ifaces?.interface ?? []).filter(i => i.interface !== 'loopback' && (i.l3_device || i.device));
	const l3 = i => i.l3_device || i.device, used = new Set();

	const portInfo = (d, w, slow) => {
		const k = d?.link ?? {}, st = d?.stats ?? {}, bad = n0(st.rx_errors) + n0(st.tx_errors), drop = n0(st.rx_dropped) + n0(st.tx_dropped);
		return [ [ '接口', d?.name ], [ '状态', w || k.carrier ? '已连接' : '没有连接' ], [ '速率', k.speed > 0 ? speed(k.speed) : '' ], [ '双工', k.speed > 0 ? { full: '全双工', half: '半双工' }[k.duplex] : '' ],
			[ '收到', size(n0(st.rx_bytes)) ], [ '发出', size(n0(st.tx_bytes)) ], [ '错误包', String(bad) ], [ '丢弃包', String(drop) ],
			slow ? [ '说明', '速率低于 1 Gbps。设备待机时常会这样；如果正在使用，可以换根网线试试。' ] : null ].filter(Boolean);
	};
	const wanInfo = (l, m) => {
		const v6 = l.flatMap(i => [ ...(i['ipv6-address'] ?? []), ...(i['ipv6-prefix'] ?? []) ]).filter(a => !/^fe80/i.test(a.address)).map(a => `${a.address}/${a.mask}`), dns = [ ...new Set(l.flatMap(i => i['dns-server'] ?? [])) ];
		return [ [ '接入方式', PROTO[m.proto] ?? m.proto ], [ 'IPv4 地址', addr(m) ? `${addr(m)}${inner(m) ? '（非公网）' : ''}` : '' ], [ '网关', (m.route ?? []).find(isDefault)?.nexthop ], [ 'IPv6', v6.join('、') ], [ 'DNS', dns.join('、') ], [ '已连接', m.up ? span(n0(m.uptime)) : '没有连上' ] ];
	};

	/* 上网线路：接口 → VLAN → 物理口 → 互联网 */
	const wans = {};
	for (const i of ifaces)
		if ((i.route ?? []).some(isDefault) || /^wan/.test(i.interface))
			(wans[l3(i)] ??= []).push(i);
	const wanNodes = Object.entries(wans).map(([ dev, l ]) => {
		const m = l.find(i => i['ipv4-address']?.length) ?? l[0], v6 = l.some(i => i['ipv6-address']?.length || i['ipv6-prefix']?.length), up = l.some(i => i.up), chain = [];
		l.forEach(i => used.add(i));
		let phy = l.find(i => i.device && i.device !== dev)?.device ?? dev;
		for (let n = 0; n < 4 && devs[phy] && parentOf(devs[phy]); n++) {
			const up1 = parentOf(devs[phy]), id = phy.split('.').pop();
			chain.push({ id: `v:${phy}`, kind: 'vlan', on: dev, icon: 'vlan', name: `VLAN ${id}`, sub: phy, info: [ [ 'VLAN ID', id ], [ '接口', phy ], [ '所在的口', portName(up1) ], [ '用途', '宽带业务' ] ] });
			phy = up1;
		}
		const link = devs[phy]?.link ?? {};
		chain.push({ id: `p:${phy}`, kind: 'port', port: dev, wan: true, icon: /^pon/.test(phy) ? 'fiber' : 'port', name: portName(phy), sub: link.carrier ? (link.speed > 0 ? `已连接 · ${speed(link.speed)}` : '已连接') : '没有连接', link: link.carrier ? '' : 'warn', info: [ ...portInfo(devs[phy]), /^pon/.test(phy) ? [ '说明', '收到的总量包含光纤上的广播，会比实际下载多。上面的网速只算你家的流量。' ] : null ].filter(Boolean) });
		const info = wanInfo(l, m);
		chain.push({ id: `i:${dev}`, kind: 'net', on: dev, icon: 'globe', name: '互联网', sub: up ? '已联网' : '没有联网', link: up ? '' : 'warn', info });
		chain.reduceRight((k, n) => { if (k) n.kids = [ k ]; return n; }, null);
		return { id: `w:${dev}`, kind: 'wan', zone: 'wan', port: dev, wan: true, icon: 'dial', info, name: PROTO[m.proto] ?? m.interface, sub: up ? addr(m) || dev : '没有连上', link: up ? '' : 'warn', tags: [ m.interface, v6 ? 'IPv6' : '', inner(m) ? '非公网 IPv4' : '' ].filter(Boolean), kids: [ chain[0] ] };
	});

	/* 每台设备从哪个口进来；没有新记录时沿用上次的 */
	for (const e of raw.fdb ?? [])
		if (e.state !== 'permanent' && !(e.flags ?? []).includes('self') && e.master)
			seen[String(e.mac).toLowerCase()] = { port: e.ifname, vlan: e.vlan };
	const vlans = Object.fromEntries((raw.vlans ?? []).map(v => [ v.ifname, v.vlans ?? [] ]));
	const wifi = {};
	for (const r of Object.values(raw.wifi ?? {}))
		for (const i of r.interfaces ?? [])
			if (i.ifname) wifi[i.ifname] = { band: BAND[r.config?.band] ?? '', ssid: i.config?.ssid ?? i.iwinfo?.ssid ?? '' };
	const placed = new Set();

	/* 网口后面的设备：有指定的按指定，只有一台 AP 时算它的下级，否则推测有交换机 */
	function below(port, filtered) {
		const l = devices.filter(d => seen[d.mac]?.port === port);
		l.forEach(d => { placed.add(d.mac); d.vlan = filtered && (vlans[port] ?? []).length > 1 ? seen[d.mac].vlan : 0; });
		if (l.length < 2 || wifi[port])
			return l.length ? { devs: l } : {};
		const nets = l.filter(d => d.type === 'net'), up = d => via(d);
		const kids = nets.map(a => ({ id: `d:${a.mac}`, kind: 'ap', dev: a, icon: 'router', name: a.name, devs: l.filter(d => d !== a && !nets.includes(d) && (up(d) === a.mac || (!up(d) && nets.length === 1))), guess: l.some(d => d !== a && !up(d)) && nets.length === 1 })).map(k => ({ ...k, link: k.guess ? 'guess' : '' }));
		const rest = l.filter(d => !nets.includes(d) && !kids.some(k => k.devs.includes(d)));
		if (!rest.length) return { kids };
		if (!nets.length && rest.every(d => up(d) === 'port')) return { devs: rest };
		return { kids: [ { id: `h:${port}`, kind: 'hub', link: 'guess', icon: 'hub', name: nets.length ? '交换机' : '交换机或 AP', sub: `后面有 ${l.length} 台设备`, guess: true, info: [ [ '识别依据', `${portName(port)} 一个口后面有 ${l.length} 台设备，中间应该接了交换机或 AP。路由器看不到它本身。` ] ], kids: kids.length ? kids : undefined, devs: rest } ] };
	}

	const lans = Object.values(devs).filter(d => d.bridge && (d.ports ?? []).length).map(b => {
		const filtered = (raw.vlans ?? []).some(v => b.ports.includes(v.ifname) && (v.vlans.length > 1 || v.vlans.some(x => x.vlan !== 1)));
		const nets = ifaces.filter(i => !used.has(i) && (l3(i) === b.name || parentOf(devs[l3(i)]) === b.name));
		nets.forEach(i => used.add(i));
		const ports = b.ports.slice().sort((x, y) => x.localeCompare(y, 'en', { numeric: true })), live = [], idle = [];
		for (const p of ports) {
			const d = devs[p] ?? {}, w = wifi[p], on = w ? d.up !== false : d.link?.carrier;
			if (!on) { idle.push(w ? `Wi-Fi ${w.band}` : portName(p)); continue; }
			const s = n0(d.link?.speed), slow = !w && s > 0 && s < 1000, v = filtered ? vlans[p] ?? [] : [], under = below(p, filtered), none = !under.devs && !under.kids;
			live.push({
				id: `p:${p}`, kind: w ? 'wifi' : 'port', port: p, info: [ ...(w ? [ [ '名称', w.ssid ], [ '频段', w.band ] ] : []), ...portInfo(d, w, slow), ...(v.length ? [ [ 'VLAN', v.map(x => `${x.vlan}${(x.flags ?? []).includes('PVID') ? '（默认）' : '（带标签）'}`).join('、') ] ] : []) ],
				icon: w ? 'wifi' : 'port', name: w ? `Wi-Fi ${w.band}` : portName(p), link: slow && s < 100 ? 'warn' : '',
				sub: w ? w.ssid : `已连接${s > 0 ? ` · ${speed(s)}` : ''}`, more: none ? (w ? '没有设备连接' : '暂无已识别的设备') : '',
				tags: v.map(x => `VLAN ${x.vlan}${(x.flags ?? []).includes('PVID') ? '' : ' 带标签'}`), ...under
			});
		}
		const radios = Object.values(raw.wifi ?? {});
		if (radios.length && !Object.keys(wifi).length) idle.push('Wi-Fi');
		if (idle.length) live.push({ id: `x:${b.name}`, kind: 'idle', icon: 'port', name: '没有使用', sub: idle.join('、'), link: 'off' });
		return {
			id: `b:${b.name}`, kind: 'bridge', zone: 'lan', info: [ [ '接口', b.name ], ...nets.map(i => [ `${i.interface} 地址`, addr(i) ]), [ '成员', ports.map(portName).join('、') ], [ 'VLAN 划分', filtered ? '已开启' : '没有开启' ], [ '防环（STP）', b.stp ? '已开启' : '没有开启' ] ],
			icon: 'bridge', name: '局域网', kids: live, tags: [ b.name, filtered ? '' : '无 VLAN' ].filter(Boolean),
			sub: nets.map(i => `${filtered && l3(i) !== b.name ? `VLAN ${l3(i).split('.').pop()} ` : ''}${nets.length > 1 ? `${i.interface} ` : ''}${addr(i)}`).join('\n')
		};
	});

	const others = ifaces.filter(i => !used.has(i)).map(i => {
		const n = l3(i), ts = /^tailscale/.test(n), ip = addr(i) || devs[n]?.ipaddrs?.[0]?.address || (ts && [ raw.ts?.ipv4 ].flat()[0]) || '', peers = Object.values((ts && raw.ts?.peers) || {}), on = peers.filter(p => p.online).length;
		return {
			id: `n:${n}`, kind: 'vpn', icon: 'vpn', name: ts ? 'Tailscale' : /^zt/.test(n) ? 'ZeroTier' : i.interface, sub: i.up ? ip || '已启用' : '没有连上', more: peers.length ? `另有 ${on} 台在线` : '', link: i.up ? 'vpn' : 'off', port: n,
			info: [ [ '状态', i.up ? '已启用' : '没有连上' ], [ '虚拟接口', n ], [ '地址', ip ], [ '路由', (i.route ?? []).map(x => `${x.target}/${x.mask}`).join('、') ], [ '已运行', i.up ? span(n0(i.uptime)) : '' ], [ '节点', peers.length ? `共 ${peers.length} 台，${on} 台在线` : '' ] ],
			href: ts ? 'admin/vpn/tailscale' : ''
		};
	});
	const vpn = others.length ? [ { id: 'vpn', kind: 'vpns', zone: 'vpn', icon: 'vpn', name: '虚拟组网', sub: `${others.length} 个网络`, link: 'vpn', kids: others } ] : [];
	const lost = devices.filter(d => d.on && !placed.has(d.mac));
	return { root: { id: 'root', kind: 'root', icon: 'router', name: '本路由器', kids: [ ...wanNodes, ...lans, ...vpn ] }, lost, away: devices.filter(d => !d.on && !placed.has(d.mac)) };
}

/* 物理图去掉只存在于系统里的层，逻辑图去掉设备；去掉的节点把下级交给上级 */
function shape(root, mode, busy) {
	const drop = mode === 'phys' ? n => /^(wan|vlan|bridge|vpns|vpn)$/.test(n.kind) : mode === 'logic' ? n => /^(ap|hub|idle)$/.test(n.kind) : () => false;
	const walk = n => {
		if (mode === 'phys' && n.kind === 'vpns') return [];
		const kids = (n.kids ?? []).flatMap(walk), x = { ...n, kids, devs: mode === 'logic' ? [] : n.devs ?? [] };
		if (mode === 'flow') {
			x.devs = x.devs.filter(d => d.on && d.down + d.up >= 1);
			if (n.kind !== 'root' && n.kind !== 'net' && !kids.some(k => k.kind !== 'net') && !x.devs.length && !busy(n)) return [];
			if (n.kind === 'net') x.kids = [];
		}
		return drop(n) ? kids : [ x ];
	};
	return walk(root)[0];
}

const svg = i => `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24">${ICON[i]}</svg></span>`;

/* env：{ devices(), kit, open(mac) 打开设备详情 } */
function make(env) {
	const raw = {}, seen = {}, open = new Set(), last = {};
	let at = 0, ready = false, mode = 'all', cur = '', model = null, index = {}, panel = null, back = null, rates = {};
	const via = d => uci.get('dwrt_center', d.sid, 'via') || '';

	function refresh() {
		const slow = Date.now() - at > SLOW;
		if (slow) at = Date.now();
		return Promise.all([ callDevs(), bridge('fdb'), slow ? Promise.all([ callIfaces(), callWifi(), bridge('vlan'), callTs() ]) : null, cur === 'root' ? Promise.all([ callInfo(), callCpu(), callTemp() ]) : null ]).then(([ d, f, s, sys ]) => {
			const t = Date.now();
			for (const [ k, v ] of Object.entries(d)) {
				const b = [ n0(v.stats?.rx_bytes), n0(v.stats?.tx_bytes), t ], p = last[k];
				if (p && t > p[2]) rates[k] = [ 0, 1 ].map(i => Math.max(0, (b[i] - p[i]) * 8 / (t - p[2])));
				last[k] = b;
			}
			raw.devs = d;
			raw.fdb = f;
			if (s) [ raw.ifaces, raw.wifi, raw.vlans, raw.ts ] = s;
			if (sys) raw.sys = sys;
			ready = true;
		});
	}

	const all = n => [ ...(n.dev ? [ n.dev ] : []), ...(n.devs ?? []), ...(n.kids ?? []).flatMap(all) ];
	/* [ 下载, 上传 ]，Kbps。内网口收到的是设备上传的，要对调 */
	const rateOf = n => {
		const r = n.port && rates[n.port];
		if (n.port) return !r ? [ 0, 0 ] : n.wan || n.kind === 'vpn' ? r : [ r[1], r[0] ];
		return all(n).filter(d => d.on).reduce((a, d) => [ a[0] + d.down, a[1] + d.up ], [ 0, 0 ]);
	};
	const busy = n => { const r = rateOf(n); return r[0] + r[1] >= 50; };
	/* 连线加粗：自己有流量，或者流量会经过它 */
	const flows = n => n.on ? busy({ port: n.on, wan: true }) : n.kind === 'bridge' || n.kind === 'vpns' ? (n.kids ?? []).some(busy) : busy(n);
	const ud = ([ d, u ]) => d + u >= 1 ? `<span>↓ ${rt(d)}</span><span>↑ ${rt(u)}</span>` : '';
	const row = d => { index[`d:${d.mac}`] = { id: `d:${d.mac}`, kind: 'dev', dev: d, name: d.name }; return `<div class="td${d.on ? '' : ' off'}${cur === `d:${d.mac}` ? ' cur' : ''}" tabindex="0" role="button" data-node="d:${esc(d.mac)}">${env.kit.icon(d)}<span class="gr"><b>${esc(d.name)}</b></span>${d.vlan ? `<span class="tag">VLAN ${n0(d.vlan)}</span>` : ''}<span class="num mut sm">${!d.on ? ago(d.idle) : d.down + d.up >= 1 ? rt(d.down + d.up) : ''}</span></div>`; };
	function list(l, key) {
		const s = l.slice().sort((a, b) => b.on - a.on || (b.down + b.up) - (a.down + a.up) || a.name.localeCompare(b.name, 'zh')), more = s.length > FOLD + 1 && !open.has(key);
		s.forEach(row);
		return `<div class="n${s.some(d => d.on && d.down + d.up >= 50) ? ' l-busy' : ''}"><div class="tl2">${(more ? s.slice(0, FOLD) : s).map(row).join('')}${s.length > FOLD + 1 ? `<button type="button" class="link" data-topo="${esc(key)}" aria-expanded="${!more}">${more ? `还有 ${s.length - FOLD} 台` : '收起'}</button>` : ''}</div></div>`;
	}
	function node(n) {
		index[n.id] = n;
		const r = /^(root|vlan|bridge|vpns|idle|net)$/.test(n.kind) ? '' : ud(rateOf(n)), kids = (n.kids ?? []).map(node).join('') + (n.devs?.length ? list(n.devs, n.id) : '');
		const tag = `${(n.tags ?? []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}${n.guess ? '<span class="tag gs">推测</span>' : ''}`;
		return `<div class="n${n.link ? ` l-${n.link}` : ''}${flows(n) ? ' l-busy' : ''}${n.zone ? ` zone z-${n.zone}` : ''}"><div class="tc${cur === n.id ? ' cur' : ''}" ${n.info || n.dev || n.kind === 'root' ? `tabindex="0" role="button" data-node="${esc(n.id)}"` : ''}>${svg(n.icon)}<div><b>${esc(n.name)}</b>${n.sub ? `<div class="mut sm sb">${esc(n.sub)}</div>` : ''}${n.more ? `<div class="mut sm">${esc(n.more)}</div>` : ''}${r ? `<div class="num sm rr">${r}</div>` : ''}${tag ? `<div class="tg">${tag}</div>` : ''}</div></div>${kids ? `<div class="k">${kids}</div>` : ''}</div>`;
	}
	const KEY = [ [ '', '已确认' ], [ 'guess', '推测' ], [ 'vpn', '虚拟网络' ], [ 'warn', '可能异常' ], [ 'off', '没有连接' ], [ 'busy', '有流量' ] ];
	function html() {
		if (!ready) return '<div class="cbi-section"><div class="empty">正在读取…</div></div>';
		index = {};
		model = build(raw, env.devices(), seen, via);
		const shown = mode !== 'logic' && mode !== 'flow', part = (t, l, k) => shown && l.length ? `<div class="sh"><h3>${t}</h3><span class="mut sm">${l.length} 台</span></div><div class="cbi-section flat">${list(l, k)}</div>` : '';
		const tree = node(shape(model.root, mode, busy)), have = s => s === '' || tree.includes(`l-${s}`);
		const out = `<div class="cbi-section topo"><div class="tree">${tree}</div><div class="lg mut sm">${KEY.filter(k => have(k[0])).map(([ k, t ]) => `<span><i class="${k ? `l-${k}` : ''}"></i>${t}</span>`).join('')}</div></div>${part('在线，但没查到接在哪里', model.lost, 'lost')}${part('离线', model.away, 'away')}`;
		fill();
		return out;
	}

	/* ---------- 详情抽屉 ---------- */
	const kv = l => l.filter(x => x && x[1] != null && x[1] !== '').map(([ k, v ]) => `<div class="li kv"><span>${esc(k)}</span><span class="v mut num">${esc(v)}</span></div>`).join('');
	const flat = (n, f) => f(n) ?? (n.kids ?? []).reduce((a, k) => a ?? flat(k, f), null);
	function where(d) { return seen[d.mac]?.port ? portName(seen[d.mac].port) : ''; }
	function content(n) {
		const r = rateOf(n.kind === 'dev' ? { devs: [ n.dev ] } : n), now = /^(root|vlan|bridge|vpns|hub)$/.test(n.kind) || (n.dev && !n.dev.on) ? '' : `<div class="dr"><div><span class="mut sm">下载</span><b class="num">${rt(r[0])}</b></div><div><span class="mut sm">上传</span><b class="num">${rt(r[1])}</b></div></div>`;
		if (n.dev) {
			const d = n.dev, kids = n.devs?.length ?? 0, l = d.lim, ap = n.kind === 'ap';
			return { icon: env.kit.icon(d), sub: ap ? '无线路由器或 AP' : TYPES[d.type][0], body: `${now}<div class="cbi-section">${kv([
				[ '状态', d.on ? '在线' : `${ago(d.idle)}用过网` ], [ ap ? '管理地址' : 'IP 地址', d.ip ], [ 'MAC 地址', d.mac.toUpperCase() ], [ '接在哪里', where(d) || '没查到' ],
				[ '今日流量', size(d.day + d.dayUp) ], [ '限速', l ? [ l.down ? `下载 ${l.down / 1000}` : '', l.up ? `上传 ${l.up / 1000}` : '' ].filter(Boolean).join('，') + ' Mbps' : '没有限速' ],
				ap ? [ '下级设备', `${kids} 台` ] : null, ap ? [ '识别依据', n.guess ? '它是这个网口下唯一的路由器或 AP，其他设备因此算在它下面。不对的话，可以在那台设备的详情里改「接在哪里」。' : '由你指定' ] : null ]) }</div>`,
				foot: `<button type="button" class="cbi-button cbi-button-action" data-dev="${esc(d.mac)}">限速、管控和上网记录</button>` };
		}
		if (n.kind === 'root') {
			const [ i, c, t ] = raw.sys ?? [ {}, {}, {} ], m = i.memory ?? {}, free = m.available ?? m.free;
			return { icon: svg('router'), sub: '', body: `<div class="cbi-section">${kv([ [ '处理器', c.cpuusage ], [ '温度', String(t.tempinfo ?? '').replace(/^CPU:\s*/, '') ], [ '内存', m.total ? `已用 ${Math.round((1 - free / m.total) * 100)}%，可用 ${size(free)}` : '' ], [ '已运行', i.uptime ? span(i.uptime) : '' ], [ '在线设备', `${env.devices().filter(d => d.on).length} 台` ] ]) || '<div class="empty">正在读取…</div>'}</div>` };
		}
		return { icon: svg(n.icon), sub: n.tags?.filter(x => !/^(IPv6|非公网)/.test(x)).join(' · ') ?? '', body: `${now}<div class="cbi-section">${kv(n.info ?? [])}</div>`, foot: n.href ? `<a class="cbi-button" href="${L.url(n.href)}">打开设置</a>` : '' };
	}
	const find = id => id.startsWith('d:') ? flat(model.root, n => n.id === id ? n : null) ?? index[id] ?? (d => d && { id, kind: 'dev', dev: d, name: d.name })(env.devices().find(d => `d:${d.mac}` === id)) : flat(model.root, n => n.id === id ? n : null);
	function fill() {
		const n = cur && find(cur);
		if (!panel || !cur || !n) return;
		const c = content(n), h = `<div class="who">${c.icon}<div><div class="nm" id="dwt">${esc(n.name)}</div><div class="mut sm">${esc(c.sub)}</div></div></div>${c.body}${c.foot ? `<div class="ft">${c.foot}</div>` : ''}`, b = panel.querySelector('.bd');
		if (b.dataset.h !== h && !(b.dataset.id === cur && b.contains(document.activeElement))) { b.innerHTML = h; b.dataset.h = h; b.dataset.id = cur; }
	}
	function mark() { document.querySelectorAll('[data-node]').forEach(e => e.classList.toggle('cur', e.dataset.node === cur)); }
	function close(focus) {
		if (!panel) return;
		const was = cur;
		cur = '';
		panel.classList.remove('on');
		panel.inert = true;
		mark();
		if (focus) document.querySelector(`[data-node="${CSS.escape(was)}"]`)?.focus();
	}
	function show(id) {
		if (cur === id) return close();
		if (!panel) {
			panel = util.root('nc-ov dwp');
			panel.setAttribute('role', 'dialog');
			panel.setAttribute('aria-labelledby', 'dwt');
			panel.innerHTML = '<button type="button" class="x" aria-label="关闭">×</button><div class="bd"></div>';
			panel.addEventListener('click', e => {
				const d = e.target.closest('[data-dev]');
				if (e.target.closest('.x')) close(true);
				else if (d) { close(); env.open(d.dataset.dev); }
			});
			document.addEventListener('keydown', e => { if (e.key === 'Escape' && cur) close(true); });
			document.body.append(panel);
			panel.getBoundingClientRect();
		}
		cur = id;
		panel.inert = false;
		fill();
		mark();
		panel.classList.add('on');
		panel.querySelector('.x').focus({ preventScroll: true });
		if (id === 'root') refresh().then(fill);
	}

	/* 设备详情里「接在哪里」的选项：同一网口下的 AP */
	function parents(d) {
		const p = seen[d.mac]?.port;
		return p ? env.devices().filter(x => x !== d && x.type === 'net' && seen[x.mac]?.port === p) : [];
	}
	return { MODES, refresh, html, parents, via, where, show, close, get mode() { return mode; }, set mode(m) { mode = m; }, toggle: k => { if (!open.delete(k)) open.add(k); } };
}

return baseclass.extend({ make, build, shape });
