'use strict';
'require baseclass';
'require rpc';
'require fs';
'require uci';
'require ui';
'require dwrt.util as util';

/* 设备详情的扩展：最近 7 天流量、固定 IP、远程唤醒。 */

const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callDump = rpc.declare({ object: 'network.interface', method: 'dump', expect: { interface: [] } });
const callCommit = rpc.declare({ object: 'uci', method: 'commit', params: [ 'config' ], reject: true });
const { CTL, esc, n0, size } = util;
const DAYS = 7, WEEK = '日一二三四五六';

/* ---------- 最近 7 天 ---------- */
/* 过去的日子不会再变，每天只读一次；今天用实时数据 */
function week() {
	const cache = {};
	let sel = -1;
	const load = days => Promise.all(days.slice(0, -1).filter(d => !cache[d]).map(d =>
		fs.exec_direct(CTL, [ 'mac-snap', d, d ], 'json').then(r => {
			cache[d] = { has: (r?.history?.daily ?? []).length > 0, by: Object.fromEntries((r?.clients ?? []).map(c => [ String(c.mac).toLowerCase(), [ n0(c.rx_bytes), n0(c.tx_bytes) ] ])) };
		})));
	const build = (dev, days) => days.map((d, i) => {
		const c = cache[d], last = i === days.length - 1, v = last ? [ dev.day, dev.dayUp ] : c?.by[dev.mac] ?? [ 0, 0 ], t = new Date(`${d}T00:00:00Z`);
		return { d, none: !last && !c?.has, down: v[0], up: v[1], sum: v[0] + v[1], label: last ? '今天' : `周${WEEK[t.getUTCDay()]}`, date: `${t.getUTCMonth() + 1}/${t.getUTCDate()}` };
	});
	const line = l => {
		const x = l[sel];
		if (x) return `${x.date} ${x.label}：${x.none ? '没有记录' : `下载 ${size(x.down)}，上传 ${size(x.up)}`}`;
		const k = l.filter(v => !v.none);
		return `合计 ${size(k.reduce((a, v) => a + v.sum, 0))}${k.length < DAYS ? `，只有 ${k.length} 天的记录` : ''}`;
	};
	function html(l) {
		const max = Math.max(1, ...l.map(x => x.sum));
		return `<div class="ln"><span class="num" id="wkn">${line(l)}</span><span class="mut sm kk"><span><i class="key"></i>下载</span><span><i class="key u"></i>上传</span></span></div><div class="wk">${l.map((x, i) => `<div tabindex="0" data-wk="${i}" aria-label="${esc(`${x.date} ${x.label}，${x.none ? '没有记录' : `下载 ${size(x.down)}，上传 ${size(x.up)}`}`)}"><span class="wb">${x.none ? '' : `<i class="u" style="height:${x.up / max * 100}%"></i><i style="height:${x.down / max * 100}%"></i>`}</span><span class="mut sm">${x.label}</span></div>`).join('')}</div>`;
	}
	/* 指到或选中某一天时，上面一行显示那天的数字 */
	function hover(el, get) {
		const at = e => { const t = e.target.closest?.('[data-wk]'), n = t ? +t.dataset.wk : -1; if (n !== sel) { sel = n; const o = el.querySelector('#wkn'); if (o) o.textContent = line(get()); } };
		el.onpointerover = at;
		el.addEventListener('focusin', at);
		el.addEventListener('focusout', () => { sel = -1; el.querySelector('#wkn').textContent = line(get()); });
		el.onpointerleave = () => { sel = -1; el.querySelector('#wkn').textContent = line(get()); };
	}
	return { load, build, html, hover, reset: () => { sel = -1; } };
}

/* ---------- 固定 IP ---------- */
const macsOf = h => (Array.isArray(h.mac) ? h.mac : String(h.mac ?? '').split(/\s+/)).map(m => m.toLowerCase());
const hosts = () => uci.sections('dhcp', 'host');
const hostOf = mac => hosts().filter(h => macsOf(h).includes(mac)).sort((a, b) => !!b.ip - !!a.ip)[0];
const num = ip => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim()); return m && m.slice(1).every(x => +x < 256) ? m.slice(1).reduce((a, x) => a * 256 + +x, 0) : null; };
const str = n => [ 24, 16, 8, 0 ].map(b => Math.floor(n / 2 ** b) % 256).join('.');
const fixed = mac => hostOf(mac)?.ip ?? '';

function fixDialog(dev, devices, done, fail) {
	return Promise.all([ callDump(), L.resolveDefault(callHints(), {}) ]).then(([ ifs, hints ]) => {
		const a = ifs.find(i => i.interface === 'lan')?.['ipv4-address']?.[0];
		if (!a)
			throw new Error('没有读到局域网地址');
		const own = num(a.address), block = 2 ** (32 - a.mask), net = Math.floor(own / block) * block;
		const pool = uci.get('dhcp', 'lan') ?? {}, from = net + n0(pool.start ?? 100), to = from + n0(pool.limit ?? 150) - 1;
		/* 已经被占用的地址，以及是谁在用 */
		const used = new Map(), cur = hostOf(dev.mac);
		for (const [ m, h ] of Object.entries(hints))
			for (const ip of h.ipaddrs ?? []) if (m.toLowerCase() !== dev.mac && num(ip) != null) used.set(num(ip), h.name || m);
		for (const d of devices) if (d.mac !== dev.mac && num(d.ip) != null) used.set(num(d.ip), d.name);
		for (const h of hosts()) if (h !== cur && !macsOf(h).includes(dev.mac) && num(String(h.ip ?? '')) != null) used.set(num(h.ip), h.name || macsOf(h)[0]);
		used.set(own, '路由器');
		/* 优先推荐自动分配范围以外的地址 */
		let free = null;
		for (let n = net + 2; n < Math.min(from, net + block - 1) && free == null; n++) if (!used.has(n)) free = n;

		const root = E('div', { 'class': 'nc nc-ov nc-rule' }), $ = s => root.querySelector(s);
		root.innerHTML = `<div class="lhd"><span class="gr"><b>${esc(dev.name)}</b><span class="mut sm">现在的地址 ${esc(dev.ip || '未知')}</span></span></div>
<div class="fg"><div class="li kv"><label for="fip">固定为</label><input type="text" inputmode="decimal" class="cbi-input-text" id="fip" autocomplete="off" value="${esc(cur?.ip ?? dev.ip)}"></div></div>
<div class="chips">${dev.ip ? `<button type="button" class="chip" data-ip="${esc(dev.ip)}"><span>用现在的 ${esc(dev.ip)}</span></button>` : ''}${free != null ? `<button type="button" class="chip" data-ip="${str(free)}"><span>空闲的 ${str(free)}</span></button>` : ''}</div>
<div class="foot"><div class="say sm mut" id="fsay" aria-live="polite"></div><div class="button-row"><button type="button" class="btn cbi-button cbi-button-remove" data-do="del" ${cur?.ip ? '' : 'hidden'}>取消固定</button><i class="sp"></i><button type="button" class="btn cbi-button" data-do="close">关闭</button><button type="button" class="btn cbi-button cbi-button-positive important" data-do="save">保存</button></div></div>`;
		const say = () => {
			const n = num($('#fip').value);
			const bad = n == null ? '请填写完整的 IP 地址。' : n <= net || n >= net + block - 1 ? `要在 ${str(net + 1)} 到 ${str(net + block - 2)} 之间。` : used.has(n) ? `这个地址已经给「${used.get(n)}」用了。` : '';
			$('#fsay').textContent = bad || (n >= from && n <= to ? '保存后，设备下次联网时生效。这个地址在自动分配范围内，可以用，但建议选范围外的。' : '保存后，设备下次联网时生效。');
			$('[data-do=save]').disabled = !!bad || str(n) === cur?.ip;
			root.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.ip === $('#fip').value.trim())));
		};
		const commit = msg => {
			root.inert = true;
			return uci.save().then(() => callCommit('dhcp')).then(() => { ui.hideModal(); done(msg); }, e => { root.inert = false; fail(e); })
				.then(() => { uci.unload('dhcp'); return uci.load('dhcp'); });
		};
		root.addEventListener('input', say);
		root.addEventListener('click', e => {
			const D = e.target.closest('button')?.dataset;
			if (!D) return;
			if (D.ip) { $('#fip').value = D.ip; say(); }
			else if (D.do === 'close') ui.hideModal();
			else if (D.do === 'save') {
				const ip = str(num($('#fip').value));
				let sid = cur?.['.name'];
				if (!sid) {
					sid = uci.add('dhcp', 'host');
					if (/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(dev.name)) uci.set('dhcp', sid, 'name', dev.name);
					uci.set('dhcp', sid, 'mac', [ dev.mac.toUpperCase() ]);
				}
				uci.set('dhcp', sid, 'ip', ip);
				commit(`${dev.name} 已固定为 ${ip}`);
			}
			else if (D.do === 'del') {
				/* 这一条还有名称或别的设置时，只去掉地址 */
				const keep = Object.keys(cur).some(k => k[0] !== '.' && ![ 'mac', 'ip', 'dns' ].includes(k));
				if (keep) uci.unset('dhcp', cur['.name'], 'ip');
				else uci.remove('dhcp', cur['.name']);
				commit(`${dev.name} 改回自动分配地址`);
			}
		});
		ui.showModal('固定 IP', [ root ], 'nc-modal');
		say();
	}).catch(fail);
}

/* ---------- 远程唤醒 ---------- */
const canWake = d => [ 'pc', 'nas' ].includes(d.type);
const wake = mac => fs.exec('/usr/bin/etherwake', [ '-b', '-i', 'br-lan', mac ]).then(r => { if (r.code !== 0) throw new Error((r.stderr || r.stdout || '').trim() || `退出码 ${r.code}`); });

return baseclass.extend({ week, fixed, fixDialog, canWake, wake });
