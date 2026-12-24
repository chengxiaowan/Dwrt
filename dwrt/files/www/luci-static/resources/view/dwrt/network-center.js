'use strict';
'require view';
'require rpc';
'require fs';
'require uci';
'require ui';
'require poll';
'require dwrt.util as util';

/*
 * 网络中心：把 ZTE SQM 与行为审计的常用功能合到一页。
 * 只调用两者已有的接口，不修改上游页面。
 */

const callRecords = rpc.declare({ object: 'zte.audit', method: 'list', params: [ 'limit', 'offset', 'mac', 'q' ], expect: { '': {} } });
const callCommit = rpc.declare({ object: 'uci', method: 'commit', params: [ 'config' ], reject: true });

const { CTL, PERIOD, CATS, TYPES, esc, n0, pad, split, rt, size, ago } = util;
const PAGE = 100;

const TABS = [ [ 'home', '总览' ], [ 'devs', '设备' ], [ 'apps', '应用' ], [ 'logs', '上网记录' ], [ 'conf', '设置' ] ];
const limText = l => [ l.down ? `下行 ${l.down / 1000}` : '', l.up ? `上行 ${l.up / 1000}` : '' ].filter(Boolean).join(' / ') + ' Mbps';
const fail = e => ui.addNotification(null, E('p', {}, [ `操作失败：${e?.message ?? e}` ]), 'danger');
const okay = m => ui.addTimeLimitedNotification(null, E('p', {}, [ m ]), 3000, 'info');
const ymd = (base, off) => {
	const [ y, m, d ] = base.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d + off));
	return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};

function ctl(args) {
	return fs.exec(CTL, args).then(r => {
		if (r.code !== 0)
			throw new Error((r.stderr || r.stdout || '').trim() || `退出码 ${r.code}`);
	});
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load() {
		return Promise.all([
			util.load(),
			L.resolveDefault(uci.load('zte_audit'))
		]);
	},

	render(data) {
		const S = { tab: 'home', dev: '', q: '', sort: 'rate', open: -1, lq: '', ld: '', lc: '', range: 'today', dirty: false, busy: false };
		const { icon, catName, appLabel, appIcon, appTag, catOf, categories } = util.kit(data[0]);
		const live = util.live(), hist = live.hist;
		let conns = {}, devices = [], snap = {}, ranged = null, records = [], recTotal = 0, recSeq = 0, detailRecs = null, error = '';

		const root = util.root();
		const $ = s => root.querySelector(s);
		const chart = util.plot(() => $('#chart'), hist);

		/* ---------- 数据 ---------- */
		const refresh = () => live.refresh().then(() => { ({ devices, snap, conns, error } = live); });

		function loadRecords(more) {
			const seq = ++recSeq;
			return callRecords(PAGE, more ? records.length : 0, S.ld, S.lq.trim()).then(r => {
				if (seq !== recSeq)
					return;
				records = (more ? records : []).concat(r.records ?? []);
				recTotal = n0(r.total_matched);
				if (S.tab === 'logs')
					$('#ll').innerHTML = logRows();
			}).catch(fail);
		}

		function loadRange() {
			ranged = null;
			if (S.range === 'today')
				return Promise.resolve();
			const today = snap.history?.today;
			if (!today)
				return Promise.resolve();
			const want = S.range;
			return fs.exec_direct(CTL, [ 'mac-snap', ymd(today, want === 'week' ? -6 : -29), today ], 'json').then(r => {
				if (S.range === want) { ranged = r; if (S.tab === 'apps') draw(); }
			}).catch(fail);
		}

		/* ---------- 片段 ---------- */
		const empty = t => `<div class="empty">${esc(t)}</div>`;

		const nowRate = () => {
			const h = hist[hist.length - 1] ?? [ 0, 0 ], [ d, du ] = split(h[0]), [ u, uu ] = split(h[1]);
			return `<div class="rate"><span class="mut"><i class="key"></i>下载</span><b>${d}<small>${du}</small></b></div>` +
				`<div class="rate u"><span class="mut"><i class="key u"></i>上传</span><b>${u}<small>${uu}</small></b></div>`;
		};
		const facts = () => {
			const hw = n0(conns.hw_zcam) + n0(conns.hw_ddr), day = devices.reduce((a, d) => a + d.day + d.dayUp, 0);
			return [ [ '在线设备', `${devices.filter(d => d.on).length} 台` ], [ '连接数', n0(conns.total).toLocaleString() ], [ '硬件加速', `${hw.toLocaleString()} 条` ], [ '今日流量', size(day) ] ]
				.map(f => `<div><span class="mut sm">${f[0]}</span><b>${f[1]}</b></div>`).join('');
		};
		const top = () => {
			const l = devices.filter(d => d.down + d.up >= 1).sort((a, b) => b.down + b.up - a.down - a.up).slice(0, 5);
			if (!l.length)
				return empty(!live.warm ? '正在测量…' : '现在没有设备在大量用网');
			const m = l[0].down + l[0].up;
			return l.map(d => `<div class="row mini go" tabindex="0" role="button" data-dev="${esc(d.mac)}">${icon(d)}<div><div class="nm">${esc(d.name)}</div><div class="mut sm">${appTag(d.top)}</div></div><div class="bar" style="width:${(d.down + d.up) / m * 100}%"></div><div class="r num">${rt(d.down + d.up)}</div></div>`).join('');
		};
		const catsMini = () => {
			const l = categories(snap).slice(0, 6);
			return l.length ? l.map(c => `<div class="row" style="grid-template-columns:5em minmax(0,1fr) 76px"><span>${catName(c.id)}</span><div class="bar" style="width:${c.b / l[0].b * 100}%"></div><span class="r num">${size(c.b)}</span></div>`).join('') : empty('今天还没有数据');
		};
		const catsFull = () => {
			const src = S.range === 'today' ? snap : ranged;
			if (!src)
				return empty('正在读取…');
			const l = categories(src);
			return l.length ? l.map(c => `<div class="row cat go ${S.open === c.id ? 'open' : ''}" tabindex="0" role="button" aria-expanded="${S.open === c.id}" data-cat="${c.id}"><div class="nm">${catName(c.id)}<div class="stack3">${c.apps.filter(a => a.app_id).slice(0, 4).map(a => appIcon(a.app_id, appLabel(a))).join('')}</div></div><div class="c-bar"><div class="bar" style="width:${c.b / l[0].b * 100}%"></div></div><div class="r num">${size(c.b)}</div><div class="r num mut sm c-t">${c.id ? `${c.apps.length} 个应用` : ''}</div><span class="chev">›</span></div>` +
				(S.open === c.id ? `<div class="sub">${c.apps.map(a => `<div>${appTag(a, 'lg')}<span class="mut sm">${esc(Object.entries(a.by).sort((x, y) => y[1] - x[1]).slice(0, 3).map(x => x[0]).join('、'))}</span><span class="num">${size(a.b)}</span></div>`).join('')}</div>` : '')).join('') : empty('这段时间没有数据');
		};
		const devRows = () => {
			const q = S.q.trim().toLowerCase();
			const l = devices.filter(d => `${d.name} ${d.ip} ${d.mac}`.toLowerCase().includes(q)).sort((a, b) => b.on - a.on ||
				(S.sort === 'name' ? a.name.localeCompare(b.name, 'zh') : S.sort === 'day' ? b.day + b.dayUp - a.day - a.dayUp : (b.down + b.up - a.down - a.up) || (b.day - a.day)));
			return l.length ? l.map(d => `<div class="row dev go ${d.on ? '' : 'off'}" tabindex="0" role="button" data-dev="${esc(d.mac)}">${icon(d)}<div><div class="nm">${esc(d.name)}</div><div class="mut sm num">${esc(d.ip)}</div></div><div class="c-app">${d.on ? appTag(d.top) : `<span class="mut">${ago(d.idle)}用过网</span>`}${d.lim ? ` <span class="tag">限速 ${limText(d.lim)}</span>` : ''}</div><div class="r num">${d.on ? `↓ ${rt(d.down)}` : '<span class="mut">离线</span>'}</div><div class="r num c-up">${d.on ? `↑ ${rt(d.up)}` : ''}</div><div class="r num mut sm c-day">今日 ${size(d.day + d.dayUp)}</div><span class="chev">›</span></div>`).join('') : empty('没有匹配的设备');
		};
		const recRow = x => {
			/* 按路由器的时区显示，与用网时段一致 */
			const t = new Date((n0(x.ts) + n0(snap.tz_offset_min) * 60) * 1000), old = Date.now() / 1000 - n0(x.ts) > 86400, name = appLabel(x), dev = devices.find(d => d.mac === String(x.mac).toLowerCase());
			return `<div class="row log"><span class="num mut" title="${t.toISOString().slice(0, 19).replace('T', ' ')}">${old ? `${t.getUTCMonth() + 1}/${t.getUTCDate()}` : `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`}</span><span class="c-dev">${esc(dev?.name ?? (x.hostname || x.lan_ip || x.mac))}</span><span class="c-host nm an" title="${esc(n0(x.app_id) ? name : '')}">${appIcon(x.app_id, name)}<span class="t">${esc(x.host || x.peer_ip)}</span></span><span class="c-cat"><span class="tag">${/BLOCK|DROP|DENY/i.test(x.action) ? '已拦截' : catName(catOf(x))}</span></span><span class="r num mut c-n">${n0(x.hits)} 次</span></div>`;
		};
		function logRows() {
			const l = records.filter(x => S.lc === '' || catOf(x) === +S.lc);
			return (l.length ? l.map(recRow).join('') : empty(records.length ? '这一页没有该分类的记录' : '没有匹配的记录')) +
				(records.length < recTotal ? `<div class="more"><button type="button" class="btn cbi-button" data-act="more">加载更多（已显示 ${records.length} / ${recTotal}）</button></div>` : '');
		}

		function detail(d) {
			const chips = k => {
				const cur = d.lim?.[k] ?? 0, set = k === 'down' ? [ 10, 50, 100, 300 ] : [ 5, 10, 20, 50 ];
				if (cur && !set.includes(cur / 1000))
					set.push(cur / 1000);
				return [ 0, ...set.sort((a, b) => a - b) ].map(v => `<button type="button" class="chip" data-lim="${k}" data-v="${v}" aria-pressed="${cur === v * 1000}" ${S.busy ? 'disabled' : ''}>${v ? `${v} Mbps` : '不限'}</button>`).join('');
			};
			const max = Math.max(1, ...d.slots.map(n0)), used = d.apps.filter(a => n0(a.bytes) >= 1024);
			return `<button type="button" class="link" data-act="back" style="margin-bottom:12px">‹ 返回设备列表</button>
<div class="cbi-section"><div class="hd" style="margin-bottom:4px"><div style="display:flex;gap:14px;align-items:center">${icon(d)}<div><h3>${esc(d.name)}</h3><div class="mut sm num">${esc(d.ip)} · ${d.on ? '在线' : `离线，${ago(d.idle)}用过网`}</div></div></div><select class="cbi-input-select" id="dt" aria-label="设备类型">${Object.entries(TYPES).map(([ k, t ]) => `<option value="${k}" ${d.type === k ? 'selected' : ''}>${t[0]}</option>`).join('')}</select></div>
<div class="facts"><div><span class="mut sm">当前下载</span><b id="dd">${rt(d.down)}</b></div><div><span class="mut sm">当前上传</span><b id="du">${rt(d.up)}</b></div><div><span class="mut sm">今日下载</span><b id="dn">${size(d.day)}</b></div><div><span class="mut sm">今日上传</span><b id="dm">${size(d.dayUp)}</b></div></div></div>
<div class="two"><div class="cbi-section"><div class="hd"><h3>限速</h3><span class="mut sm">点一下立即生效</span></div><div class="lim"><span>下载</span><div class="chips">${chips('down')}</div></div><div class="lim" style="margin:0"><span>上传</span><div class="chips">${chips('up')}</div></div></div>
<div class="cbi-section"><div class="hd"><h3>今天的用网时段</h3></div><div class="hours">${Array.from({ length: 48 }, (_, i) => { const b = n0(d.slots[i]); return `<i class="${b ? '' : 'z'}" style="height:${b / max * 100}%" title="${pad(i >> 1)}:${i % 2 ? '30' : '00'} 起半小时：${b ? size(b) : '没有流量'}"></i>`; }).join('')}</div><div class="axis mut sm num"><span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div></div></div>
<div class="cbi-section"><div class="hd"><h3>今天用过的应用</h3></div><div class="tiles">${used.map(a => `<div>${appIcon(a.app_id, appLabel(a), 'xl')}<div><div class="nm" title="${esc(appLabel(a))}">${esc(appLabel(a))}</div><div class="mut sm num">${size(n0(a.bytes))}</div></div></div>`).join('') || '<div class="mut">今天还没有流量</div>'}</div></div>
<div class="cbi-section"><div class="hd"><h3>最近访问</h3><button type="button" class="link" data-logs="${esc(d.mac)}">在上网记录中查看</button></div><div id="dr">${detailRecs ? (detailRecs.map(recRow).join('') || empty('最近没有记录')) : empty('正在读取…')}</div></div>`;
		}

		/* ---------- 设置 ---------- */
		const sg = k => uci.get('sqm-npu', 'wan', k), ag = k => uci.get('zte_audit', 'global', k);
		const readCfg = () => ({ sqm: sg('enabled') === '1', down: n0(sg('download')) / 1000 || '', up: n0(sg('upload')) / 1000 || '', mode: sg('profile') || 'smart', bt: sg('ds_bt_mode') || 'auto', audit: ag('enabled') === '1', hist: sg('history_enabled') !== '0', days: sg('history_retain_days') || '30' });
		let cfg = readCfg();
		function conf() {
			const c = cfg, sw = (k, t, d) => `<div class="set"><label for="c-${k}"><b>${t}</b><div class="mut sm">${d}</div></label><input type="checkbox" class="sw" role="switch" id="c-${k}" data-cfg="${k}" ${c[k] ? 'checked' : ''}></div>`;
			const sel = (k, t, d, o) => `<div class="set w"><label for="c-${k}"><b>${t}</b><div class="mut sm">${d}</div></label><select class="cbi-input-select" id="c-${k}" data-cfg="${k}">${(o.some(x => x[0] === String(c[k])) ? o : o.concat([ [ String(c[k]), `当前值：${c[k]}` ] ])).map(x => `<option value="${esc(x[0])}" ${String(c[k]) === x[0] ? 'selected' : ''}>${esc(x[1])}</option>`).join('')}</select></div>`;
			const num = (k, t, d) => `<div class="set"><label for="c-${k}"><b>${t}</b><div class="mut sm">${d}</div></label><span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="c-${k}" data-cfg="${k}" value="${esc(c[k])}" placeholder="不限"><span class="mut">Mbps</span></span></div>`;
			return `<div class="cbi-section"><div class="hd"><h3>智能流控</h3><a class="link" href="${L.url('admin/network/zte-sqm')}">高级参数</a></div>${sw('sqm', '启用流控', '跑满带宽时，优先保证游戏、通话和网页。关闭后，设备和应用的流量统计也会停止')}${num('down', '下行带宽', '填测速结果的 95% 左右')}${num('up', '上行带宽', '填测速结果的 95% 左右')}${sel('mode', '优先模式', '决定哪类流量先走', [ [ 'smart', '智能（推荐）' ], [ 'balanced', '平均分配' ] ])}${sel('bt', 'BT 下载', '避免 BT 占满带宽，需先填写下行带宽', [ [ 'auto', '繁忙时压低（推荐）' ], [ 'police', '始终限制' ], [ 'off', '不处理' ] ])}</div>
<div class="cbi-section"><div class="hd"><h3>行为审计</h3><a class="link" href="${L.url('admin/services/zte-audit')}">高级参数</a></div>${sw('audit', '记录上网行为', '按设备记录访问的域名，只保存在内存里，重启后清空')}${sw('hist', '保存每日流量', '写入闪存，重启后仍可查看')}${sel('days', '每日流量保留时间', '超过后自动删除', [ [ '7', '7 天' ], [ '30', '30 天' ], [ '90', '90 天' ] ])}</div>
<div class="cbi-page-actions"><span class="mut sm" id="dirty">${S.dirty ? '有未保存的修改' : ''}</span><button type="button" class="btn cbi-button cbi-button-reset" data-act="reset">复位</button><button type="button" class="btn cbi-button cbi-button-apply" data-act="save" ${S.busy ? 'disabled' : ''}>保存并应用</button></div>`;
		}
		function save() {
			const kb = {};
			for (const k of [ 'down', 'up' ]) {
				const v = String(cfg[k]).trim();
				kb[k] = v === '' ? 0 : Math.round(Number(v) * 1000);
				if (!(kb[k] >= 0 && kb[k] <= 2500000))
					return fail(new Error('带宽请填 0 到 2500 之间的数字')), Promise.resolve();
			}
			const jobs = { 'sqm-npu': false, 'zte_audit': false };
			const put = (c, s, k, v) => { if (uci.get(c, s, k) !== v) { uci.set(c, s, k, v); jobs[c] = true; } };
			put('sqm-npu', 'wan', 'enabled', cfg.sqm ? '1' : '0');
			if (kb.down !== n0(sg('download'))) put('sqm-npu', 'wan', 'download', String(kb.down));
			if (kb.up !== n0(sg('upload'))) put('sqm-npu', 'wan', 'upload', String(kb.up));
			if (cfg.mode !== (sg('profile') || 'smart')) put('sqm-npu', 'wan', 'profile', cfg.mode);
			if (cfg.bt !== (sg('ds_bt_mode') || 'auto')) put('sqm-npu', 'wan', 'ds_bt_mode', cfg.bt);
			if (cfg.hist !== (sg('history_enabled') !== '0')) put('sqm-npu', 'wan', 'history_enabled', cfg.hist ? '1' : '0');
			if (String(cfg.days) !== (sg('history_retain_days') || '30')) put('sqm-npu', 'wan', 'history_retain_days', String(cfg.days));
			if (cfg.audit !== (ag('enabled') === '1')) put('zte_audit', 'global', 'enabled', cfg.audit ? '1' : '0');
			if (!jobs['sqm-npu'] && !jobs.zte_audit) {
				S.dirty = false;
				draw();
				okay('没有需要保存的修改');
				return Promise.resolve();
			}
			S.busy = true;
			draw();
			/* 直接提交，与两个原页面一致，避开 uci.apply() 的回滚确认 */
			return uci.save()
				.then(() => jobs['sqm-npu'] ? callCommit('sqm-npu').then(() => ctl([ 'apply' ])) : null)
				.then(() => jobs.zte_audit ? callCommit('zte_audit').then(() => fs.exec('/etc/init.d/zte-audit', [ 'reload' ])) : null)
				.then(() => { S.dirty = false; okay('已保存并生效'); }, fail)
				.then(() => { uci.unload([ 'sqm-npu', 'zte_audit' ]); return Promise.all([ uci.load('sqm-npu'), L.resolveDefault(uci.load('zte_audit')) ]); })
				.then(() => { S.busy = false; if (!S.dirty) cfg = readCfg(); if (S.tab === 'conf') draw(); });
		}
		function setType(d, v) {
			if (!uci.get('dwrt_center', d.sid))
				uci.add('dwrt_center', 'device', d.sid);
			uci.set('dwrt_center', d.sid, 'type', v);
			return uci.save().then(() => callCommit('dwrt_center')).then(() => { d.type = v; draw(); }).catch(fail);
		}
		function setLimit(d, k, v) {
			const l = { up: 0, down: 0, ...d.lim, [k]: v * 1000 };
			S.busy = true;
			draw();
			return ctl(l.up || l.down ? [ 'host-limit', 'set', d.mac, String(l.up), String(l.down) ] : [ 'host-limit', 'del', d.mac ])
				.then(() => okay(l.up || l.down ? `${d.name} 已限速：${limText(l)}` : `已取消 ${d.name} 的限速`), fail)
				.then(refresh).then(() => { S.busy = false; draw(); });
		}

		/* ---------- 视图 ---------- */
		const views = {
			home: () => `<div class="cbi-section"><div class="now"><div id="nowrate">${nowRate()}</div><div class="chart" id="chart"></div></div><div class="facts" id="facts">${facts()}</div></div>
<div class="two"><div class="cbi-section"><div class="hd"><h3>谁在占用网速</h3><button type="button" class="link" data-tab="devs">全部设备</button></div><div id="top">${top()}</div></div><div class="cbi-section"><div class="hd"><h3>今天都用来做什么</h3><button type="button" class="link" data-tab="apps">应用明细</button></div><div id="cats">${catsMini()}</div></div></div>`,
			devs: () => {
				const d = devices.find(x => x.mac === S.dev);
				return d ? detail(d) : `<div class="cbi-section"><div class="filters"><input type="text" class="cbi-input-text" id="dq" placeholder="搜索设备名或 IP" aria-label="搜索设备" value="${esc(S.q)}"><select class="cbi-input-select" id="ds" aria-label="排序">${[ [ 'rate', '按当前网速' ], [ 'day', '按今日流量' ], [ 'name', '按名称' ] ].map(o => `<option value="${o[0]}" ${S.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div><div id="dl">${devRows()}</div></div>`;
			},
			apps: () => `<div class="cbi-section"><div class="hd"><div><h3>应用流量</h3><span class="mut sm">点开分类查看具体应用</span></div><select class="cbi-input-select" id="ar" aria-label="时间范围">${[ [ 'today', '今天' ], [ 'week', '最近 7 天' ], [ 'month', '最近 30 天' ] ].map(o => `<option value="${o[0]}" ${S.range === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div><div id="al">${catsFull()}</div></div>`,
			logs: () => `<div class="cbi-section"><div class="filters"><select class="cbi-input-select" id="ld" aria-label="设备"><option value="">全部设备</option>${devices.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh')).map(d => `<option value="${esc(d.mac)}" ${S.ld === d.mac ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select><select class="cbi-input-select" id="lc" aria-label="分类"><option value="">全部分类</option>${Object.entries(CATS).map(([ k, v ]) => `<option value="${k}" ${S.lc === k ? 'selected' : ''}>${v}</option>`).join('')}</select><input type="text" class="cbi-input-text" id="lq" placeholder="搜索域名" aria-label="搜索域名" value="${esc(S.lq)}"></div><div id="ll">${logRows()}</div></div>`,
			conf
		};
		function draw() {
			root.innerHTML = `<h2>网络中心</h2><ul class="cbi-tabmenu nc-tabs" role="tablist">${TABS.map(([ k, t ]) => `<li class="${S.tab === k ? 'cbi-tab' : 'cbi-tab-disabled'}" role="presentation"><a href="#" role="tab" aria-selected="${S.tab === k}" data-tab="${k}">${t}</a></li>`).join('')}</ul><div id="err" class="alert-message warning" ${error ? '' : 'hidden'}>${esc(error)}</div>${views[S.tab]()}`;
			chart(true);
		}
		function openDevice(mac) {
			S.tab = 'devs';
			S.dev = mac;
			detailRecs = null;
			draw();
			root.scrollIntoView({ block: 'nearest' });
			callRecords(8, 0, mac, '').then(r => {
				if (S.dev !== mac)
					return;
				detailRecs = r.records ?? [];
				if ($('#dr'))
					$('#dr').innerHTML = detailRecs.map(recRow).join('') || empty('最近没有记录');
			}).catch(fail);
		}
		function go(t) {
			S.tab = t;
			S.dev = '';
			draw();
			if (t === 'logs')
				loadRecords();
		}
		function tick() {
			if (S.busy)
				return Promise.resolve();
			return refresh().then(() => {
				const idle = s => { const e = $(s); return e && !e.matches(':hover, :focus-within') ? e : null; };
				const set = (s, f) => { const e = idle(s); if (e) e.innerHTML = f(); };
				const err = $('#err');
				if (err) { err.hidden = !error; err.textContent = error; }
				if (S.tab === 'home') {
					$('#nowrate').innerHTML = nowRate();
					$('#facts').innerHTML = facts();
					set('#top', top);
					set('#cats', catsMini);
					chart();
				}
				else if (S.tab === 'devs' && S.dev) {
					const d = devices.find(x => x.mac === S.dev);
					if (d && $('#dd'))
						for (const [ s, v ] of [ [ '#dd', rt(d.down) ], [ '#du', rt(d.up) ], [ '#dn', size(d.day) ], [ '#dm', size(d.dayUp) ] ])
							$(s).textContent = v;
				}
				else if (S.tab === 'devs')
					set('#dl', devRows);
				else if (S.tab === 'apps' && S.range === 'today')
					set('#al', catsFull);
			});
		}

		root.addEventListener('click', e => {
			const t = e.target.closest('[data-tab],[data-dev],[data-cat],[data-lim],[data-act],[data-logs]');
			if (!t || t.disabled)
				return;
			const D = t.dataset, cur = devices.find(d => d.mac === S.dev);
			e.preventDefault();
			if (D.tab) go(D.tab);
			else if (D.dev) openDevice(D.dev);
			else if (D.cat) { S.open = S.open === +D.cat ? -1 : +D.cat; $('#al').innerHTML = catsFull(); }
			else if (D.lim && cur) setLimit(cur, D.lim, +D.v);
			else if (D.logs) { S.ld = D.logs; S.lq = ''; S.lc = ''; records = []; go('logs'); }
			else if (D.act === 'back') go('devs');
			else if (D.act === 'more') loadRecords(true);
			else if (D.act === 'save') save();
			else if (D.act === 'reset') { cfg = readCfg(); S.dirty = false; draw(); }
		});
		root.addEventListener('keydown', e => {
			if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.row.go')) { e.preventDefault(); e.target.click(); }
		});
		let timer;
		root.addEventListener('input', e => {
			const t = e.target;
			if (t.dataset.cfg) {
				cfg[t.dataset.cfg] = t.type === 'checkbox' ? t.checked : t.value;
				S.dirty = true;
				$('#dirty').textContent = '有未保存的修改';
			}
			else if (t.id === 'dq' || t.id === 'ds') { S[t.id === 'dq' ? 'q' : 'sort'] = t.value; $('#dl').innerHTML = devRows(); }
			else if (t.id === 'lc') { S.lc = t.value; $('#ll').innerHTML = logRows(); }
			else if (t.id === 'ld') { S.ld = t.value; loadRecords(); }
			else if (t.id === 'lq') { S.lq = t.value; clearTimeout(timer); timer = setTimeout(() => loadRecords(), 300); }
			else if (t.id === 'ar') { S.range = t.value; $('#al').innerHTML = empty('正在读取…'); if (S.range === 'today') $('#al').innerHTML = catsFull(); else loadRange(); }
			else if (t.id === 'dt') { const d = devices.find(x => x.mac === S.dev); if (d) setType(d, t.value); }
		});
		window.addEventListener('resize', () => chart(true));

		return refresh().then(() => {
			const want = decodeURIComponent(location.hash.slice(1));
			if (devices.some(d => d.mac === want)) openDevice(want);
			else go(TABS.some(t => t[0] === want) ? want : 'home');
			requestAnimationFrame(() => chart(true));
			poll.add(tick, PERIOD);
			return E('div', {}, [ util.css(), root ]);
		});
	}
});
