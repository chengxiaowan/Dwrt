'use strict';
'require baseclass';
'require fs';
'require rpc';
'require uci';
'require ui';
'require dwrt.util as util';

/*
 * 设置里的下一级页面：流控参数、上网记录参数、应用识别、维护。
 * 字段名、范围和默认值与 ZTE SQM、行为审计两个原页面一致。
 */

const callStatus = rpc.declare({ object: 'zte.audit', method: 'status', expect: { '': {} } });
const callClear = rpc.declare({ object: 'zte.audit', method: 'clear', reject: true });

const { CATS, esc, n0, size, ago } = util;
const OAF_DB = '/etc/sqm-npu/oaf.db', STAGE = '/tmp/sqm-npu-oaf.db.upload', CUSTOM = '/etc/sqm-npu/custom_oaf.cfg';

const PAGES = [
	[ 'flow', '流控参数', '带宽分配、每台设备的上限、自动调节' ],
	[ 'audit', '上网记录参数', '记录哪些内容、保留多少条' ],
	[ 'oaf', '应用识别', '规则库和自己添加的应用' ],
	[ 'care', '维护', '运行状态，清空记录和统计' ]
];

/* ---------- 参数表 ---------- */
const eight = (min, max) => v => {
	const p = v.trim().split(/[\s,;]+/);
	return p.length === 8 && p.every(x => /^\d+$/.test(x) && +x >= min && +x <= max) ? '' : `要填 8 个 ${min} 到 ${max} 之间的整数，用空格分开`;
};
const isIp = v => /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(v) && v.split(/[./]/).slice(0, 4).every(x => +x <= 255) && +(v.split('/')[1] ?? 32) <= 32 || /^[0-9a-f:]*:[0-9a-f:]*(\/\d{1,3})?$/i.test(v) && +(v.split('/')[1] ?? 128) <= 128;
const ips = v => v.trim().split(/[\s,]+/).filter(Boolean).every(isIp) ? '' : '有地址写得不对，多个地址用空格分开';
const WEIGHTS = [ [ '245760 65536 65536 16384 16384 16384 4096 1536', '均衡（推荐）' ], [ '262143 131072 65536 16384 16384 8192 3072 1536', '游戏优先' ], [ '196608 65536 49152 32768 32768 24576 4096 1536', '直播影音优先' ], [ '16384 16384 16384 16384 16384 16384 16384 16384', '平均分配' ] ];
const autorate = v => v.autorate === '1', plcr = v => v.dl_pipe_mode === 'plcr', pon = v => v.pon_secsch_enable === '1';
const pair = d => v => {
	const c = n0(v[`pcq_${d}_cir_kbps`]), p = n0(v[`pcq_${d}_pir_kbps`]);
	return c && !p ? '填了保证带宽，就必须填最高带宽' : c > p ? '保证带宽不能高于最高带宽' : '';
};

const FLOW = [
	[ '带宽分配', '从高到低依次是：通话、游戏和会议、社交、直播和网页、影音、视频缓冲、云盘下载、BT', [
		{ k: 'wan_weights', t: '上传时各类流量的比重', d: '带宽跑满时，按比重分给不同类别', type: 'pick', opts: WEIGHTS, def: WEIGHTS[0][0], check: eight(1, 262143), norm: true },
		{ k: 'strict_mask', t: '绝对优先', d: '这些类别有数据就先发，不参与比重分配。选得越多，其他类别越可能被饿住', type: 'sel', opts: [ [ '0', '不设' ], [ '1', '通话' ], [ '3', '通话、游戏' ], [ '7', '通话、游戏、社交' ] ], def: '0' },
		{ k: 'q0_cap_percent', t: '通话最多占用', d: '防止异常流量冒充通话占满上传', type: 'num', unit: '%', min: 5, max: 80, def: '25' },
		{ k: 'ds_bulk_percent', t: '云盘和大文件下载最多占用', d: '下载繁忙时才限制，需先填写下行带宽', type: 'num', unit: '%', min: 20, max: 98, def: '85' },
		{ k: 'ds_bt_percent', t: 'BT 下载最多占用', d: '需先填写下行带宽', type: 'num', unit: '%', min: 10, max: 95, def: '65' },
		{ k: 'wan_q_caps_pct', t: '各类上传上限', d: '依次填 8 个百分比，0 表示不限，留空表示不设', type: 'text', def: '', ph: '不设', opt: true, check: eight(0, 100) }
	] ],
	[ '每台设备的带宽', '所有设备共用这组数值。只限制某一台，请到设备页设置', [
		{ k: 'pcq_down_pir_kbps', t: '下载最高', d: '每台设备最多能用多少', type: 'mbps', def: '0' },
		{ k: 'pcq_down_cir_kbps', t: '下载保证', d: '繁忙时每台设备至少能分到多少', type: 'mbps', def: '0', ph: '同最高', cross: pair('down') },
		{ k: 'pcq_up_pir_kbps', t: '上传最高', type: 'mbps', def: '0' },
		{ k: 'pcq_up_cir_kbps', t: '上传保证', type: 'mbps', def: '0', ph: '同最高', cross: pair('up') }
	] ],
	[ '自动调节带宽', '', [
		{ k: 'autorate', t: '延迟升高时自动降速', d: '适合网速不稳定的线路，需先填写上行和下行带宽', type: 'sw', def: '0' },
		{ k: 'autorate_min_pct', t: '最低降到', type: 'num', unit: '%', min: 15, max: 95, def: '35', when: autorate },
		{ k: 'autorate_max_pct', t: '最高升到', type: 'num', unit: '%', min: 80, max: 120, def: '105', when: autorate },
		{ k: 'autorate_inc_ms', t: '延迟增加不超过这个值时提速', type: 'num', unit: '毫秒', min: 1, max: 100, def: '5', when: autorate },
		{ k: 'autorate_dec_ms', t: '延迟增加超过这个值时降速', type: 'num', unit: '毫秒', min: 3, max: 250, def: '12', when: autorate, cross: v => n0(v.autorate_dec_ms) <= n0(v.autorate_inc_ms) ? '要大于提速的那个值' : '' },
		{ k: 'autorate_reflectors', t: '用来测延迟的地址', d: '多个地址用空格分开', type: 'text', def: '223.5.5.5 119.29.29.29 114.114.114.114', check: ips, when: autorate }
	] ],
	[ '优先级标记', '数据包可以自带优先级标记（DSCP），默认不采信，只按识别结果分类', [
		{ k: 'trust_dscp', t: '采信设备自带的标记', type: 'sel', opts: [ [ '0', '不采信（推荐）' ], [ '1', '只采信指定设备' ], [ '2', '全部采信' ] ], def: '0' },
		{ k: 'whitelist_ip', t: '指定设备的 IP', d: '多个地址用空格分开，可以写网段', type: 'list', def: '', ph: '例如 10.0.10.18', check: ips, opt: true, when: v => v.trust_dscp === '1' },
		{ k: 'wash_dscp_up', t: '清除上传数据的标记', type: 'sw', def: '0' },
		{ k: 'wash_dscp_down', t: '清除下载数据的标记', d: '避免外网带来的标记影响 Wi-Fi 排队', type: 'sw', def: '0' }
	] ],
	[ '硬件', '不确定时保持默认', [
		{ k: 'dl_pipe_mode', t: '下载限速方式', d: '推荐的方式不影响内网设备互传', type: 'sel', opts: [ [ 'plcr', '只限外网（推荐）' ], [ 'ssch', '兼容模式' ] ], def: 'plcr' },
		{ k: 'ecn_ce_mark', t: '快拥塞时先通知，再丢包', d: '支持 ECN 的设备会主动放慢，减少丢包', type: 'sw', def: '1', when: plcr },
		{ k: 'ecn_cir_pct', t: '开始通知的位置', d: '占下行带宽的百分比', type: 'num', unit: '%', min: 50, max: 100, def: '85', when: v => plcr(v) && v.ecn_ce_mark === '1' },
		{ k: 'enable_dns_sets', t: '用域名提前识别应用', d: '第一个数据包就能分好类', type: 'sw', def: '1' },
		{ k: 'pon_secsch_enable', t: '光口再排一次队', d: '只对光纤上联有效', type: 'sw', def: '0' },
		{ k: 'pon_sp_qmask', t: '光口绝对优先', type: 'sel', opts: [ [ '0x01', '通话' ], [ '0x03', '通话、游戏（推荐）' ], [ '0x07', '通话、游戏、社交' ] ], def: '0x03', when: pon },
		{ k: 'pon_wrr_weights', t: '光口各类比重', d: '依次填 8 个 0 到 127 的整数', type: 'text', def: '0 0 64 32 16 16 8 4', check: eight(0, 127), when: pon }
	] ],
	[ '每日流量', '', [
		{ k: 'history_flush_min', t: '写入闪存的间隔', d: '越长越省闪存，意外断电时最多丢失这段时间的统计', type: 'sel', opts: [ [ '60', '1 小时' ], [ '180', '3 小时' ], [ '360', '6 小时（推荐）' ], [ '720', '12 小时' ], [ '1440', '24 小时' ], [ '0', '只在午夜和关机时' ] ], def: '360' }
	] ]
];
const AUDIT = [
	[ '记录内容', '', [
		{ k: 'log_dns', t: '域名查询', d: '记录设备查询过的域名', type: 'sw', def: '1' },
		{ k: 'quic_decrypt', t: '识别 QUIC 连接的域名', d: '抖音、YouTube 等常用 QUIC。关闭后这部分只能看到 IP', type: 'sw', def: '1' },
		{ k: 'log_l4', t: '没有域名的连接', d: '只记录 IP 和端口。开启后记录会多很多，旧记录更快被挤掉', type: 'sw', def: '0' }
	] ],
	[ '保存', '', [
		{ k: 'max_records', t: '最多保留', d: '占用内存，满了以后最旧的先删', type: 'num', unit: '条', min: 128, max: 4096, def: '2048' },
		{ k: 'dedup_window_sec', t: '合并重复访问', d: '这段时间内访问同一个地址只记一条，0 表示不合并', type: 'num', unit: '秒', min: 0, max: 120, def: '10' },
		{ k: 'persist', t: '重启后保留记录', d: '定时写入闪存，只保留最近的一部分', type: 'sw', def: '0' },
		{ k: 'persist_interval_sec', t: '写入间隔', type: 'num', unit: '秒', min: 60, max: 86400, def: '300', when: v => v.persist === '1' }
	] ],
	[ '性能', '', [
		{ k: 'quic_budget_pps', t: 'QUIC 识别速度上限', d: '超过后暂时不识别，避免占用太多 CPU', type: 'num', unit: '个/秒', min: 100, max: 20000, def: '2000', when: v => v.quic_decrypt === '1' }
	] ]
];
const FORMS = { flow: [ FLOW, 'sqm-npu', 'wan' ], audit: [ AUDIT, 'zte_audit', 'global' ] };
const drafts = {};

function stored([ groups, conf, sec ]) {
	const v = {};
	for (const f of groups.flatMap(g => g[2])) {
		const raw = uci.get(conf, sec, f.k);
		let x = Array.isArray(raw) ? raw.join(' ') : raw == null ? f.def : String(raw);
		if (f.type === 'sw') x = [ '1', 'on', 'yes', 'true' ].includes(x) ? '1' : '0';
		if (f.norm) x = x.trim().split(/[\s,]+/).join(' ');
		v[f.k] = x;
	}
	return v;
}

/* 参数页。env: save(改动, 配置名, 节名) */
function form(sub, env) {
	const def = FORMS[sub], [ groups, conf, sec ] = def, fields = groups.flatMap(g => g[2]);
	let base = stored(def);
	const v = drafts[sub] ??= { ...base }, custom = new Set();
	const el = E('div', {}), $ = s => el.querySelector(s);
	const shown = (f, x) => f.type === 'mbps' ? (n0(x) ? String(n0(x) / 1000) : '') : x;
	const problem = f => {
		if (f.when && !f.when(v)) return '';
		const x = String(v[f.k]);
		if (f.type === 'num' && !(/^\d+$/.test(x) && +x >= f.min && +x <= f.max)) return `请填 ${f.min} 到 ${f.max} 之间的整数`;
		if (f.type === 'mbps' && !(+x >= 0 && +x <= 1e7)) return '请填 0 到 10000 之间的数字';
		if (f.check && !(f.opt && !x.trim())) { const m = f.check(x); if (m) return m; }
		return f.cross?.(v) ?? '';
	};
	const input = f => {
		const x = v[f.k], id = `a-${f.k}`;
		if (f.type === 'sw')
			return `<input type="checkbox" class="sw" role="switch" id="${id}" data-f="${f.k}" ${x === '1' ? 'checked' : ''}>`;
		if (f.type === 'sel' || f.type === 'pick') {
			const own = f.type === 'pick' && (custom.has(f.k) || !f.opts.some(o => o[0] === x));
			const o = f.type === 'pick' ? f.opts.concat([ [ '*', '自己填写' ] ]) : f.opts.some(o => o[0] === x) ? f.opts : f.opts.concat([ [ x, `当前值：${x}` ] ]);
			return `<span class="stk"><select class="cbi-input-select" id="${id}" data-f="${f.k}">${o.map(([ a, t ]) => `<option value="${esc(a)}" ${(own ? '*' : x) === a ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>${own ? `<input type="text" class="cbi-input-text wide" data-f="${f.k}" data-own value="${esc(x)}" aria-label="${esc(f.t)}，8 个数字">` : ''}</span>`;
		}
		if (f.type === 'text' || f.type === 'list')
			return `<input type="text" class="cbi-input-text wide" id="${id}" data-f="${f.k}" value="${esc(x)}" placeholder="${esc(f.ph ?? '')}">`;
		return `<span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="${id}" data-f="${f.k}" value="${esc(shown(f, x))}" placeholder="${esc(f.ph ?? '不限')}"><span class="mut">${f.unit ?? 'Mbps'}</span></span>`;
	};
	const dirty = () => fields.filter(f => v[f.k] !== base[f.k]);

	function paint() {
		el.innerHTML = groups.map(([ t, d, fs ]) => `<section><div class="sh"><h3>${t}</h3></div><div class="cbi-section">${fs.filter(f => !f.when || f.when(v)).map(f => `<div class="set ${/text|list|sel|pick/.test(f.type) ? 'w' : ''}"><label for="a-${f.k}"><b>${f.t}</b>${f.d ? `<div class="mut sm">${f.d}</div>` : ''}<div class="err sm" data-e="${f.k}"></div></label>${input(f)}</div>`).join('')}</div>${d ? `<p class="mut sm hint">${d}</p>` : ''}</section>`).join('') +
			'<div class="cbi-page-actions"><button type="button" class="link" data-a="def">恢复默认值</button><i class="sp"></i><span class="mut sm" id="ad"></span><button type="button" class="btn cbi-button cbi-button-reset" data-a="reset">复位</button><button type="button" class="btn cbi-button cbi-button-apply" data-a="save">保存并应用</button></div>';
		sync();
	}
	function sync() {
		let bad = false;
		for (const f of fields) {
			const e = el.querySelector(`[data-e="${f.k}"]`), m = problem(f);
			bad ||= !!m;
			if (e) e.textContent = m;
		}
		const n = dirty().length;
		$('#ad').textContent = n ? `有 ${n} 项未保存` : '';
		$('[data-a=save]').disabled = bad || !n;
		$('[data-a=reset]').disabled = !n;
	}
	el.addEventListener('input', e => {
		const t = e.target, f = fields.find(x => x.k === t.dataset.f);
		if (!f) return;
		e.stopPropagation();
		if (f.type === 'sw') v[f.k] = t.checked ? '1' : '0';
		else if (f.type === 'mbps') v[f.k] = t.value.trim() === '' ? '0' : String(Math.round(+t.value * 1000));
		else if (f.type === 'pick' && !('own' in t.dataset)) {
			if (t.value === '*') custom.add(f.k);
			else { custom.delete(f.k); v[f.k] = t.value; }
		}
		else v[f.k] = f.type === 'num' ? t.value.trim() : t.value;
		if (/sw|sel|pick/.test(f.type) && !('own' in t.dataset)) {
			paint();
			$(`#a-${f.k}`)?.focus();
		}
		else sync();
	});
	el.addEventListener('click', e => {
		const a = e.target.closest('[data-a]');
		if (!a || a.disabled) return;
		e.stopPropagation();
		if (a.dataset.a === 'save') {
			const ch = {};
			for (const f of dirty())
				if (!f.when || f.when(v)) {
					const x = String(v[f.k]).trim();
					ch[f.k] = f.type === 'list' ? x.split(/[\s,]+/).filter(Boolean) : x;
				}
			el.inert = true;
			return env.save(ch, conf, sec).then(() => { delete drafts[sub]; env.redraw(); }, () => { el.inert = false; });
		}
		custom.clear();
		if (a.dataset.a === 'def') {
			for (const f of fields) v[f.k] = f.def;
			paint();
			env.okay('已填入默认值，保存后生效');
		}
		else { Object.assign(v, base); paint(); }
	});
	paint();
	return el;
}

/* ---------- 应用识别 ---------- */
/* 分类在规则文件里的写法，和它默认进入的队列 */
const CLASS = { 1: [ '游戏对战', '@game' ], 2: [ '实时通话', '@q0' ], 3: [ '直播互动', '@q3' ], 4: [ '影音流媒', '@q4' ], 5: [ '社交通讯', '@q2' ], 6: [ '网页资讯', '@q3' ], 7: [ '办公协作', '@q1' ], 8: [ '云盘同步', '@bulk' ], 9: [ '高速下载', '@bulk' ], 10: [ '代理隧道', '@q3' ], 11: [ 'P2P雷区', '@bt' ] };
const LINE = /^\s*(\d+)\s+([^·:#\s]+)·([^:]+):\[;;;([^;\]]+);;\]\s*(@\w+)?\s*$/;
const parse = t => t.split('\n').map((l, i) => {
	const m = l.match(LINE), cat = m && Object.keys(CLASS).find(c => CLASS[c][0] === m[2]);
	return cat ? { i, id: +m[1], cat: +cat, name: m[3].trim(), hosts: m[4].split(',').map(x => x.trim()) } : null;
}).filter(Boolean);

function oaf(env) {
	const el = E('div', {}), $ = s => el.querySelector(s);
	let text = null, saved = '', db = null, name = '', hosts = '', cat = '4', raw = false;
	const on = k => uci.get('sqm-npu', 'wan', k) !== '0';
	const others = () => text.split('\n').filter(l => l.trim() && !/^\s*#/.test(l) && !LINE.test(l)).length;

	function paint() {
		if (text == null) { el.innerHTML = '<div class="cbi-section"><div class="empty">正在读取…</div></div>'; return; }
		const mine = parse(text), n = env.apps(), rest = others();
		el.innerHTML = `<section><div class="sh"><h3>规则库</h3></div><div class="cbi-section">
<div class="li kv"><label for="o-db">使用规则库</label><input type="checkbox" class="sw v" role="switch" id="o-db" data-o="enable_oaf_db" ${on('enable_oaf_db') ? 'checked' : ''}></div>
<div class="li kv"><span>能识别的应用</span><span class="num mut v">${n} 个</span></div>
<div class="li kv"><span>规则库文件</span><span class="num mut v">${db ? `${size(db.size)}，${ago(Math.max(0, Date.now() / 1000 - db.mtime))}更新` : '还没有安装'}</span></div>
<div class="li kv"><button type="button" class="link" data-a="up">${db ? '更换规则库' : '上传规则库'}</button></div>
<div class="li kv"><button type="button" class="link" data-a="again">重新识别现有连接</button></div></div><p class="mut sm hint">规则库是编译好的 oaf.db 文件。应用被认错时，可以重新识别现有连接。</p></section>
<section><div class="sh"><h3>自己添加的应用</h3><span class="mut sm">优先于规则库</span></div><div class="cbi-section">
<div class="li kv"><label for="o-cu">使用自己添加的应用</label><input type="checkbox" class="sw v" role="switch" id="o-cu" data-o="enable_custom_oaf" ${on('enable_custom_oaf') ? 'checked' : ''}></div>
${mine.map(a => `<div class="li"><span class="gr"><b>${esc(a.name)}</b><span class="mut sm t">${CATS[a.cat]} · ${esc(a.hosts.join('、'))}</span></span><button type="button" class="link bad" data-rm="${a.i}" aria-label="删除 ${esc(a.name)}">删除</button></div>`).join('')}
${rest ? `<div class="li kv"><span class="mut">另有 ${rest} 条用其他写法的规则，见下方文本</span></div>` : ''}</div></section>
<section><div class="sh"><h3>添加应用</h3></div><div class="cbi-section">
<div class="li kv"><label for="o-n">名称</label><input type="text" class="cbi-input-text v" id="o-n" maxlength="16" placeholder="例如 家庭影院" value="${esc(name)}"></div>
<div class="li kv"><label for="o-h">域名</label><input type="text" class="cbi-input-text v wide" id="o-h" placeholder="例如 example.com" value="${esc(hosts)}"></div>
<div class="li kv"><label for="o-c">分类</label><select class="cbi-input-select" id="o-c">${Object.keys(CLASS).map(c => `<option value="${c}" ${c === cat ? 'selected' : ''}>${CATS[c]}</option>`).join('')}</select></div>
<div class="li kv end"><span class="mut sm" id="o-m">多个域名用空格分开，子域名会自动包含</span><button type="button" class="btn cbi-button cbi-button-positive important" data-a="add">添加</button></div></div></section>
<details ${raw ? 'open' : ''}><summary>用文本编辑全部规则</summary><textarea class="cbi-input-textarea" id="o-t" rows="14" spellcheck="false" aria-label="规则文本">${esc(text)}</textarea><div class="cbi-page-actions"><button type="button" class="btn cbi-button cbi-button-apply" data-a="text">保存文本</button></div></details>`;
	}
	const load = () => Promise.all([ L.resolveDefault(fs.read(CUSTOM), ''), L.resolveDefault(fs.stat(OAF_DB), null) ]).then(([ t, s ]) => { text = saved = t ?? ''; db = s; paint(); });
	function write(t, done) {
		t = t.replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
		el.inert = true;
		return fs.write(CUSTOM, t).then(() => env.ctl([ 'oaf-reload' ])).then(() => { env.okay(done); return env.reloadApps(); })
			.then(() => true, e => { env.fail(e); return false; }).then(ok => { el.inert = false; return ok ? load() : undefined; });
	}
	el.addEventListener('input', e => {
		const t = e.target;
		e.stopPropagation();
		if (t.dataset.o) {
			el.inert = true;
			env.save({ [t.dataset.o]: t.checked ? '1' : '0' }, 'sqm-npu', 'wan').then(env.reloadApps).catch(() => {}).then(() => { el.inert = false; paint(); });
		}
		else if (t.id === 'o-n') name = t.value;
		else if (t.id === 'o-h') hosts = t.value;
		else if (t.id === 'o-c') cat = t.value;
		else if (t.id === 'o-t') text = t.value;
	});
	el.addEventListener('toggle', e => { if (e.target.isConnected) raw = e.target.open; }, true);
	el.addEventListener('click', e => {
		const b = e.target.closest('[data-a],[data-rm]');
		if (!b) return;
		e.stopPropagation();
		const a = b.dataset.a, say = m => { $('#o-m').textContent = m; $('#o-m').className = 'err sm'; };
		if (b.dataset.rm != null) {
			if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = '确定删除？'; return; }
			return write(saved.split('\n').filter((_, i) => i !== +b.dataset.rm).join('\n'), '已删除');
		}
		if (a === 'text') return write(text, '规则已保存');
		if (a === 'again') return env.ctl([ 'unlearn', 'all' ]).then(() => env.okay('已清除识别结果，新的数据会重新识别'), env.fail);
		if (a === 'up')
			return ui.uploadFile(STAGE, b).then(() => env.ctl([ 'oaf-install', STAGE ])).then(() => on('enable_oaf_db') ? null : env.save({ enable_oaf_db: '1' }, 'sqm-npu', 'wan'))
				.then(() => { env.okay('规则库已更换'); return env.reloadApps(); }).then(load).catch(x => { if (x && !/cancel/i.test(x.message ?? x)) env.fail(x); });
		if (a === 'add') {
			const nm = name.trim(), hs = [ ...new Set(hosts.toLowerCase().split(/[\s,，、]+/).map(h => h.replace(/^https?:\/\//, '').replace(/[/:].*$/, '').replace(/^\*?\./, '')).filter(Boolean)) ];
			if (!nm || /[·:：;；[\]#/|]/.test(nm)) return say(nm ? '名称里不能有标点符号' : '先填写名称');
			if (!hs.length) return say('先填写域名');
			const wrong = hs.find(h => h.length > 62 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h));
			if (wrong) return say(`域名写得不对：${wrong}`);
			if (hs.join(',').length > 240) return say('域名太多，请分成两个应用');
			/* 固定编号，管控规则才不会因为行序变化指到别的应用 */
			const used = new Set([ ...env.appIds(), ...saved.split('\n').map(l => +(l.match(/^\s*(\d+)\s/)?.[1] ?? 0)) ]);
			let id = 40001;
			while (used.has(id)) id++;
			const line = `${id} ${CLASS[cat][0]}·${nm}:[;;;${hs.join(',')};;] ${CLASS[cat][1]}`;
			return write(`${saved.replace(/\n*$/, '\n')}${line}\n`, `已添加「${nm}」`).then(() => { if (saved.includes(line)) { name = hosts = ''; paint(); } });
		}
	});
	paint();
	load();
	return el;
}

/* ---------- 维护 ---------- */
function care(env) {
	const el = E('div', {});
	let st = null, keep = '30';
	const kv = (t, v) => `<div class="li kv"><span>${t}</span><span class="num mut v">${v}</span></div>`;
	const act = (id, t, d) => `<div class="li act"><span class="gr"><b>${t}</b><span class="mut sm t">${d}</span></span><button type="button" class="btn cbi-button" data-a="${id}">${id === 'flush' ? '写入' : '清空'}</button></div>`;
	function paint() {
		const c = n => n0(n).toLocaleString(), h = env.history();
		el.innerHTML = `<section><div class="sh"><h3>运行状态</h3></div><div class="cbi-section">${!st ? '<div class="empty">正在读取…</div>' : st.running ? kv('上网记录', st.enabled ? '正在记录' : '已关闭') + kv('已保存', `${c(st.stored_records)} / ${c(st.max_records)} 条`) + kv('记录到的设备', `${c(st.active_clients)} 台`) + kv('累计识别', `${c(st.total_events)} 次`) + kv('因繁忙漏记', `${c(n0(st.dropped_ring) + n0(st.quic_budget_skips))} 次`) : kv('上网记录', '没有运行')}${h ? kv('每日流量', `${n0(h.days_count)} 天，${size(n0(h.storage_bytes))}`) : ''}</div></section>
<section><div class="sh"><h3>清理</h3></div><div class="cbi-section">${act('logs', '上网记录', '全部设备的访问记录')}
<div class="li act"><span class="gr"><b>每日流量</b><span class="mut sm t">应用和设备的历史流量</span></span><select class="cbi-input-select" id="k-keep" aria-label="清理范围">${[ [ '0', '全部' ], [ '7', '7 天以前' ], [ '30', '30 天以前' ] ].map(([ v, t ]) => `<option value="${v}" ${v === keep ? 'selected' : ''}>${t}</option>`).join('')}</select><button type="button" class="btn cbi-button" data-a="hist">清空</button></div>
${act('stats', '流控计数', '排队和丢包计数，不影响流量统计')}</div><p class="mut sm hint">清空后不能恢复。</p></section>
<section><div class="sh"><h3>其他</h3></div><div class="cbi-section">${act('flush', '立即保存每日流量', '断电前可以手动写入闪存')}
<a class="li kv" href="${L.url('admin/network/zte-sqm')}"><span>原来的 ZTE 智能 SQM 页面</span><i class="go v"></i></a><a class="li kv" href="${L.url('admin/services/zte-audit')}"><span>原来的行为审计页面</span><i class="go v"></i></a></div></section>`;
	}
	const load = () => L.resolveDefault(callStatus(), {}).then(s => { st = s ?? {}; paint(); });
	const DO = {
		logs: () => callClear().then(() => '上网记录已清空'),
		hist: () => env.ctl(keep === '0' ? [ 'hist-clear', 'all' ] : [ 'hist-clear', 'before', env.day(-keep) ]).then(() => '每日流量已清理'),
		stats: () => env.ctl([ 'reset-stats' ]).then(() => '流控计数已清零'),
		flush: () => env.ctl([ 'hist-flush', '--force' ]).then(() => '每日流量已写入闪存')
	};
	el.addEventListener('input', e => { if (e.target.id === 'k-keep') keep = e.target.value; });
	el.addEventListener('click', e => {
		const b = e.target.closest('[data-a]');
		if (!b) return;
		e.stopPropagation();
		if (b.dataset.a !== 'flush' && !b.dataset.sure) {
			b.dataset.sure = 1;
			b.textContent = '确定清空？';
			b.classList.add('cbi-button-remove');
			return;
		}
		el.inert = true;
		DO[b.dataset.a]().then(env.okay, env.fail).then(env.refresh).then(load).then(() => { el.inert = false; });
	});
	paint();
	load();
	return el;
}

return baseclass.extend({ PAGES, page: (sub, env) => sub === 'oaf' ? oaf(env) : sub === 'care' ? care(env) : form(sub, env) });
