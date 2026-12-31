'use strict';
'require baseclass';
'require ui';
'require dwrt.util as util';

/*
 * 实时连接：把 sqm-npu-ctl connections 返回的连接归并成便于阅读的行。
 * 同一台设备的同一个端口连着很多对端时（BT、P2P）合成一行；其余按对端合并。
 * 命令返回的瞬时速率取决于两次调用的间隔，不可靠，这里用前后两次的字节差计算。
 */

const { esc, n0, rt, size } = util;
const MANY = 3;
const QUEUE = [ '实时通话', '游戏、会议', '社交', '直播、网页', '影音、常规', '视频缓冲', '云盘、下载', 'BT / P2P' ];
const SVG = {
	many: '<circle cx="6" cy="12" r="2.500"/><circle cx="18" cy="5" r="2"/><circle cx="18" cy="12" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8.500 12H16M8 10.500l8-4.500M8 13.500l8 4.500"/>',
	peer: '<circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c5 5.500 5 11.500 0 17M12 3.500c-5 5.500-5 11.500 0 17"/>'
};
/* 同一个 IPv6 地址，不同来源的写法可能不一样 */
const norm = ip => {
	ip = String(ip ?? '').toLowerCase();
	if (!ip.includes(':'))
		return ip;
	const [ a, b ] = ip.split('::'), p = s => s ? s.split(':').map(x => x.replace(/^0+(?=.)/, '')) : [], h = p(a), t = p(b);
	return (b == null ? h : [ ...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t ]).join(':');
};
const addr = (ip, port) => `${ip.includes(':') ? `[${ip}]` : ip}:${port}`;

function tracker() {
	const hosts = new Map(), macs = new Map();
	let prev = new Map(), at = 0, rates = new Map(), raw = [], total = 0, caps = [];

	/* 上网记录里有域名，用来给对端 IP 起名字 */
	function learn(records) {
		for (const r of records) {
			if (r.lan_ip && r.mac)
				macs.set(norm(r.lan_ip), String(r.mac).toLowerCase());
			if (r.peer_ip && r.host && r.proto !== 'DNS')
				hosts.set(norm(r.peer_ip), r);
		}
	}
	/* hints 是 luci-rpc 的主机列表，一台设备常有好几个 IPv6 地址 */
	function neighbors(hints) {
		for (const mac in hints)
			for (const ip of [ ...(hints[mac].ipaddrs ?? []), ...(hints[mac].ip6addrs ?? []) ])
				macs.set(norm(ip), mac.toLowerCase());
	}
	function feed(conns, now) {
		const next = new Map(), dt = (now - at) / 1000;
		if (conns.connections && dt < 1)
			return;
		raw = conns.connections ?? [];
		total = n0(conns.total);
		caps = conns.flow_caps ?? [];
		const calc = new Map();
		for (const c of raw) {
			const k = `${c.proto}|${c.lan_ip}|${c.lan_port}|${c.peer_ip}|${c.peer_port}`, b = n0(c.bytes), p = prev.get(k);
			c.key = k;
			next.set(k, b);
			if (p != null && dt < 60)
				calc.set(k, Math.max(0, b - p) * 8 / 1000 / dt);
		}
		prev = next;
		rates = calc;
		at = now;
	}
	const mine = id => caps.find(c => c.id === id && !n0(c.app_id) && !n0(c.cat_id));

	function groups(devices) {
		const ports = new Map(), out = new Map(), byIp = new Map(devices.map(d => [ d.ip, d ])), byMac = new Map(devices.map(d => [ d.mac, d ]));
		const pk = c => `${c.proto}|${c.lan_ip}|${c.lan_port}`;
		for (const c of raw)
			ports.set(pk(c), (ports.get(pk(c)) ?? 0) + 1);
		for (const c of raw) {
			const many = ports.get(pk(c)) >= MANY, k = many ? `p|${pk(c)}` : `h|${c.proto}|${c.lan_ip}|${c.peer_ip}|${c.peer_port}`;
			let g = out.get(k);
			if (!g)
				out.set(k, g = { key: k, many, proto: c.proto, lan: c.lan_ip, lport: c.lan_port, peer: c.peer_ip, pport: c.peer_port, dev: byIp.get(c.lan_ip) ?? byMac.get(macs.get(norm(c.lan_ip))), rec: many ? null : hosts.get(norm(c.peer_ip)), n: 0, hw: 0, bytes: 0, rate: 0, cap: null, list: [], seen: new Set() });
			const r = rates.get(c.key) ?? 0;
			g.n++;
			g.hw += c.hw && c.hw !== 'sw' ? 1 : 0;
			g.cap ??= n0(c.cap_id) ? mine(c.cap_id) ?? null : null;
			g.list.push({ ip: c.peer_ip, port: c.peer_port, bytes: n0(c.bytes), rate: r, queue: n0(c.queue) });
			/* 共用一个硬件计数器的连接会报同一个字节数，只算一次 */
			const once = c.stat_scope === 'group' ? n0(c.bytes) : c.key;
			if (g.seen.has(once))
				continue;
			g.seen.add(once);
			g.bytes += n0(c.bytes);
			g.rate += r;
		}
		return [ ...out.values() ];
	}
	const owner = (ip, devices) => devices.find(d => d.ip === ip || d.mac === macs.get(norm(ip)))?.name ?? ip;
	const temp = () => caps.filter(c => !n0(c.app_id) && !n0(c.cat_id));
	return { feed, learn, neighbors, groups, temp, owner, get total() { return total; }, get shown() { return raw.length; }, get warm() { return rates.size > 0; } };
}

/* 内网一侧却不是内网 IPv4，就是路由器自己从外网口发起的连接 */
const self = ip => ip === location.hostname || !ip.includes(':') && !/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip);
const title = g => g.many ? `端口 ${g.lport} · ${g.n} 个对端` : g.rec?.host || addr(g.peer, g.pport);
const who = g => g.dev?.name ?? (self(g.lan) ? '路由器' : g.lan);

function row(g, kit, lim) {
	const app = g.rec && n0(g.rec.app_id) ? kit.appIcon(g.rec.app_id, kit.appLabel(g.rec), 'xl') : `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24">${SVG[g.many ? 'many' : 'peer']}</svg></span>`;
	return `<div class="li" tabindex="0" role="button" data-flow="${esc(g.key)}">${app}<span class="gr"><b title="${esc(title(g))}">${esc(title(g))}</b><span class="mut sm dsub"><span class="t">${esc(who(g))} · ${g.proto.toUpperCase()}${!g.many && g.n > 1 ? ` · ${g.n} 条连接` : ''}</span>${g.cap ? `<span class="tag">限速 ${esc(lim(g.cap))}</span>` : ''}</span></span><span class="num mut sm ud"><span>${rt(g.rate)}</span><span>${size(g.bytes)}</span></span><i class="go"></i></div>`;
}

/* 连接详情。opt: device(mac)、limit(g) */
function open(g, opt) {
	const kv = (k, v) => `<div class="li kv"><span>${k}</span><span class="v num mut" title="${esc(v)}">${esc(v)}</span></div>`;
	const top = g.list.slice().sort((a, b) => b.rate - a.rate || b.bytes - a.bytes), q = top.slice().sort((a, b) => b.bytes - a.bytes)[0].queue;
	const root = E('div', { 'class': 'nc nc-ov nc-rule' });
	root.innerHTML = `<div class="fg">${kv('设备', who(g))}${g.many ? kv('本机端口', `${g.proto.toUpperCase()} ${g.lport}`) : kv('对端', `${g.proto.toUpperCase()} ${addr(g.peer, g.pport)}`)}${kv('连接数', `${g.n} 条`)}${kv('网速', rt(g.rate))}${kv('累计流量', size(g.bytes))}</div>
<div class="fg gap">${kv('优先级', QUEUE[q] ?? '默认')}${kv('转发方式', g.hw === g.n ? '硬件加速' : g.hw ? `${g.hw} 条硬件加速，${g.n - g.hw} 条由 CPU 处理` : '由 CPU 处理')}${g.cap ? kv('限速', opt.text(g.cap)) : ''}</div>
${g.many ? `<h5>网速最快的对端</h5><div class="fg">${top.slice(0, 5).map(x => `<div class="li kv"><span class="num pe" title="${esc(addr(x.ip, x.port))}">${esc(addr(x.ip, x.port))}</span><span class="v num mut">${rt(x.rate)}</span></div>`).join('')}</div>${g.n >= 20 ? '<p class="mut sm note">一个端口连着很多对端，常见于 BT 下载和 P2P 应用。</p>' : ''}` : ''}
<div class="foot"><div class="button-row">${g.dev ? '<button type="button" class="btn cbi-button" data-do="dev">查看设备</button>' : ''}<i class="sp"></i><button type="button" class="btn cbi-button" data-do="close">关闭</button><button type="button" class="btn cbi-button cbi-button-positive important" data-do="limit">${g.cap ? '修改限速' : '限速'}</button></div></div>`;
	root.addEventListener('click', e => {
		const a = e.target.closest('[data-do]')?.dataset.do;
		if (!a) return;
		ui.hideModal();
		if (a === 'dev') opt.device(g.dev.mac);
		if (a === 'limit') opt.limit(g);
	});
	ui.showModal(title(g), [ root ], 'nc-modal');
}

return baseclass.extend({ tracker, row, open, title, who, SVG });
