'use strict';
'require baseclass';
'require rpc';
'require dwrt.util as util';

/* 网速历史图：15 分钟、1 小时、24 小时。3 分钟的实时图在 util.plot 里。 */

const callTraffic = rpc.declare({ object: 'dwrt.net', method: 'traffic', params: [ 'range' ], expect: { '': {} } });
const { rt, pad } = util;
const SPANS = [ [ 'live', '3 分钟' ], [ '15m', '15 分钟' ], [ '1h', '1 小时' ], [ '24h', '24 小时' ] ];
const NAMES = { '15m': '15 分钟', '1h': '1 小时', '24h': '24 小时' };
const L0 = 44, B0 = 22, T0 = 8, R0 = 4;

function make(find) {
	let span = 'live', data = null, at = 0, error = '', hover = null, seq = 0;
	const hm = (t, s) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}${s ? `:${pad(d.getSeconds())}` : ''}`; };

	function load(force) {
		if (span === 'live' || (!force && data && Date.now() - at < Math.max(5, data.step) * 1000))
			return Promise.resolve();
		const n = ++seq, want = span;
		return callTraffic(want).then(r => {
			if (n !== seq || want !== span) return;
			error = Array.isArray(r?.points) ? '' : '后台记录没有运行，看不了历史网速';
			data = r;
			at = Date.now();
		}, () => { if (n === seq) error = '后台记录没有运行，看不了历史网速'; }).then(() => { if (n === seq && hover == null) draw(); });
	}

	function draw() {
		const el = find();
		if (!el || span === 'live') return;
		const P = data?.points ?? [];
		if (error || !data || P.filter(Boolean).length < 2) {
			el.innerHTML = `<div class="wait">${error || (data ? '刚开始记录，过一会儿再来看' : '正在读取…')}</div>`;
			return;
		}
		const W = el.clientWidth, H = el.clientHeight, w = W - L0 - R0, h = H - T0 - B0, N = Math.round(data.span / data.step), off = N - P.length;
		const raw = Math.max(.1, ...P.filter(Boolean).map(p => Math.max(p[0], p[1]) / 1000));
		const step = [ .05, .1, .2, .5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000 ].find(s => raw / s <= 4) ?? 2500, top = Math.ceil(raw / step - 1e-9) * step;
		const x = i => L0 + (off + i) / (N - 1) * w, y = v => T0 + h - v / 1000 / top * h, f = v => v.toFixed(1), base = f(y(0));
		/* 没有数据的时段断开，不连成直线 */
		const runs = [];
		P.forEach((p, i) => { if (!p) return; if (i && P[i - 1]) runs[runs.length - 1].push(i); else runs.push([ i ]); });
		const line = k => runs.map(r => r.map((i, j) => `${j ? 'L' : 'M'}${f(x(i))} ${f(y(P[i][k]))}`).join('') + (r.length === 1 ? 'h.1' : '')).join('');
		const area = runs.map(r => `M${f(x(r[0]))} ${base}${r.map(i => `L${f(x(i))} ${f(y(P[i][0]))}`).join('')}V${base}Z`).join('');
		let grid = '';
		for (let i = 0; i <= Math.round(top / step); i++) {
			const v = +(i * step).toFixed(2);
			grid += `<line x1="${L0}" x2="${W - R0}" y1="${f(y(v * 1000))}" y2="${f(y(v * 1000))}" stroke="var(--line)"/><text x="${L0 - 8}" y="${f(y(v * 1000) + 4)}" text-anchor="end">${v}</text>`;
		}
		const t0 = at - data.span * 1000, mid = W < 420 ? [ .5 ] : [ .25, .5, .75 ];
		el.innerHTML = `<svg role="img" aria-label="最近 ${NAMES[span]}的下载和上传网速，单位 Mbps">${grid}<path d="${area}" fill="var(--ac)" opacity=".1"/><path d="${line(0)}" fill="none" stroke="var(--ac)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><path d="${line(1)}" fill="none" stroke="var(--up)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><g visibility="hidden"><line y1="${T0}" y2="${H - B0}" stroke="var(--mut)"/><circle r="4" fill="var(--ac)" stroke="var(--face)" stroke-width="2"/><circle r="4" fill="var(--up)" stroke="var(--face)" stroke-width="2"/></g><text x="${L0}" y="${H - 4}">${hm(t0)}</text>${mid.map(m => `<text x="${L0 + w * m}" y="${H - 4}" text-anchor="middle">${hm(t0 + data.span * 1000 * m)}</text>`).join('')}<text x="${W - R0}" y="${H - 4}" text-anchor="end">现在（Mbps）</text></svg><div class="tip" hidden></div>`;
		const g = el.querySelector('svg g'), tip = el.lastChild, [ rule, d0, d1 ] = g.children, long = data.step >= 60;
		el.onpointermove = e => {
			const i = Math.max(0, Math.min(P.length - 1, Math.round((e.clientX - el.getBoundingClientRect().left - L0) / w * (N - 1)) - off)), p = P[i], X = x(i), t = at - (P.length - 1 - i) * data.step * 1000;
			hover = i;
			g.setAttribute('visibility', 'visible');
			rule.setAttribute('x1', X);
			rule.setAttribute('x2', X);
			[ d0, d1 ].forEach((d, k) => { d.setAttribute('cx', X); d.setAttribute('cy', p ? y(p[k]) : -20); });
			tip.hidden = false;
			tip.style.cssText = X > W / 2 ? `right:${W - X + 10}px` : `left:${X + 10}px`;
			const row = (k, c, n) => `<div><i class="key ${c}"></i><b>${rt(p[k])}</b> ${n}${long ? `<span class="mut">，最高 ${rt(p[k + 2])}</span>` : ''}</div>`;
			tip.innerHTML = `<div class="mut">${long ? `${hm(t - data.step * 1000)}–${hm(t)} 平均` : hm(t, true)}</div>${p ? row(0, '', '下载') + row(1, 'u', '上传') : '<div>没有记录</div>'}`;
		};
		el.onpointerleave = () => { hover = null; tip.hidden = true; g.setAttribute('visibility', 'hidden'); };
	}

	return {
		SPANS, load, draw,
		get span() { return span; },
		set span(v) { span = v; data = null; error = ''; hover = null; seq++; const el = find(); if (el) { el.onpointermove = el.onpointerleave = null; el.innerHTML = ''; } }
	};
}

return baseclass.extend({ make });
