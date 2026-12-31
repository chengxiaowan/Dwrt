'use strict';
'require baseclass';
'require uci';
'require ui';
'require dwrt.util as util';

/*
 * 限速：限速窗口由应用限速和连接限速共用。
 * 应用限速保存在 sqm-npu 的 app_limit，由 sqm-npu-ctl app-limit 写入，重启后仍然有效。
 */

const { CATS, esc, n0 } = util;
const mbps = k => String(+(k / 1000).toFixed(2));
const text = l => [ l.down ? `下载 ${mbps(l.down)}` : '', l.up ? `上传 ${mbps(l.up)}` : '' ].filter(Boolean).join('，') + ' Mbps';
const PRESETS = [ [ 1, .5 ], [ 5, 1 ], [ 20, 5 ], [ 50, 10 ] ];

function list() {
	return uci.sections('sqm-npu', 'app_limit').filter(s => s.enabled !== '0').map(s => ({
		sid: s['.name'], app: n0(s.app_id), cat: n0(s.cat_id), mac: String(s.mac ?? '').toLowerCase(), up: n0(s.up_kbps), down: n0(s.down_kbps)
	})).filter(l => (l.app || CATS[l.cat]) && (l.up || l.down));
}

const same = (l, app, cat) => app ? l.app === app : !l.app && l.cat === cat;

/*
 * 限速窗口。opt: title, lead, name, note, who([值, 名称]数组，可省略), cur(who) 返回已有限速,
 * pick(默认 who), save(who, down, up), remove(who)，速率单位都是 kbps
 */
function dialog(opt) {
	let who = opt.pick ?? '', old, down, up;
	const root = E('div', { 'class': 'nc nc-ov nc-rule' }), $ = s => root.querySelector(s);
	const show = k => k ? mbps(k) : '';
	const read = () => { old = opt.cur(who); down = show(old?.down); up = show(old?.up); };
	const kb = v => String(v).trim() === '' ? 0 : Math.round(+v * 1000);
	read();
	const field = (id, t) => `<div class="li kv"><label for="${id}">${t}</label><span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="${id}" placeholder="不限"><span class="mut">Mbps</span></span></div>`;
	root.innerHTML = `<div class="lhd">${opt.lead ?? ''}<span class="gr"><b>${esc(opt.name)}</b>${opt.sub ? `<span class="mut sm">${esc(opt.sub)}</span>` : ''}</span></div>
<div class="fg">${opt.who ? `<div class="li kv"><label for="lwho">对谁生效</label><select class="cbi-input-select" id="lwho">${opt.who.map(([ v, t ]) => `<option value="${esc(v)}" ${v === who ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>` : ''}${field('ldown', '下载最快')}${field('lup', '上传最快')}</div>
<div class="chips"><span class="mut sm cl">下载 / 上传</span>${PRESETS.map(([ d, u ]) => `<button type="button" class="chip" data-d="${d}" data-u="${u}"><span>${d} / ${u}</span></button>`).join('')}</div>
<div class="foot"><div class="say sm mut" id="lsay" aria-live="polite"></div><div class="button-row"><button type="button" class="btn cbi-button cbi-button-remove" data-do="del">取消限速</button><i class="sp"></i><button type="button" class="btn cbi-button" data-do="close">关闭</button><button type="button" class="btn cbi-button cbi-button-positive important" data-do="save">保存</button></div></div>`;

	function sync(fill) {
		if (fill) {
			$('#ldown').value = down;
			$('#lup').value = up;
		}
		const d = kb(down), u = kb(up), bad = ![ d, u ].every(v => v === 0 || v >= 100 && v <= 2500000);
		$('#lsay').textContent = bad ? '请填 0.1 到 2500 之间的数字，留空表示不限。' : !d && !u ? '至少填一项。' : opt.note;
		$('[data-do=save]').disabled = bad || !d && !u;
		$('[data-do=del]').hidden = !old;
		root.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(+c.dataset.d * 1000 === d && +c.dataset.u * 1000 === u)));
	}
	const run = p => {
		root.inert = true;
		return p.then(ui.hideModal, () => { root.inert = false; });
	};
	sync(true);
	root.addEventListener('input', e => {
		const t = e.target;
		if (t.id === 'lwho') { who = t.value; read(); return sync(true); }
		if (t.id === 'ldown') down = t.value;
		if (t.id === 'lup') up = t.value;
		sync();
	});
	root.addEventListener('click', e => {
		const b = e.target.closest('button'), D = b?.dataset;
		if (!b || b.disabled) return;
		if (D.d) { down = D.d; up = D.u; sync(true); }
		else if (D.do === 'close') ui.hideModal();
		else if (D.do === 'del') run(opt.remove(who));
		else if (D.do === 'save') run(opt.save(who, kb(down), kb(up)));
	});
	ui.showModal(opt.title, [ root ], 'nc-modal');
}

return baseclass.extend({ list, same, text, dialog });
