'use strict';
'require baseclass';
'require rpc';
'require dwrt.util as util';

/* 网络健康：平时一行结论，点开看各项数据。数据来自后台程序 dwrt-netmon，每 30 秒测一轮。 */

const callHealth = rpc.declare({ object: 'dwrt.net', method: 'health', expect: { '': {} } });
const { n0, esc } = util;

const ms = v => v == null ? '—' : v < 10 ? `${v.toFixed(1)} ms` : `${Math.round(v)} ms`;
const pct = v => `${v < 1 ? +v.toFixed(1) : Math.round(v)}%`;
const span = s => { const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分钟` : `${m} 分钟`; };
const PROTO = { pppoe: '宽带拨号', dhcp: '自动获取地址', static: '固定地址' };

/* [ 级别, 结论 ]，最严重的在前 */
function judge(h) {
	const { wan, v4, v6, dns } = h;
	if (h.age == null) return [ 'wait', '正在检测网络…' ];
	if (!wan?.up) return [ 'bad', '宽带没有连上' ];
	if (!v4) return [ 'wait', '正在检测网络…' ];
	if (!v4.ok && !dns?.ok) return [ 'bad', '连不上互联网' ];
	if (dns && !dns.ok) return [ 'bad', '域名解析失败，网页可能打不开' ];
	if (v4.loss >= 5) return [ 'warn', '网络不稳定，有丢包' ];
	if (v4.rtt >= 100) return [ 'warn', '网络延迟偏高' ];
	if (v4.jitter >= 30) return [ 'warn', '网络延迟忽高忽低' ];
	if (dns?.ms >= 300) return [ 'warn', '域名解析偏慢' ];
	if (v6 && !v6.ok) return [ 'warn', 'IPv6 不通' ];
	return [ 'ok', '网络正常' ];
}

function make() {
	let h = null, gone = false, denied = false, open = false, at = 0;

	function refresh(force) {
		if (!force && Date.now() - at < 15000)
			return Promise.resolve(false);
		at = Date.now();
		return callHealth().then(r => { h = r; gone = !r?.wan; denied = false; }, e => { gone = true; denied = /-32002|denied/i.test(e?.message); }).then(() => true);
	}
	function rows() {
		const { wan, v4, v6, dns } = h, on = wan.up, ports = (h.slow_ports ?? []).map(p => `${p.name.toUpperCase()} 只有 ${p.speed} Mbps`).join('，');
		return [
			[ '互联网', !on ? '没有连接' : !v4 ? '正在检测' : v4.ok || dns?.ok ? '正常' : '不通', on && v4 && !v4.ok && !dns?.ok ? 'bad' : '' ],
			[ '延迟', ms(v4?.rtt), v4?.rtt >= 100 ? 'warn' : '' ],
			[ '抖动', ms(v4?.jitter), v4?.jitter >= 30 ? 'warn' : '' ],
			[ '丢包', v4 ? pct(v4.loss) : '—', v4?.loss >= 5 ? 'warn' : '' ],
			[ '域名解析', !dns ? '—' : dns.ok ? ms(dns.ms) : '失败', dns && !dns.ok ? 'bad' : dns?.ms >= 300 ? 'warn' : '' ],
			[ 'IPv6', !on ? '—' : !v6 ? '没有启用' : v6.ok ? `正常，${ms(v6.rtt)}` : '不通', v6 && !v6.ok ? 'warn' : '' ],
			[ '上网方式', `${PROTO[wan.proto] ?? wan.proto ?? '—'}${on ? '，已连接' : '，没有连上'}`, on ? '' : 'bad' ],
			[ '已在线', on ? span(n0(wan.uptime)) : '—', '' ],
			[ '连接数', h.conns?.[1] ? `${n0(h.conns[0]).toLocaleString()}，占上限 ${pct(n0(h.conns[0]) / h.conns[1] * 100)}` : '—', n0(h.conns?.[0]) / n0(h.conns?.[1]) >= .8 ? 'warn' : '' ],
			[ '网口速率', ports || '正常', ports ? 'note' : '' ]
		];
	}
	function html() {
		if (denied)
			return '<div class="cbi-section hl"><div class="hs"><i class="dot off"></i><b>请重新登录</b><span class="mut sm">页面更新了，退出再登录一次才能读取网络检测数据</span></div></div>';
		if (gone)
			return '<div class="cbi-section hl"><div class="hs"><i class="dot off"></i><b>网络检测没有运行</b><span class="mut sm">后台程序 dwrt-netmon 没有响应</span></div></div>';
		if (!h)
			return '<div class="cbi-section hl"><div class="hs"><i class="dot off"></i><b>正在检测网络…</b></div></div>';
		const [ lv, t ] = judge(h), { v4, wan } = h, sum = v4?.ok ? [ `延迟 ${ms(v4.rtt)}`, `丢包 ${pct(v4.loss)}`, `已在线 ${span(n0(wan.uptime))}` ] : [];
		return `<div class="cbi-section hl"><div class="hs" tabindex="0" role="button" aria-expanded="${open}" data-health="1"><i class="dot ${lv === 'wait' ? 'off' : lv}"></i><b>${t}</b><span class="mut sm num hm">${sum.map(x => `<span>${x}</span>`).join('')}</span><i class="go"></i></div>${open ? `<div class="hg">${rows().map(([ k, v, c ]) => `<div><span class="mut sm">${k}</span><b class="num ${c}">${esc(v)}</b></div>`).join('')}</div><p class="mut sm hn">每 30 秒测一次，丢包按最近 5 分钟算。${h.age != null ? `上次检测在 ${n0(h.age)} 秒前。` : ''}</p>` : ''}</div>`;
	}
	return { refresh, html, toggle: () => { open = !open; } };
}

return baseclass.extend({ make, judge });
