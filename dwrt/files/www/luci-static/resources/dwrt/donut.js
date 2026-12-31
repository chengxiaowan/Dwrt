'use strict';
'require baseclass';
'require dwrt.util as util';

/*
 * 应用页的环形图：每个分类在已识别流量里各占多少。
 * 没认出来的流量往往远多于其他，画进去会把别的挤成细线，所以只用文字说明。
 * 颜色跟着分类走，不随排名变化；最多画 5 类，其余并入灰色的「其他」。
 */

const { CATS, esc, size } = util;
const MAX = 5, R = 80, W = 28, LEN = 2 * Math.PI * R, GAP = 3;
/* 分类编号 → 颜色序号，环上也按这个顺序排，刷新时各段位置才稳定 */
const HUE = { 4: 1, 9: 2, 5: 3, 6: 4, 3: 5, 1: 6, 8: 7, 11: 8 };

const pct = (b, sum) => { const p = b / sum * 100; return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`; };

/* cats: util.kit().categories() 的结果，已按流量从大到小排好 */
function build(cats) {
	const known = cats.filter(c => c.id), sum = known.reduce((a, c) => a + c.b, 0);
	const top = known.filter(c => HUE[c.id]).slice(0, MAX), rest = known.filter(c => !top.includes(c));
	const parts = top.slice().sort((a, b) => HUE[a.id] - HUE[b.id]).map(c => ({ id: c.id, name: CATS[c.id], b: c.b, hue: HUE[c.id] }));
	if (rest.length)
		parts.push({ id: rest.length === 1 ? rest[0].id : 0, name: rest.length === 1 ? CATS[rest[0].id] : '其他', b: rest.reduce((a, c) => a + c.b, 0), hue: 0 });
	return { sum, parts, unknown: cats.find(c => !c.id)?.b ?? 0, hue: id => top.some(c => c.id === id) ? HUE[id] : 0, share: c => c.id && sum ? pct(c.b, sum) : '' };
}

const center = (t, v, p) => `<span class="mut sm">${esc(t)}</span><b class="num">${v}</b><span class="mut sm num">${p}</span>`;
const total = m => center('已识别', size(m.sum), '');

function html(m) {
	if (!m.sum)
		return '<div class="empty">还没有识别到应用</div>';
	let at = 0;
	const gap = m.parts.length > 1 ? GAP : 0;
	const arcs = m.parts.map((p, i) => {
		const len = p.b / m.sum * LEN, on = Math.max(1.5, len - gap), s = `<circle class="h${p.hue}" data-arc="${i}" ${p.id ? `data-cat="${p.id}"` : ''} cx="110" cy="110" r="${R}" stroke-dasharray="${on.toFixed(2)} ${(LEN - on).toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}"/>`;
		at += len;
		return s;
	}).join('');
	return `<div class="ring"><svg viewBox="0 0 220 220" role="img" aria-label="已识别流量的占比：${esc(m.parts.map(p => `${p.name} ${pct(p.b, m.sum)}`).join('，'))}"><g fill="none" stroke-width="${W}" transform="rotate(-90 110 110)">${arcs}</g></svg><div class="mid">${total(m)}</div></div>${m.unknown ? `<p class="mut sm">另有 ${size(m.unknown)} 没认出来，没有算进图里</p>` : ''}`;
}

/* 指到某一段时，中间显示它的数值 */
function hover(box, model) {
	const show = i => {
		const m = model(), p = m?.parts[i], mid = box.querySelector('.mid');
		if (!mid) return;
		mid.innerHTML = p ? center(p.name, size(p.b), pct(p.b, m.sum)) : total(m);
		box.querySelectorAll('[data-arc]').forEach(a => a.classList.toggle('dim', !!p && +a.dataset.arc !== i));
	};
	box.addEventListener('pointerover', e => show(+(e.target.dataset?.arc ?? -1)));
	box.addEventListener('pointerleave', () => show(-1));
}

return baseclass.extend({ build, html, hover });
