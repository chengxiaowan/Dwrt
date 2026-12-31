'use strict';
'require baseclass';
'require uci';
'require ui';
'require dwrt.util as util';

/*
 * 上网管控：读写 sqm-npu 的 mac_policy，与 ZTE SQM 页面共用同一份配置。
 * 每条规则只对应一台设备。这里不支持的写法（应用和分类混选、旧版 cat_mask）只显示，仍到原页面编辑。
 */

const { CATS, esc, n0, pad } = util;
const MAX_APPS = 8, DAYS = [ [ 1, '一' ], [ 2, '二' ], [ 3, '三' ], [ 4, '四' ], [ 5, '五' ], [ 6, '六' ], [ 0, '日' ] ];
/* 0 是未识别，12 是系统；其余可以按分类管控 */
const PICK_CATS = [ 1, 3, 4, 5, 6, 2, 7, 8, 9, 11, 10 ];
/* vip 除了排在前面，还不受 BT 限制影响；数字是流控的八个队列 */
const PRIO = [ [ 'vip', '最高', '优先级最高，不受 BT 限制' ], [ '0', '和通话一样' ], [ '1', '和游戏、会议一样' ], [ '2', '和社交一样' ], [ '3', '和直播、网页一样' ], [ '4', '和影音一样' ], [ '5', '和视频缓冲一样' ], [ '6', '和云盘下载一样，靠后' ], [ '7', '和 BT 一样，最后' ] ];
const ICONS = {
	ban: '<circle cx="12" cy="12" r="8.500"/><path d="M6 6l12 12"/>',
	slow: '<path d="M4 17a8.500 8.500 0 1 1 16 0"/><path d="M12 14l4-4"/>',
	prio: '<path d="M12 19V5M6 11l6-6 6 6"/>',
	back: '<path d="M12 5v14M6 13l6 6 6-6"/>',
	other: '<path d="M4 7h16M4 12h16M4 17h16"/>'
};
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`;

const ids = v => [ ...new Set((Array.isArray(v) ? v.join(',') : String(v ?? '')).split(/[\s,]+/).map(Number).filter(n => n > 0)) ];
const mbps = k => String(+(k / 1000).toFixed(2));
const dur = m => m % 60 ? (m > 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分钟` : `${m} 分钟`) : `${m / 60} 小时`;

function parseDays(v) {
	v = String(v || 'all').trim().toLowerCase();
	if (v === 'all' || v === '*') return [ 0, 1, 2, 3, 4, 5, 6 ];
	if (v === 'weekdays' || v === 'workdays') return [ 1, 2, 3, 4, 5 ];
	if (v === 'weekend' || v === 'weekends') return [ 0, 6 ];
	return [ ...new Set(v.split(/[\s,]+/).filter(x => /^[0-7]$/.test(x)).map(x => +x % 7)) ];
}

function daysText(days) {
	const k = [ ...days ].sort().join('');
	return k === '0123456' ? '每天' : k === '12345' ? '周一至周五' : k === '06' ? '周末' : DAYS.filter(d => days.includes(d[0])).map(d => `周${d[1]}`).join('、');
}

function list() {
	return uci.sections('sqm-npu', 'mac_policy').map(s => {
		const apps = ids(s.apps ?? s.app_ids), cats = ids(s.cats ?? s.cat_ids).filter(c => c <= 12), mode = s.mode || 'block';
		const start = s.start_time || '00:00', end = s.end_time || '24:00', allDay = start === end || start === '00:00' && end === '24:00';
		return {
			sid: s['.name'], name: s.name || '', mac: String(s.mac ?? '').toLowerCase(), on: s.enabled !== '0', mode, apps, cats,
			scope: apps.length ? 'apps' : cats.length ? 'cats' : 'all', days: parseDays(s.weekdays), start, end, allDay,
			down: n0(s.down_kbps), up: n0(s.up_kbps), quota: n0(s.quota_min), quotaMb: n0(s.quota_mb), prio: mode === 'vip' ? 'vip' : String(n0(s.target_queue ?? 1) & 7), guard: s.block_doh === '1',
			foreign: ![ 'block', 'low', 'vip', 'queue' ].includes(mode) || apps.length > 0 && cats.length > 0 || !!s.cat_mask
		};
	});
}

const span = r => r.allDay ? '全天' : `${r.start} 至${r.end <= r.start ? '次日 ' : ' '}${r.end === '24:00' ? '24:00' : r.end}`;
const gb = m => m >= 1024 ? `${+(m / 1024).toFixed(1)} GB` : `${m} MB`;
const quotaText = r => [ r.quota ? dur(r.quota) : '', r.quotaMb ? gb(r.quotaMb) : '' ].filter(Boolean).join('或 ');
const when = r => `${daysText(r.days)}${r.allDay ? (r.days.length === 7 ? '全天' : '，全天') : ` ${span(r)}`}${quotaText(r) ? `，用满 ${quotaText(r)}后` : ''}`;
const target = (r, appName) => [ ...r.apps.map(appName), ...r.cats.map(c => CATS[c]) ].join('、');

function title(r, appName) {
	const t = target(r, appName);
	if (r.mode === 'block')
		return t ? `禁止${t}` : '禁止上网';
	if (r.mode === 'low')
		return `${t || '整台设备'}限速 ${mbps(r.down)} Mbps`;
	return `${t || '整台设备'}${r.mode === 'vip' || +r.prio < 4 ? '优先' : +r.prio > 5 ? '靠后' : '调整优先级'}`;
}

/* 一句话说清楚这条规则会怎样，编辑时放在底部 */
function sentence(r, dev, appName) {
	const t = target(r, appName), use = quotaText(r) ? `${t ? `用${t}` : '上网'}累计满 ${quotaText(r)}后，` : '';
	const act = r.mode === 'vip' || r.mode === 'queue' ? `${t || '全部流量'}排队时${PRIO.find(p => p[0] === r.prio).slice(-1)[0]}` : r.mode === 'block' ? (t ? `不能用${t}` : '不能上网') : `${t || '上网'}最快 ${mbps(r.down)} Mbps（上传 ${mbps(r.up)} Mbps）`;
	return `${dev}：${daysText(r.days)}${r.allDay ? '' : ` ${span(r)}`}，${use}${act}。`;
}

/* 生效状态以路由器返回的为准 */
function state(r, live) {
	if (!r.on)
		return [ '', '已暂停' ];
	if (!live)
		return [ '', '等待生效' ];
	if ((r.quota || r.quotaMb) && !live.quota_hit)
		return [ '', `今天已用 ${[ r.quota ? `${Math.floor(n0(live.used_sec) / 60)} / ${r.quota} 分钟` : '', r.quotaMb ? `${gb(Math.round(n0(live.used_mb)))} / ${gb(r.quotaMb)}` : '' ].filter(Boolean).join('，')}` ];
	return live.active ? [ 'ok', r.quota || r.quotaMb ? '额度已用完，生效中' : '生效中' ] : [ '', '不在生效时间' ];
}

/* 写入 uci，还没有提交 */
function put(r) {
	const sid = r.sid || uci.add('sqm-npu', 'mac_policy');
	const v = {
		enabled: r.on ? '1' : '0', name: r.name, mac: r.mac, mode: r.mode, weekdays: r.days.length === 7 ? 'all' : r.days.join(','),
		start_time: r.allDay ? '00:00' : r.start, end_time: r.allDay ? '24:00' : r.end,
		apps: r.scope === 'apps' ? r.apps.join(',') : null, cats: r.scope === 'cats' ? r.cats.join(',') : null, app_ids: null, cat_ids: null,
		quota_min: r.quota ? String(r.quota) : null, quota_mb: r.quotaMb ? String(r.quotaMb) : null,
		target_queue: r.mode === 'queue' ? r.prio : null,
		down_kbps: r.mode === 'low' ? String(r.down) : null, up_kbps: r.mode === 'low' ? String(r.up) : null,
		/* 只管部分应用时，要让 QUIC 退回普通 HTTPS 才认得出来 */
		quic_fallback: r.scope === 'all' ? '0' : '1', block_doh: r.guard ? '1' : '0'
	};
	for (const k in v)
		if (v[k] != null)
			uci.set('sqm-npu', sid, k, v[k]);
		else if (uci.get('sqm-npu', sid, k) != null)
			uci.unset('sqm-npu', sid, k);
	return sid;
}

const blank = mac => ({ sid: '', name: '', mac: mac || '', on: true, mode: 'block', apps: [], cats: [], scope: 'apps', days: [ 0, 1, 2, 3, 4, 5, 6 ], start: '21:00', end: '07:00', allDay: true, down: 2000, up: 1000, quota: 0, quotaMb: 0, prio: 'vip', guard: false });

/* 添加和编辑。opt: rule, mac, devices, apps(应用表), kit, save(rule), remove(rule) */
function edit(opt) {
	const r = opt.rule ? { ...opt.rule, apps: [ ...opt.rule.apps ], cats: [ ...opt.rule.cats ], days: [ ...opt.rule.days ] } : blank(opt.mac);
	const { appIcon, icon } = opt.kit;
	const appName = id => opt.apps[id]?.name ?? `应用 ${id}`;
	let q = '', sure = false, busy = false;

	if (r.allDay && opt.rule) { r.start = '21:00'; r.end = '07:00'; }
	let gbIn = r.quotaMb ? String(+(r.quotaMb / 1024).toFixed(2)) : '';
	const speed = { down: mbps(r.down || 2000), up: mbps(r.up || 1000) };

	const root = E('div', { 'class': 'nc nc-ov nc-rule' }), $ = s => root.querySelector(s);
	const devs = opt.devices.map(d => [ d.mac, d.name ]);
	if (r.mac && !devs.some(d => d[0] === r.mac))
		devs.push([ r.mac, r.name || r.mac ]);
	const devName = () => devs.find(d => d[0] === r.mac)?.[1] ?? '';
	const seg = (key, label, opts, cur) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([ v, t ]) => `<button type="button" data-set="${key}" data-v="${v}" aria-pressed="${String(cur) === String(v)}">${t}</button>`).join('')}</div>`;

	/* 已选的排最前，然后是这台设备今天用过的，搜索时在全部应用里找 */
	const appChips = () => {
		const used = (opt.devices.find(d => d.mac === r.mac)?.apps ?? []).map(a => n0(a.app_id)).filter(id => id && opt.apps[id]);
		const all = Object.keys(opt.apps).map(Number), k = q.trim().toLowerCase();
		const found = k ? all.filter(id => appName(id).toLowerCase().includes(k)) : [ ...new Set([ ...used, ...(opt.common ?? []), ...all ]) ];
		const show = [ ...r.apps, ...found.filter(id => !r.apps.includes(id)) ].slice(0, Math.max(12, r.apps.length + (k ? 12 : 4)));
		return show.map(id => `<button type="button" class="chip" data-app="${id}" aria-pressed="${r.apps.includes(id)}">${appIcon(id, appName(id), 'md')}<span>${esc(appName(id))}</span></button>`).join('') +
			(k && !found.length ? '<span class="mut sm">没有找到，换个名字试试</span>' : '');
	};
	const scope = () => r.scope === 'all' ? '<p class="mut sm note">这台设备的全部网络，包括网页和所有应用。</p>'
		: r.scope === 'cats' ? `<div class="chips">${PICK_CATS.map(c => `<button type="button" class="chip" data-cat="${c}" aria-pressed="${r.cats.includes(c)}"><span>${CATS[c]}</span></button>`).join('')}</div>${r.cats.includes(4) ? '<p class="warn sm note">没认出来的流量大多会算进「影音」，一起限制可能导致网页和其他应用打不开。建议改用「指定应用」。</p>' : ''}`
			: `<input type="text" class="cbi-input-text" id="rq" placeholder="搜索应用" aria-label="搜索应用" value="${esc(q)}"><div class="chips" id="rapps">${appChips()}</div>`;
	const quotas = () => [ ...new Set([ 0, 15, 30, 45, 60, 90, 120, 180, r.quota ]) ].sort((a, b) => a - b);

	const form = () => `
<div class="fg"><div class="li kv"><label for="rdev">设备</label><select class="cbi-input-select" id="rdev">${r.mac ? '' : '<option value="">请选择</option>'}${devs.map(d => `<option value="${esc(d[0])}" ${d[0] === r.mac ? 'selected' : ''}>${esc(d[1])}</option>`).join('')}</select></div></div>
<h5>管什么</h5>
<div class="fg pad">${seg('scope', '限制什么', [ [ 'apps', '指定应用' ], [ 'cats', '按分类' ], [ 'all', '整台设备' ] ], r.scope)}<div id="rscope">${scope()}</div></div>
<h5>怎么处理</h5>
<div class="fg"><div class="li kv"><span>方式</span>${seg('mode', '方式', [ [ 'block', '禁止' ], [ 'low', '限速' ], [ 'pri', '优先级' ] ], r.mode === 'vip' || r.mode === 'queue' ? 'pri' : r.mode)}</div>
<div class="li kv" data-if="pri"><label for="rprio">排队时</label><select class="cbi-input-select" id="rprio">${PRIO.map(([ k, t ]) => `<option value="${k}" ${k === r.prio ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
<div class="li kv" data-if="low"><label for="rdown">下载最快</label><span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="rdown" value="${esc(speed.down)}"><span class="mut">Mbps</span></span></div>
<div class="li kv" data-if="low"><label for="rup">上传最快</label><span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="rup" value="${esc(speed.up)}"><span class="mut">Mbps</span></span></div></div>
<h5>什么时候</h5>
<div class="fg"><div class="li kv"><span>时间</span>${seg('allDay', '时间', [ [ 'true', '全天' ], [ 'false', '固定时段' ] ], r.allDay)}</div>
<div class="li kv" data-if="span"><label for="rstart">从</label><input type="time" class="cbi-input-text tm" id="rstart" value="${r.start}"></div>
<div class="li kv" data-if="span"><label for="rend">到</label><span class="unit"><span class="mut sm" id="rnext"></span><input type="time" class="cbi-input-text tm" id="rend" value="${r.end === '24:00' ? '00:00' : r.end}"></span></div>
<div class="li kv"><span>重复</span><div class="days" role="group" aria-label="重复">${DAYS.map(([ d, t ]) => `<button type="button" data-day="${d}" aria-pressed="${r.days.includes(d)}" aria-label="周${t}">${t}</button>`).join('')}</div></div>
<div class="li kv"><label for="rquota">每天可用时长</label><select class="cbi-input-select" id="rquota">${quotas().map(m => `<option value="${m}" ${m === r.quota ? 'selected' : ''}>${m ? dur(m) : '不设，直接生效'}</option>`).join('')}</select></div>
<div class="li kv"><label for="rgb">每天可用流量</label><span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="rgb" placeholder="不设" value="${gbIn}"><span class="mut">GB</span></span></div></div>
<div class="fg gap"><div class="li kv tall"><label for="rguard"><b>防止绕过</b><span class="mut sm">拦截加密 DNS 和代理。这台设备的 VPN 也会用不了</span></label><input type="checkbox" class="sw" role="switch" id="rguard" ${r.guard ? 'checked' : ''}></div></div>
<div class="foot"><div class="say" id="rsay" aria-live="polite"></div>
<div class="button-row">${opt.rule ? '<button type="button" class="btn cbi-button cbi-button-remove" id="rdel" data-do="del">删除</button><i class="sp"></i>' : ''}<button type="button" class="btn cbi-button" data-do="cancel">取消</button><button type="button" class="btn cbi-button cbi-button-positive important" data-do="save" id="rsave">保存</button></div></div>`;

	function problem() {
		if (!r.mac) return '先选择要管控的设备。';
		if (r.scope === 'apps' && !r.apps.length) return '选择要限制的应用，最多 8 个。';
		if (r.scope === 'cats' && !r.cats.length) return '选择要限制的分类。';
		if (r.mode === 'low' && ![ speed.down, speed.up ].every(v => +v >= 0.1 && +v <= 2500)) return '限速请填 0.1 到 2500 之间的数字。';
		if (gbIn.trim() && !(+gbIn >= 0.01 && +gbIn <= 10000)) return '每天可用流量请填 0.01 到 10000 之间的数字，留空表示不设。';
		if (!r.allDay && (!r.start || !r.end)) return '填写开始和结束时间。';
		if (!r.allDay && r.start === r.end) return '开始和结束时间不能相同，整天限制请选「全天」。';
		if (!r.days.length) return '至少选择一天。';
		return '';
	}
	function sync() {
		r.down = Math.round(+speed.down * 1000) || 0;
		r.up = Math.round(+speed.up * 1000) || 0;
		r.quotaMb = Math.round(+gbIn * 1024) || 0;
		root.querySelectorAll('[data-if]').forEach(e => { const k = e.dataset.if; e.hidden = k === 'low' ? r.mode !== 'low' : k === 'pri' ? ![ 'vip', 'queue' ].includes(r.mode) : r.allDay; });
		$('#rnext').textContent = r.end && r.end <= r.start ? '次日' : '';
		const p = problem(), eff = { ...r, apps: r.scope === 'apps' ? r.apps : [], cats: r.scope === 'cats' ? r.cats : [] };
		$('#rsay').textContent = p || sentence(eff, devName(), appName);
		$('#rsay').classList.toggle('mut', !!p);
		$('#rsave').disabled = !!p || busy;
		return eff;
	}
	const run = f => {
		busy = true;
		root.inert = true;
		return f().then(() => ui.hideModal(), () => { busy = false; root.inert = false; sync(); });
	};

	root.innerHTML = form();
	sync();
	root.addEventListener('click', e => {
		const t = e.target.closest('button');
		if (!t || t.disabled)
			return;
		const D = t.dataset, flip = (a, v) => a.includes(v) ? a.filter(x => x !== v) : a.concat(v);
		if (D.set) {
			r[D.set] = D.set === 'allDay' ? D.v === 'true' : D.v === 'pri' ? (r.prio === 'vip' ? 'vip' : 'queue') : D.v;
			t.parentNode.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === t)));
			if (D.set === 'scope')
				$('#rscope').innerHTML = scope();
		}
		else if (D.app) {
			const id = +D.app;
			if (!r.apps.includes(id) && r.apps.length >= MAX_APPS)
				return ui.addTimeLimitedNotification(null, E('p', {}, [ '一条规则最多选 8 个应用，可以再加一条' ]), 3000, 'info');
			r.apps = flip(r.apps, id);
			t.setAttribute('aria-pressed', String(r.apps.includes(id)));
		}
		else if (D.cat) {
			r.cats = flip(r.cats, +D.cat);
			$('#rscope').innerHTML = scope();
			$(`[data-cat="${D.cat}"]`).focus();
		}
		else if (D.day) {
			r.days = flip(r.days, +D.day);
			t.setAttribute('aria-pressed', String(r.days.includes(+D.day)));
		}
		else if (D.do === 'cancel')
			return ui.hideModal();
		else if (D.do === 'del') {
			/* 第二次点才真的删 */
			if (sure)
				return run(() => opt.remove(opt.rule));
			sure = true;
			t.textContent = '确定删除？';
			return;
		}
		else if (D.do === 'save') {
			const eff = sync();
			return problem() ? undefined : run(() => opt.save({ ...eff, name: devName() }));
		}
		sync();
	});
	root.addEventListener('input', e => {
		const t = e.target;
		if (t.id === 'rdev') { r.mac = t.value; if (r.scope === 'apps') $('#rapps').innerHTML = appChips(); }
		else if (t.id === 'rq') { q = t.value; $('#rapps').innerHTML = appChips(); }
		else if (t.id === 'rdown') speed.down = t.value;
		else if (t.id === 'rup') speed.up = t.value;
		else if (t.id === 'rstart') r.start = t.value;
		else if (t.id === 'rend') r.end = t.value;
		else if (t.id === 'rquota') r.quota = +t.value;
		else if (t.id === 'rgb') gbIn = t.value;
		else if (t.id === 'rprio') { r.prio = t.value; r.mode = t.value === 'vip' ? 'vip' : 'queue'; }
		else if (t.id === 'rguard') r.guard = t.checked;
		sync();
	});
	ui.showModal(opt.rule ? '编辑规则' : '添加规则', [ root ], 'nc-modal');
}

/* 列表里的一行：左边打开编辑，右边直接启停 */
function row(r, live, kit, appName) {
	const [ c, s ] = state(r, live), lead = r.apps.length ? kit.appIcon(r.apps[0], appName(r.apps[0]), 'xl') : `<span class="ic" aria-hidden="true">${svg(r.mode === 'block' ? 'ban' : r.mode === 'low' ? 'slow' : r.foreign ? 'other' : r.mode === 'queue' && +r.prio > 5 ? 'back' : 'prio')}</span>`;
	return `<div class="li rule ${r.on ? '' : 'off'}"><button type="button" class="rb" data-rule="${esc(r.sid)}">${lead}<span class="gr"><b>${esc(title(r, appName))}</b><span class="mut sm">${esc(when(r))}</span><span class="sm rs ${c}">${c ? '<i class="dot"></i>' : ''}${esc(s)}</span></span></button><input type="checkbox" class="sw" role="switch" aria-label="启用：${esc(title(r, appName))}" data-toggle="${esc(r.sid)}" ${r.on ? 'checked' : ''}></div>`;
}

return baseclass.extend({ list, row, edit, put, title });
