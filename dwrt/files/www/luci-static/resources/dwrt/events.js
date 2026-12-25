'use strict';
'require baseclass';
'require rpc';
'require dwrt.util as util';

/* 最近动态：新设备接入、宽带断线、网口降速。由后台程序 dwrt-netmon 记录，重启后从头开始。 */

const callEvents = rpc.declare({ object: 'dwrt.net', method: 'events', expect: { '': {} } });
const callClear = rpc.declare({ object: 'dwrt.net', method: 'clear', reject: true });
const { esc, n0 } = util;
const SHOW = 5;
const DOWN = '<path d="M5 12.500a10 10 0 0 1 5-2.700M2 9a15 15 0 0 1 6.500-3.400M14 5.400A15 15 0 0 1 22 9M8.500 16a5 5 0 0 1 7 0M12 19.500h.01M4 3l16 18"/>';
const PORT = '<rect x="4" y="5" width="16" height="13" rx="2"/><path d="M8 18v-5h8v5M12 5v3"/>';

const secs = s => s < 60 ? `${Math.max(1, s)} 秒` : s < 3600 ? `${Math.round(s / 60)} 分钟` : `${(s / 3600).toFixed(1)} 小时`;
const speed = v => v >= 1000 ? `${v / 1000} Gbps` : `${v} Mbps`;
/* 第一个字节的次低位是 1，表示手机、电脑随机生成的地址 */
const random = mac => (parseInt(mac.slice(0, 2), 16) & 2) > 0;

function make(getDevices, kit) {
	let list = [], at = 0, all = false;

	function refresh(force) {
		if (!force && Date.now() - at < 15000)
			return Promise.resolve();
		at = Date.now();
		return callEvents().then(r => { list = r?.events ?? []; }, () => { list = []; });
	}
	/* 同一个网口、同一条宽带的事件合成一行，显示最近一次和次数 */
	function merged() {
		const by = new Map();
		for (const e of list.slice().sort((a, b) => n0(a.age) - n0(b.age))) {
			const k = `${e.kind}|${e.mac ?? e.port ?? ''}`, x = by.get(k);
			if (x) x.n++;
			else by.set(k, { ...e, n: 1 });
		}
		return [ ...by.values() ];
	}
	const glyph = (p, c) => `<span class="ic ${c}" aria-hidden="true"><svg viewBox="0 0 24 24">${p}</svg></span>`;
	const times = e => e.n > 1 ? `，共 ${e.n} 次` : '';
	function row(e) {
		let ic, title, sub, dev;
		if (e.kind === 'new') {
			dev = getDevices().find(d => d.mac === e.mac);
			ic = kit.icon(dev ?? { type: 'other' });
			title = `新设备：${dev?.name ?? e.name ?? e.ip}`;
			sub = `${e.ip}${random(e.mac) ? '，用的是随机地址，可能是家里手机换了地址' : ''}`;
		}
		else if (e.kind === 'wan') {
			ic = glyph(DOWN, e.secs == null ? 'bad' : 'warn');
			title = e.secs == null ? '宽带断线，还没恢复' : '宽带断线';
			sub = e.secs == null ? '断开后会自动重新连接' : `断了 ${secs(e.secs)}${times(e)}`;
		}
		else if (e.kind === 'port') {
			ic = glyph(PORT, 'warn');
			title = `${String(e.port).toUpperCase()} 网口降速`;
			sub = `从 ${speed(n0(e.from))} 降到 ${speed(n0(e.to))}${times(e)}。设备关机或待机时也会这样`;
		}
		else return '';
		return `<div class="li nw" ${dev ? `tabindex="0" role="button" data-dev="${esc(dev.mac)}"` : ''}>${ic}<span class="gr"><b>${esc(title)}</b><span class="mut sm">${esc(sub)}</span></span><span class="mut sm v">${n0(e.age) < 60 ? '刚刚' : util.ago(n0(e.age))}</span>${dev ? '<i class="go"></i>' : ''}</div>`;
	}
	function html() {
		const l = merged();
		if (!l.length)
			return '';
		return `<section><div class="sh"><h3>最近动态</h3><button type="button" class="link" data-act="evclear">清空</button></div><div class="cbi-section">${l.slice(0, all ? undefined : SHOW).map(row).join('')}${l.length > SHOW && !all ? `<div class="more"><button type="button" class="link" data-act="evall">显示全部 ${l.length} 条</button></div>` : ''}</div></section>`;
	}
	return { refresh, html, showAll: () => { all = true; }, clear: () => callClear().then(() => { all = false; return refresh(true); }) };
}

return baseclass.extend({ make });
