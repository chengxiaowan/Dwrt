'use strict';
'require view';
'require rpc';
'require fs';
'require uci';
'require ui';
'require poll';
'require dwrt.util as util';
'require dwrt.rules as rules';
'require dwrt.limits as limits';
'require dwrt.flows as flows';
'require dwrt.advanced as advanced';
'require dwrt.donut as donut';
'require dwrt.topology as topology';
'require dwrt.health as health';
'require dwrt.trend as trend';
'require dwrt.events as events';
'require dwrt.device as device';

/*
 * 网络中心：把 ZTE SQM 与行为审计的常用功能合到一页。
 * 只调用两者已有的接口，不修改上游页面。管控、限速、实时连接、高级参数各在 dwrt/ 下的一个文件里。
 */

const callRecords = rpc.declare({ object: 'zte.audit', method: 'list', params: [ 'limit', 'offset', 'mac', 'q' ], expect: { '': {} } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callCommit = rpc.declare({ object: 'uci', method: 'commit', params: [ 'config' ], reject: true });

const { CTL, PERIOD, CATS, TYPES, esc, n0, pad, split, rt, size, ago } = util;
const PAGE = 100;

const TABS = [ [ 'home', '总览' ], [ 'topo', '拓扑' ], [ 'devs', '设备' ], [ 'apps', '应用' ], [ 'logs', '上网记录' ], [ 'rules', '管控' ], [ 'conf', '设置' ] ];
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
			L.resolveDefault(uci.load('zte_audit')),
			L.resolveDefault(uci.load('dhcp'))
		]);
	},

	render(data) {
		const S = { tab: 'home', dev: '', q: '', sort: 'rate', open: -1, lq: '', ld: '', lc: '', lv: 'recs', fq: '', fd: '', fs: 'rate', sub: '', range: 'today', dirty: false, busy: false };
		const kit = util.kit(data[0]), { icon, catName, appLabel, appIcon, appTag, catOf, categories } = kit;
		let appTable = data[0][2]?.apps ?? {};
		const appName = id => appTable[id]?.name ?? `应用 ${id}`;
		const live = util.live(), hist = live.hist, flow = flows.tracker(), topo = topology.make({ devices: () => devices, kit, open: mac => openDevice(mac) });
		let conns = {}, devices = [], snap = {}, ranged = null, records = [], recTotal = 0, recSeq = 0, detailRecs = null, error = '';

		const root = util.root('nc-ov');
		const $ = s => root.querySelector(s);
		const livePlot = util.plot(() => $('#chart'), hist), trends = trend.make(() => $('#chart')), well = health.make(), news = events.make(() => devices, kit), wk = device.week();
		/* 3 分钟用实时数据，更长的时间范围用后台记录 */
		const chart = force => trends.span === 'live' ? livePlot(force) : force ? trends.draw() : trends.load();

		/* ---------- 数据 ---------- */
		const refresh = () => live.refresh().then(() => { ({ devices, snap, conns, error } = live); flow.feed(conns, Date.now()); });
		/* 用上网记录里的域名给连接起名字，隔一会儿补一次新的 */
		let named = 0;
		function nameFlows() {
			if (Date.now() - named < 30000)
				return Promise.resolve();
			const all = named ? [ 0 ] : [ 0, 200, 400 ];
			named = Date.now();
			return Promise.all([ L.resolveDefault(callHints(), {}).then(flow.neighbors), ...all.map(o => L.resolveDefault(callRecords(200, o, '', ''), {}).then(r => flow.learn(r.records ?? []))) ]);
		}

		function loadRecords(more) {
			const seq = ++recSeq;
			return callRecords(PAGE, more ? records.length : 0, S.ld, S.lq.trim()).then(r => {
				if (seq !== recSeq)
					return;
				records = (more ? records : []).concat(r.records ?? []);
				recTotal = n0(r.total_matched);
				if ($('#ll'))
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
				if (S.range === want) { ranged = r; if (S.tab === 'apps') drawApps(); }
			}).catch(fail);
		}

		/* ---------- 片段 ---------- */
		const unit = v => { const [ a, b ] = v.split(' '); return `${a}<small>${b}</small>`; };
		const empty = t => `<div class="empty">${esc(t)}</div>`;

		const group = (title, body, right) => `<section><div class="sh"><h3>${title}</h3>${right ?? ''}</div>${body}</section>`;
		/* 分段选择：data 是点击后要处理的属性名 */
		const seg = (label, data, opts, cur, off) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([ v, t ]) => `<button type="button" data-${data}="${v}" aria-pressed="${String(cur) === String(v)}" ${off ? 'disabled' : ''}>${t}</button>`).join('')}</div>`;
		const meter = p => `<span class="meter"><i style="width:${p}%"></i></span>`;
		const devAttr = d => `tabindex="0" role="button" data-dev="${esc(d.mac)}"`;

		const status = () => `<i class="dot ${error ? 'warn' : 'ok'}"></i>${error ? '没有拿到数据' : `${devices.filter(d => d.on).length} 台在线<span class="mut">今日 ${size(devices.reduce((a, d) => a + d.day + d.dayUp, 0))}，${n0(conns.total).toLocaleString()} 个连接</span>`}`;
		const nowRate = () => [ [ '下载', '', 0 ], [ '上传', 'u', 1 ] ].map(([ t, c, k ]) => {
			const [ v, u ] = split(hist[hist.length - 1]?.[k] ?? 0);
			return `<div class="rate"><span class="mut"><i class="key ${c}"></i>${t}</span><b class="num">${v}<small>${u}</small></b></div>`;
		}).join('');
		const top = () => {
			const l = devices.filter(d => d.down + d.up >= 1).sort((a, b) => b.down + b.up - a.down - a.up).slice(0, 6);
			if (!l.length)
				return empty(!live.warm ? '正在测量…' : '现在没有设备在大量用网');
			const m = l[0].down + l[0].up;
			return l.map(d => `<div class="li" ${devAttr(d)}>${icon(d)}<span class="gr"><b>${esc(d.name)}</b>${meter((d.down + d.up) / m * 100)}</span><span class="num mut v">${rt(d.down + d.up)}</span><i class="go"></i></div>`).join('');
		};
		const catsMini = () => {
			const l = categories(snap).slice(0, 6);
			return l.length ? l.map(c => `<div class="li kv cm"><span>${catName(c.id)}</span>${meter(c.b / l[0].b * 100)}<span class="num mut v">${size(c.b)}</span></div>`).join('') : empty('今天还没有数据');
		};
		/* 没认出来的放最后，其余按流量排 */
		const shareCats = src => { const l = categories(src); return l.filter(c => c.id).concat(l.filter(c => !c.id)); };
		const appSrc = () => S.range === 'today' ? snap : ranged;
		const ring = () => appSrc() ? donut.html(donut.build(categories(appSrc()))) : empty('正在读取…');
		const drawApps = () => { $('#al').innerHTML = catsFull(); $('#ag').innerHTML = ring(); };
		const catsFull = () => {
			const src = appSrc();
			if (!src)
				return empty('正在读取…');
			const l = shareCats(src), m = donut.build(l);
			return l.length ? l.map(c => `<div class="li cat ${S.open === c.id ? 'open' : ''}" tabindex="0" role="button" aria-expanded="${S.open === c.id}" data-cat="${c.id}"><i class="cdot ${c.id ? `h${m.hue(c.id)}` : 'unk'}"></i><span class="gr"><b>${catName(c.id)}</b></span><span class="stack3">${c.apps.filter(a => a.app_id).slice(0, 4).map(a => appIcon(a.app_id, appLabel(a), 'md')).join('')}</span><span class="num pc">${m.share(c)}</span><span class="num mut v">${size(c.b)}</span><i class="go"></i></div>` +
				(S.open === c.id ? `<div class="sub">${c.apps.map(a => `<div ${n0(a.app_id) ? `class="tap" tabindex="0" role="button" data-lapp="${n0(a.app_id)}"` : ''}>${appIcon(a.app_id, appLabel(a), 'lg')}<span class="gr"><b>${esc(appLabel(a))}</b><span class="mut sm">${esc(Object.entries(a.by).sort((x, y) => y[1] - x[1]).slice(0, 3).map(x => x[0]).join('、'))}</span></span>${limTag(n0(a.app_id), 0)}<span class="num mut">${size(a.b)}</span>${n0(a.app_id) ? '<i class="go"></i>' : '<i class="gap"></i>'}</div>`).join('')}${c.id ? `<div><button type="button" class="link" data-lcat="${c.id}">给「${catName(c.id)}」整类限速</button>${limTag(0, c.id)}</div>` : ''}</div>` : '')).join('') : empty('这段时间没有数据');
		};
		const limTag = (app, cat) => { const l = limits.list().filter(x => (app || cat) && limits.same(x, app, cat)); return l.length ? `<span class="tag">${l.some(x => !x.mac) ? '已限速' : `${l.length} 台限速`}</span>` : ''; };
		const devRow = d => `<div class="li" ${devAttr(d)}>${icon(d)}<span class="gr"><b>${esc(d.name)}</b><span class="mut sm dsub">${d.on ? (d.top ? appTag(d.top) : esc(d.ip)) : `${ago(d.idle)}用过网`}${d.lim ? `<span class="tag">限速 ${limText(d.lim)}</span>` : ''}</span></span><span class="num mut sm c-day">今日 ${size(d.day + d.dayUp)}</span>${d.on ? `<span class="num mut sm ud"><span>↓ ${rt(d.down)}</span><span>↑ ${rt(d.up)}</span></span>` : ''}<i class="go"></i></div>`;
		const devRows = () => {
			const q = S.q.trim().toLowerCase();
			const l = devices.filter(d => `${d.name} ${d.ip} ${d.mac}`.toLowerCase().includes(q)).sort((a, b) =>
				S.sort === 'name' ? a.name.localeCompare(b.name, 'zh') : S.sort === 'day' ? b.day + b.dayUp - a.day - a.dayUp : (b.down + b.up - a.down - a.up) || (b.day - a.day));
			const part = (t, x) => x.length ? group(t, `<div class="cbi-section">${x.map(devRow).join('')}</div>`, `<span class="mut sm">${x.length} 台</span>`) : '';
			return part('在线', l.filter(d => d.on)) + part('离线', l.filter(d => !d.on)) || `<div class="cbi-section">${empty('没有匹配的设备')}</div>`;
		};
		const recRow = x => {
			/* 按路由器的时区显示，与用网时段一致 */
			const t = new Date((n0(x.ts) + n0(snap.tz_offset_min) * 60) * 1000), old = Date.now() / 1000 - n0(x.ts) > 86400, name = appLabel(x), dev = devices.find(d => d.mac === String(x.mac).toLowerCase());
			const what = /BLOCK|DROP|DENY/i.test(x.action) ? '<span class="no">已拦截</span>' : catName(catOf(x));
			return `<div class="li log">${appIcon(x.app_id, name, 'lg')}<span class="gr"><b title="${esc(x.host || x.peer_ip)}">${esc(x.host || x.peer_ip)}</b><span class="mut sm">${esc(dev?.name ?? (x.hostname || x.lan_ip || x.mac))} · ${what}</span></span><span class="num mut sm ud" title="${t.toISOString().slice(0, 19).replace('T', ' ')}"><span>${old ? `${t.getUTCMonth() + 1}/${t.getUTCDate()}` : `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`}</span><span>${n0(x.hits)} 次</span></span></div>`;
		};
		const noLogs = t => uci.get('zte_audit', 'global', 'enabled') === '1' ? t : '没有开启上网记录，可以在「设置」里打开';
		function logRows() {
			const l = records.filter(x => S.lc === '' || catOf(x) === +S.lc);
			return (l.length ? l.map(recRow).join('') : empty(records.length ? '这一页没有该分类的记录' : noLogs('没有匹配的记录'))) +
				(records.length < recTotal ? `<div class="more"><button type="button" class="btn cbi-button" data-act="more">加载更多（已显示 ${records.length} / ${recTotal}）</button></div>` : '');
		}

		/* ---------- 管控 ---------- */
		const ruleRow = r => rules.row(r, (snap.rules ?? []).find(x => x.uci_id === r.sid), kit, appName);
		const ruleRows = () => {
			const l = rules.list();
			if (!l.length)
				return `<div class="cbi-section none"><b>还没有管控规则</b><p class="mut">可以限制某台设备用哪些应用、什么时间能上网、每天能用多久。</p><button type="button" class="btn cbi-button cbi-button-positive important" data-act="addrule">添加规则</button></div>`;
			const by = new Map();
			for (const r of l)
				by.set(r.mac, (by.get(r.mac) ?? []).concat(r));
			return [ ...by ].map(([ mac, x ]) => {
				const d = devices.find(v => v.mac === mac);
				return group(esc(d?.name ?? (x[0].name || mac)), `<div class="cbi-section">${x.map(ruleRow).join('')}</div>`, d ? `<button type="button" class="link" data-dev="${esc(mac)}">查看设备</button>` : '<span class="mut sm">最近没有连接</span>');
			}).join('');
		};
		/* 应用限速、临时限速、最近动态：没有内容时整段不出现 */
		const who = mac => mac ? devices.find(d => d.mac === mac)?.name ?? mac.toUpperCase() : '所有设备';
		const limRow = l => `<div class="li" tabindex="0" role="button" data-lim="${esc(l.sid)}">${l.app ? appIcon(l.app, appName(l.app), 'xl') : `<span class="ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 17a8.500 8.500 0 1 1 16 0"/><path d="M12 14l4-4"/></svg></span>`}<span class="gr"><b>${esc(l.app ? appName(l.app) : `${catName(l.cat)}（整类）`)}</b><span class="mut sm">${esc(who(l.mac))} · ${limits.text(l)}</span></span><i class="go"></i></div>`;
		const tempRow = c => `<div class="li"><span class="gr"><b class="num">${esc(n0(c.lport) ? `端口 ${c.lport}` : `${c.peer}:${c.pport}`)}</b><span class="mut sm">${esc(flow.owner(c.lan, devices))} · ${limits.text({ up: n0(c.up_kbps), down: n0(c.down_kbps) })}</span></span><button type="button" class="link" data-tdel="${n0(c.id)}">取消</button></div>`;
		const EVENTS = {
			app_block: a => `拦截了${a.app_name || a.cat_name || '一个应用'}`,
			app_limit: a => `限制了${a.app_name || a.cat_name || '一个应用'}的网速`,
			quota_hit: () => '用完了今天的额度',
			doh_guard: () => '拦截了加密 DNS 或代理',
			pcdn_alert: a => `上传远多于下载，已传 ${n0(a.value)} MB。NAS 备份、网盘同步、BT 下载都会这样`
		};
		const eventRow = a => `<div class="li kv ev"><span class="gr"><b>${esc(a.hostname && a.hostname !== '*' ? a.hostname : who(String(a.mac ?? '').toLowerCase()))}</b><span class="mut sm">${esc((EVENTS[a.event] ?? (() => '触发了管控'))(a))}${a.n > 1 ? `，共 ${a.n} 次` : ''}</span></span><span class="mut sm v">${ago(n0(a.age_sec))}</span></div>`;
		/* 同一台设备的同一种事件只留最近一条，后面写次数 */
		const audits = () => {
			const by = new Map();
			for (const a of (snap.audit ?? []).slice().sort((x, y) => n0(x.age_sec) - n0(y.age_sec))) {
				const k = `${a.mac}|${a.event}|${n0(a.app_id)}`, e = by.get(k);
				if (e) e.n++;
				else by.set(k, { ...a, n: 1 });
			}
			return [ ...by.values() ];
		};
		const extras = () => {
			const l = limits.list(), t = flow.temp(), ev = audits().slice(0, 6), box = x => `<div class="cbi-section">${x}</div>`;
			return (l.length ? group('应用限速', box(l.map(limRow).join('')), '<span class="mut sm">在「应用」里添加</span>') : '') +
				(t.length ? group('临时限速', box(t.map(tempRow).join('')), '<span class="mut sm">30 分钟没有流量后自动取消</span>') : '') +
				(ev.length ? group('最近触发的管控', box(ev.map(eventRow).join(''))) : '');
		};
		function editLimit(app, cat, mac) {
			const find = m => limits.list().find(l => limits.same(l, app, cat) && l.mac === m), tgt = app ? `app:${app}` : `cat:${cat}`, name = app ? appName(app) : catName(cat);
			const whos = devices.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh')).map(d => [ d.mac, d.name ]);
			if (mac && !whos.some(x => x[0] === mac))
				whos.push([ mac, mac.toUpperCase() ]);
			const run = (args, done) => ctl(args).then(() => { okay(done); return reloadRules(); }).catch(e => { fail(e); throw e; });
			limits.dialog({
				title: '限速', name, sub: app ? '' : '这一类的所有应用', lead: app ? appIcon(app, name, 'xl') : '', pick: mac ?? '', cur: find,
				who: [ [ '', '所有设备合计' ], ...whos ],
				note: cat === 4 ? '没认出来的流量大多会算进「影音」，会一起变慢。' : '保存后立即生效，重启后仍然有效。',
				save: (m, down, up) => run([ 'app-limit', 'set', tgt, m || 'any', String(up), String(down), name ], `${name}已限速`),
				remove: m => run([ 'app-limit', 'del', tgt, m || 'any' ], `已取消${name}的限速`)
			});
		}

		/* ---------- 实时连接 ---------- */
		const capText = c => limits.text({ up: n0(c.up_kbps), down: n0(c.down_kbps) });
		const flowList = () => flow.groups(devices).sort((a, b) => S.fs === 'size' ? b.bytes - a.bytes : b.rate - a.rate || b.bytes - a.bytes);
		const flowRows = () => {
			const q = S.fq.trim().toLowerCase(), d = devices.find(x => x.mac === S.fd);
			const l = flowList().filter(g => (!S.fd || g.dev === d) && (!q || `${flows.title(g)} ${flows.who(g)} ${g.list.map(x => `${x.ip}:${x.port}`).join(' ')}`.toLowerCase().includes(q)));
			return l.length ? l.slice(0, 80).map(g => flows.row(g, kit, capText)).join('') : empty(flow.shown ? '没有匹配的连接' : '现在没有连接');
		};
		const flowNote = () => flow.total > flow.shown ? `共 ${flow.total.toLocaleString()} 个连接，路由器每次只提供其中 ${flow.shown} 个。` : `共 ${flow.total.toLocaleString()} 个连接。`;
		function openFlow(key) {
			const g = flow.groups(devices).find(x => x.key === key);
			if (g)
				flows.open(g, { device: openDevice, text: capText, limit: limitFlow });
		}
		function limitFlow(g) {
			const run = (args, done) => ctl(args).then(() => { okay(done); return refresh(); }).then(tickBody).catch(e => { fail(e); throw e; });
			limits.dialog({
				title: '临时限速', name: flows.title(g), sub: flows.who(g), note: '30 分钟没有流量后自动取消，重启路由器也会取消。',
				cur: () => g.cap && { up: n0(g.cap.up_kbps), down: n0(g.cap.down_kbps) },
				save: (_, down, up) => run([ 'flow-limit', 'set', 'group', g.proto, g.lan, g.many ? String(g.lport) : '0', g.many ? 'any' : g.peer, g.many ? '0' : String(g.pport), String(up), String(down), '1800' ], '已限速'),
				remove: () => run([ 'flow-limit', 'del', String(g.cap.id) ], '已取消限速')
			});
		}
		const rulesOff = () => sg('enabled') === '1' ? '' : '<div class="alert-message warning">智能流控没有开启，只有「整台设备禁止上网」的规则会生效。要用限速、优先级、应用管控或每日额度，请先在「设置」里打开。</div>';
		function reloadRules() {
			uci.unload('sqm-npu');
			return uci.load('sqm-npu').then(refresh).then(() => { if (S.tab === 'rules' || S.dev) draw(); });
		}
		function applyRules(done) {
			S.busy = true;
			return uci.save().then(() => callCommit('sqm-npu')).then(() => ctl([ 'apply' ]))
				.then(() => { S.busy = false; okay(done); return reloadRules(); }, e => { S.busy = false; fail(e); return reloadRules().then(() => { throw e; }); });
		}
		function editRule(sid, mac) {
			const r = rules.list().find(x => x.sid === sid);
			if (r?.foreign)
				return ui.showModal('这条规则要到原页面编辑', [ E('p', {}, [ '它同时选了应用和分类，或用的是旧写法。启用、暂停可以直接在列表里操作。' ]),
					E('div', { 'class': 'button-row' }, [ E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, [ '取消' ]), E('a', { 'class': 'btn cbi-button cbi-button-positive important', 'href': L.url('admin/network/zte-sqm') }, [ '打开 ZTE 智能 SQM' ]) ]) ]);
			const total = {};
			devices.forEach(d => d.apps.forEach(a => { if (n0(a.app_id)) total[a.app_id] = (total[a.app_id] ?? 0) + n0(a.bytes); }));
			rules.edit({
				rule: r, mac, apps: appTable, kit, devices: devices.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh')),
				common: Object.keys(total).map(Number).filter(id => appTable[id]).sort((a, b) => total[b] - total[a]),
				save: v => { rules.put(v); return applyRules(r ? '规则已更新' : '规则已添加'); },
				remove: v => { uci.remove('sqm-npu', v.sid); return applyRules('规则已删除'); }
			});
		}
		function toggleRule(t) {
			uci.set('sqm-npu', t.dataset.toggle, 'enabled', t.checked ? '1' : '0');
			root.querySelectorAll('[data-toggle]').forEach(x => { x.disabled = true; });
			return applyRules(t.checked ? '规则已启用' : '规则已暂停').catch(() => {});
		}

		const devFlows = d => flowList().filter(g => g.dev === d).slice(0, 4).map(g => flows.row(g, kit, capText)).join('') || empty('现在没有连接');
		/* 网口从拓扑数据里来；同一网口下有 AP 时可以指定设备接在哪台下面 */
		const whereRow = d => {
			const p = topo.where(d), l = d.type === 'net' ? [] : topo.parents(d), cur = topo.via(d);
			return !p ? '' : `<div class="li kv">${l.length ? `<label for="dv">接在哪里</label><select class="cbi-input-select v" id="dv">${[ [ '', `自动（${p}）` ], ...l.map(x => [ x.mac, x.name ]), [ 'port', '不经过 AP' ] ].map(([ v, t ]) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : `<span>接在哪里</span><span class="mut v">${esc(p)}</span>`}</div>`;
		};
		const limOf = (d, k) => d.lim?.[k] ?? 0;
		/* 过去几天的数据要另外读，读完再换上 */
		let weekOk = false;
		const weekDays = () => { const t = snap.history?.today; return t ? Array.from({ length: 7 }, (_, i) => ymd(t, i - 6)) : []; };
		const weekView = d => !weekDays().length ? empty('没有保存每日流量') : weekOk ? wk.html(wk.build(d, weekDays())) : empty('正在读取…');
		function showWeek(mac) {
			const put = () => {
				const el = $('#wk'), d = devices.find(x => x.mac === mac);
				if (S.dev !== mac || !el || !d) return;
				el.innerHTML = weekView(d);
				if (weekOk) wk.hover(el, () => wk.build(devices.find(x => x.mac === mac) ?? d, weekDays()));
			};
			return wk.load(weekDays()).then(() => { weekOk = true; put(); }, () => { if ($('#wk')) $('#wk').innerHTML = empty('没有读到历史流量'); });
		}
		const busiest = d => { const i = d.slots.reduce((m, v, k) => n0(v) > n0(d.slots[m]) ? k : m, 0); return n0(d.slots[i]) ? `最忙的是 ${pad(i >> 1)}:${i % 2 ? '30' : '00'} 起的半小时，${size(n0(d.slots[i]))}` : '今天还没有流量'; };
		function detail(d) {
			const lim = k => {
				const cur = limOf(d, k) / 1000, set = k === 'down' ? [ 10, 50, 100, 300 ] : [ 5, 10, 20, 50 ];
				if (cur && !set.includes(cur))
					set.push(cur);
				return seg(k === 'down' ? '下载限速' : '上传限速', k, [ 0, ...set.sort((a, b) => a - b) ].map(v => [ v, v || '不限' ]), cur, S.busy);
			};
			const tile = (id, t, v) => `<div class="cbi-section tile"><span class="tl">${t}</span><b class="num" id="${id}">${v}</b></div>`;
			const max = Math.max(1, ...d.slots.map(n0)), used = d.apps.filter(a => n0(a.bytes) >= 1024);
			return `<button type="button" class="link back" data-act="back"><i class="go"></i>全部设备</button>
<div class="who">${icon(d)}<div><div class="nm">${esc(d.name)}</div><div class="mut num">${esc(d.ip)} · ${d.on ? '在线' : `${ago(d.idle)}用过网`} · ${esc(d.mac.toUpperCase())}</div></div>${device.canWake(d) ? '<button type="button" class="btn cbi-button wake" data-act="wake">远程唤醒</button>' : ''}</div>
<div class="tiles4">${tile('dd', '当前下载', unit(rt(d.down)))}${tile('du', '当前上传', unit(rt(d.up)))}${tile('dn', '今日下载', unit(size(d.day)))}${tile('dm', '今日上传', unit(size(d.dayUp)))}</div>
<div class="cols eq">${group('限速', `<div class="cbi-section"><div class="li kv"><span>下载</span>${lim('down')}</div><div class="li kv"><span>上传</span>${lim('up')}</div></div>`, '<span class="mut sm">单位 Mbps，点一下立即生效</span>')}
${group('设置', `<div class="cbi-section"><div class="li kv"><label for="dt">设备类型</label><select class="cbi-input-select v" id="dt">${Object.entries(TYPES).map(([ k, t ]) => `<option value="${k}" ${d.type === k ? 'selected' : ''}>${t[0]}</option>`).join('')}</select></div>${whereRow(d)}<div class="li kv"><span>固定 IP</span><span class="v">${device.fixed(d.mac) ? `<span class="num mut">${esc(device.fixed(d.mac))}</span>` : ''}<button type="button" class="link" data-act="fix">${device.fixed(d.mac) ? '修改' : '设置'}</button></span></div></div>`)}</div>
${group('管控', `<div class="cbi-section">${rules.list().filter(r => r.mac === d.mac).map(ruleRow).join('') || '<div class="li kv"><span class="mut">没有限制这台设备</span></div>'}</div>`, `<button type="button" class="link" data-act="addrule">添加规则</button>`)}
${group('实时连接', `<div class="cbi-section" id="df">${devFlows(d)}</div>`, `<button type="button" class="link" data-flows="${esc(d.mac)}">全部连接</button>`)}
<div class="cols eq">${group('最近 7 天', `<div class="cbi-section" id="wk">${weekView(d)}</div>`)}
${group('今天的用网时段', `<div class="cbi-section"><div class="ln"><span class="num">${busiest(d)}</span></div><div class="hours">${Array.from({ length: 48 }, (_, i) => { const b = n0(d.slots[i]); return `<i class="${b ? '' : 'z'}" style="height:${b / max * 100}%" title="${pad(i >> 1)}:${i % 2 ? '30' : '00'} 起半小时：${b ? size(b) : '没有流量'}"></i>`; }).join('')}</div><div class="axis mut sm num"><span>0:00</span><span>6:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div></div>`)}</div>
${group('今天用过的应用', `<div class="cbi-section"><div class="tiles">${used.map(a => `<div>${appIcon(a.app_id, appLabel(a), 'xl')}<div><div class="nm" title="${esc(appLabel(a))}">${esc(appLabel(a))}</div><div class="mut sm num">${size(n0(a.bytes))}</div></div></div>`).join('') || '<div class="mut">今天还没有流量</div>'}</div></div>`)}
${group('最近访问', `<div class="cbi-section" id="dr">${detailRecs ? (detailRecs.map(recRow).join('') || empty(noLogs('最近没有记录'))) : empty('正在读取…')}</div>`, `<button type="button" class="link" data-logs="${esc(d.mac)}">全部记录</button>`)}`;
		}

		/* ---------- 设置 ---------- */
		const sg = k => uci.get('sqm-npu', 'wan', k), ag = k => uci.get('zte_audit', 'global', k);
		const readCfg = () => ({ sqm: sg('enabled') === '1', down: n0(sg('download')) / 1000 || '', up: n0(sg('upload')) / 1000 || '', mode: sg('profile') || 'smart', bt: sg('ds_bt_mode') || 'auto', audit: ag('enabled') === '1', hist: sg('history_enabled') !== '0', days: sg('history_retain_days') || '30' });
		let cfg = readCfg();
		function conf() {
			const c = cfg, sw = (k, t, d) => `<div class="set"><label for="c-${k}"><b>${t}</b><div class="mut sm">${d}</div></label><input type="checkbox" class="sw" role="switch" id="c-${k}" data-cfg="${k}" ${c[k] ? 'checked' : ''}></div>`;
			const sel = (k, t, d, o) => `<div class="set w"><label for="c-${k}"><b>${t}</b><div class="mut sm">${d}</div></label><select class="cbi-input-select" id="c-${k}" data-cfg="${k}">${(o.some(x => x[0] === String(c[k])) ? o : o.concat([ [ String(c[k]), `当前值：${c[k]}` ] ])).map(x => `<option value="${esc(x[0])}" ${String(c[k]) === x[0] ? 'selected' : ''}>${esc(x[1])}</option>`).join('')}</select></div>`;
			const num = (k, t, d) => `<div class="set"><label for="c-${k}"><b>${t}</b><div class="mut sm">${d}</div></label><span class="unit"><input type="text" inputmode="decimal" class="cbi-input-text" id="c-${k}" data-cfg="${k}" value="${esc(c[k])}" placeholder="不限"><span class="mut">Mbps</span></span></div>`;
			return `${group('智能流控', `<div class="cbi-section">${sw('sqm', '启用流控', '跑满带宽时，优先保证游戏、通话和网页。关闭后，设备和应用的流量统计也会停止')}${num('down', '下行带宽', '填测速结果的 95% 左右')}${num('up', '上行带宽', '填测速结果的 95% 左右')}${sel('mode', '优先模式', '决定哪类流量先走', [ [ 'smart', '智能（推荐）' ], [ 'balanced', '平均分配' ] ])}${sel('bt', 'BT 下载', '避免 BT 占满带宽，需先填写下行带宽', [ [ 'auto', '繁忙时压低（推荐）' ], [ 'police', '始终限制' ], [ 'off', '不处理' ] ])}</div>`, '')}
${group('上网记录', `<div class="cbi-section">${sw('audit', '记录上网行为', `按设备记录访问的域名，${ag('persist') === '1' ? '定时写入闪存，重启后保留最近的一部分' : '只保存在内存里，重启后清空'}`)}${sw('hist', '保存每日流量', '写入闪存，重启后仍可查看')}${sel('days', '每日流量保留时间', '超过后自动删除', [ [ '7', '7 天' ], [ '30', '30 天' ], [ '90', '90 天' ] ])}</div>`)}
<div class="cbi-page-actions"><span class="mut sm" id="dirty">${S.dirty ? '有未保存的修改' : ''}</span><button type="button" class="btn cbi-button cbi-button-reset" data-act="reset">复位</button><button type="button" class="btn cbi-button cbi-button-apply" data-act="save" ${S.busy ? 'disabled' : ''}>保存并应用</button></div>
${group('更多设置', `<div class="cbi-section">${advanced.PAGES.map(([ k, t, x ]) => `<div class="li more1" tabindex="0" role="button" data-sub="${k}"><span class="gr"><b>${t}</b><span class="mut sm">${x}</span></span><i class="go"></i></div>`).join('')}</div>`)}`;
		}
		/* 直接提交，与两个原页面一致，避开 uci.apply() 的回滚确认 */
		const commit = jobs => uci.save()
			.then(() => jobs['sqm-npu'] ? callCommit('sqm-npu').then(() => ctl([ 'apply' ])) : null)
			.then(() => jobs.zte_audit ? callCommit('zte_audit').then(() => fs.exec('/etc/init.d/zte-audit', [ 'reload' ])) : null);
		const reread = () => { uci.unload([ 'sqm-npu', 'zte_audit' ]); return Promise.all([ uci.load('sqm-npu'), L.resolveDefault(uci.load('zte_audit')) ]).then(() => { if (!S.dirty) cfg = readCfg(); }); };
		const env = {
			ctl, okay, fail, refresh, redraw: () => { if (S.tab === 'conf' && S.sub) draw(); }, history: () => snap.history, day: off => ymd(snap.history?.today ?? new Date().toISOString().slice(0, 10), off),
			apps: () => Object.keys(appTable).length, appIds: () => Object.keys(appTable).map(Number),
			reloadApps: () => L.resolveDefault(fs.read_direct('/tmp/run/sqm-npu-apps.json', 'json'), {}).then(t => { appTable = t?.apps ?? {}; }),
			save(ch, conf, sec) {
				for (const k in ch)
					if (Array.isArray(ch[k]) && !ch[k].length) uci.unset(conf, sec, k);
					else uci.set(conf, sec, k, ch[k]);
				S.busy = true;
				return commit({ [conf]: true }).then(() => okay('已保存并生效'), e => { fail(e); return reread().then(() => { throw e; }); }).then(reread).finally(() => { S.busy = false; });
			}
		};
		const SUBS = Object.fromEntries(advanced.PAGES.map(p => [ p[0], p[1] ]));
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
			return commit(jobs)
				.then(() => { S.dirty = false; okay('已保存并生效'); }, fail)
				.then(reread)
				.then(() => { S.busy = false; if (S.tab === 'conf') draw(); });
		}
		function setDev(d, k, v) {
			if (!uci.get('dwrt_center', d.sid))
				uci.add('dwrt_center', 'device', d.sid);
			if (v) uci.set('dwrt_center', d.sid, k, v);
			else uci.unset('dwrt_center', d.sid, k);
			return uci.save().then(() => callCommit('dwrt_center')).then(() => { if (k === 'type') d.type = v; draw(); }).catch(fail);
		}
		/* 只改按钮状态，不重画页面，滑块才能滑过去 */
		function paintLimits() {
			const d = devices.find(x => x.mac === S.dev);
			for (const k of d ? [ 'down', 'up' ] : [])
				root.querySelectorAll(`[data-${k}]`).forEach(b => {
					b.setAttribute('aria-pressed', String(+b.dataset[k] * 1000 === limOf(d, k)));
					b.disabled = S.busy;
				});
		}
		function setLimit(d, k, v) {
			const old = d.lim, l = { up: 0, down: 0, ...old, [k]: v * 1000 };
			S.busy = true;
			d.lim = l;
			paintLimits();
			return ctl(l.up || l.down ? [ 'host-limit', 'set', d.mac, String(l.up), String(l.down) ] : [ 'host-limit', 'del', d.mac ])
				.then(() => okay(l.up || l.down ? `${d.name} 已限速：${limText(l)}` : `已取消 ${d.name} 的限速`), e => { d.lim = old; fail(e); })
				.then(() => { S.busy = false; paintLimits(); return refresh(); }).then(paintLimits);
		}

		/* ---------- 视图 ---------- */
		const devOpts = cur => devices.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh')).map(d => `<option value="${esc(d.mac)}" ${cur === d.mac ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
		const recsView = () => `<div class="filters"><input type="text" class="cbi-input-text" id="lq" placeholder="搜索域名" aria-label="搜索域名" value="${esc(S.lq)}"><select class="cbi-input-select" id="ld" aria-label="设备"><option value="">全部设备</option>${devOpts(S.ld)}</select><select class="cbi-input-select" id="lc" aria-label="分类"><option value="">全部分类</option>${Object.entries(CATS).map(([ k, v ]) => `<option value="${k}" ${S.lc === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div><div class="cbi-section" id="ll">${logRows()}</div>`;
		const liveView = () => `<div class="filters"><input type="text" class="cbi-input-text" id="fq" placeholder="搜索域名、IP 或端口" aria-label="搜索连接" value="${esc(S.fq)}"><select class="cbi-input-select" id="fd" aria-label="设备"><option value="">全部设备</option>${devOpts(S.fd)}</select>${seg('排序', 'fs', [ [ 'rate', '网速' ], [ 'size', '流量' ] ], S.fs)}</div><div class="cbi-section" id="fl">${flowRows()}</div><p class="mut sm hint" id="fn">${flowNote()}</p>`;
		const views = {
			home: () => `<div id="hl">${well.html()}</div><div class="cbi-section now"><div class="rates" id="nowrate">${nowRate()}</div><div><div class="cr">${seg('时间范围', 'span', trends.SPANS, trends.span)}</div><div class="chart" id="chart"></div></div></div><div id="nw">${news.html()}</div>
<div class="cols">${group('谁在占用网速', `<div class="cbi-section" id="top">${top()}</div>`)}${group('今天都用来做什么', `<div class="cbi-section" id="cats">${catsMini()}</div>`)}</div>`,
			topo: () => `<div class="filters">${seg('显示方式', 'mode', topo.MODES, topo.mode)}</div><div id="tp">${topo.html()}</div>`,
			devs: () => {
				const d = devices.find(x => x.mac === S.dev);
				return d ? detail(d) : `<div class="filters"><input type="text" class="cbi-input-text" id="dq" placeholder="搜索设备名或 IP" aria-label="搜索设备" value="${esc(S.q)}">${seg('排序', 'sort', [ [ 'rate', '网速' ], [ 'day', '流量' ], [ 'name', '名称' ] ], S.sort)}</div><div id="dl">${devRows()}</div>`;
			},
			apps: () => `<div class="filters">${seg('时间范围', 'range', [ [ 'today', '今天' ], [ 'week', '最近 7 天' ], [ 'month', '最近 30 天' ] ], S.range)}</div><div class="cbi-section share"><div id="ag">${ring()}</div><div id="al">${catsFull()}</div></div>`,
			logs: () => `<div class="filters">${seg('查看', 'lv', [ [ 'recs', '访问记录' ], [ 'live', '实时连接' ] ], S.lv)}</div>${S.lv === 'live' ? liveView() : recsView()}`,
			rules: () => `${rulesOff()}${rules.list().length ? `<div class="filters end"><span class="mut">点规则可以修改</span><button type="button" class="btn cbi-button cbi-button-positive important" data-act="addrule">添加规则</button></div>` : ''}<div id="rl">${ruleRows()}</div><div id="rx">${extras()}</div>`,
			conf: () => S.sub ? `<button type="button" class="link back" data-act="conf"><i class="go"></i>设置</button><div class="subt">${SUBS[S.sub]}</div><div id="sub"></div>` : conf()
		};
		root.innerHTML = `<h2>网络中心</h2><div class="st" id="st"></div><ul class="cbi-tabmenu nc-tabs" role="tablist">${TABS.map(([ k, t ]) => `<li class="cbi-tab-disabled" role="presentation"><a href="#" role="tab" data-tab="${k}">${t}</a></li>`).join('')}</ul><div id="err" class="alert-message warning" hidden></div><div id="body"></div>`;
		function draw() {
			/* 标签条一直保留，只换选中项，滑块才能滑过去 */
			root.querySelectorAll('.nc-tabs>li').forEach(li => {
				const a = li.firstElementChild, on = a.dataset.tab === S.tab;
				li.classList.toggle('cbi-tab', on);
				li.classList.toggle('cbi-tab-disabled', !on);
				a.setAttribute('aria-selected', String(on));
			});
			head();
			$('#body').innerHTML = views[S.tab]();
			if ($('#ag')) donut.hover($('#ag'), () => donut.build(categories(appSrc() ?? {})));
			$('#sub')?.replaceChildren(advanced.page(S.sub, env));
			if (S.tab === 'devs' && S.dev) showWeek(S.dev);
			chart(true);
		}
		function head() {
			const h = status(), e = $('#err');
			if ($('#st').innerHTML !== h)
				$('#st').innerHTML = h;
			e.hidden = !error;
			e.textContent = error;
		}
		const press = b => b.parentNode.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
		const set = (s, f) => { const e = $(s); if (e && !e.matches(':hover, :focus-within')) e.innerHTML = f(); };
		const tickBody = () => { set('#fl', flowRows); if ($('#fn')) $('#fn').textContent = flowNote(); if (S.dev) set('#df', () => devFlows(devices.find(d => d.mac === S.dev))); };
		const showLive = () => nameFlows().then(tickBody);
		function openDevice(mac) {
			S.tab = 'devs';
			S.dev = mac;
			detailRecs = null;
			wk.reset();
			draw();
			root.scrollIntoView({ block: 'nearest' });
			callRecords(8, 0, mac, '').then(r => {
				if (S.dev !== mac)
					return;
				detailRecs = r.records ?? [];
				if ($('#dr'))
					$('#dr').innerHTML = detailRecs.map(recRow).join('') || empty(noLogs('最近没有记录'));
			}).catch(fail);
		}
		const drawWell = () => { if ($('#hl')) $('#hl').innerHTML = well.html(); };
		const drawNews = () => { if ($('#nw')) $('#nw').innerHTML = news.html(); };
		const drawTopo = () => { if ($('#tp')) $('#tp').innerHTML = topo.html(); };
		const showTopo = () => topo.refresh().then(drawTopo, fail);
		function go(t) {
			topo.close();
			S.tab = t;
			S.dev = '';
			S.sub = '';
			draw();
			if (t === 'home') {
				well.refresh().then(drawWell);
				news.refresh().then(drawNews);
				trends.load();
			}
			if (t === 'topo')
				showTopo();
			if (t === 'logs')
				S.lv === 'live' ? showLive() : loadRecords();
		}
		function tick() {
			if (S.busy)
				return Promise.resolve();
			return refresh().then(() => {
				head();
				if (S.tab === 'home') {
					$('#nowrate').innerHTML = nowRate();
					set('#top', top);
					set('#cats', catsMini);
					chart();
					return Promise.all([ well.refresh().then(n => { if (n) set('#hl', well.html); }), news.refresh().then(() => set('#nw', news.html)) ]);
				}
				else if (S.tab === 'topo')
					return topo.refresh().then(() => set('#tp', topo.html));
				else if (S.tab === 'devs' && S.dev) {
					const d = devices.find(x => x.mac === S.dev);
					if (d && $('#dd'))
						for (const [ s, v ] of [ [ '#dd', rt(d.down) ], [ '#du', rt(d.up) ], [ '#dn', size(d.day) ], [ '#dm', size(d.dayUp) ] ])
							$(s).innerHTML = unit(v);
					if (d) nameFlows().then(tickBody);
				}
				else if (S.tab === 'devs')
					set('#dl', devRows);
				else if (S.tab === 'rules') {
					set('#rl', ruleRows);
					set('#rx', extras);
				}
				else if (S.tab === 'logs' && S.lv === 'live')
					return showLive();
				else if (S.tab === 'apps' && S.range === 'today') {
					set('#al', catsFull);
					set('#ag', ring);
				}
			});
		}

		root.addEventListener('click', e => {
			const t = e.target.closest('[data-tab],[data-dev],[data-cat],[data-down],[data-up],[data-sort],[data-range],[data-act],[data-logs],[data-rule],[data-lv],[data-fs],[data-flow],[data-flows],[data-lapp],[data-lcat],[data-lim],[data-tdel],[data-sub],[data-topo],[data-node],[data-mode],[data-span],[data-health]');
			if (!t || t.disabled)
				return;
			const D = t.dataset, cur = devices.find(d => d.mac === S.dev);
			e.preventDefault();
			if (D.tab) go(D.tab);
			else if (D.dev) openDevice(D.dev);
			else if (D.cat) { S.open = S.open === +D.cat ? -1 : +D.cat; drawApps(); }
			else if (D.down != null && cur) setLimit(cur, 'down', +D.down);
			else if (D.up != null && cur) setLimit(cur, 'up', +D.up);
			else if (D.sort) { S.sort = D.sort; press(t); $('#dl').innerHTML = devRows(); }
			else if (D.range) { S.range = D.range; press(t); loadRange(); drawApps(); }
			else if (D.logs) { S.ld = D.logs; S.lq = ''; S.lc = ''; S.lv = 'recs'; records = []; go('logs'); }
			else if (D.lv) { S.lv = D.lv; press(t); setTimeout(() => go('logs'), 0); }
			else if (D.fs) { S.fs = D.fs; press(t); $('#fl').innerHTML = flowRows(); }
			else if (D.flow) openFlow(D.flow);
			else if (D.flows) { S.fd = D.flows; S.fq = ''; S.lv = 'live'; go('logs'); }
			else if (D.lapp) editLimit(+D.lapp, 0);
			else if (D.lcat) editLimit(0, +D.lcat);
			else if (D.lim) { const l = limits.list().find(x => x.sid === D.lim); if (l) editLimit(l.app, l.cat, l.mac); }
			else if (D.tdel) { t.disabled = true; ctl([ 'flow-limit', 'del', D.tdel ]).then(() => { okay('已取消限速'); return refresh(); }, fail).then(() => { if ($('#rx')) $('#rx').innerHTML = extras(); }); }
			else if (D.sub) { S.sub = D.sub; draw(); root.scrollIntoView({ block: 'nearest' }); }
			else if (D.health) { well.toggle(); drawWell(); $('[data-health]')?.focus({ preventScroll: true }); }
			else if (D.span) { trends.span = D.span; press(t); if (D.span === 'live') livePlot(true); else trends.load(true); }
			else if (D.node) topo.show(D.node);
			else if (D.mode) { topo.mode = D.mode; press(t); drawTopo(); }
			else if (D.topo) { topo.toggle(D.topo); drawTopo(); }
			else if (D.act === 'evclear') news.clear().then(drawNews, fail);
			else if (D.act === 'evall') { news.showAll(); drawNews(); }
			else if (D.act === 'fix' && cur) device.fixDialog(cur, devices, m => { okay(m); setTimeout(() => { if (S.dev === cur.mac) draw(); }, 400); }, fail);
			else if (D.act === 'wake' && cur) { t.disabled = true; device.wake(cur.mac).then(() => okay(`已向 ${cur.name} 发送唤醒信号。设备要支持并开启网络唤醒才会开机`), fail).then(() => { t.disabled = false; }); }
			else if (D.act === 'conf') go('conf');
			else if (D.rule) editRule(D.rule);
			else if (D.act === 'addrule') editRule('', S.dev);
			else if (D.act === 'back') go('devs');
			else if (D.act === 'more') loadRecords(true);
			else if (D.act === 'save') save();
			else if (D.act === 'reset') { cfg = readCfg(); S.dirty = false; draw(); }
		});
		root.addEventListener('keydown', e => {
			if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button]')) { e.preventDefault(); e.target.click(); }
		});
		let timer;
		root.addEventListener('input', e => {
			const t = e.target;
			if (t.dataset.cfg) {
				cfg[t.dataset.cfg] = t.type === 'checkbox' ? t.checked : t.value;
				S.dirty = true;
				$('#dirty').textContent = '有未保存的修改';
			}
			else if (t.dataset.toggle) toggleRule(t);
			else if (t.id === 'dq') { S.q = t.value; $('#dl').innerHTML = devRows(); }
			else if (t.id === 'fq') { S.fq = t.value; $('#fl').innerHTML = flowRows(); }
			else if (t.id === 'fd') { S.fd = t.value; $('#fl').innerHTML = flowRows(); }
			else if (t.id === 'lc') { S.lc = t.value; $('#ll').innerHTML = logRows(); }
			else if (t.id === 'ld') { S.ld = t.value; loadRecords(); }
			else if (t.id === 'lq') { S.lq = t.value; clearTimeout(timer); timer = setTimeout(() => loadRecords(), 300); }
			else if (t.id === 'dt') { const d = devices.find(x => x.mac === S.dev); if (d) setDev(d, 'type', t.value); }
			else if (t.id === 'dv') { const d = devices.find(x => x.mac === S.dev); if (d) setDev(d, 'via', t.value); }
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
