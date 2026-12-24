'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require ui';
'require dwrt.util as util';

/*
 * 固件更新页。接口与流程沿用 luci-app-fwupdate，只重做显示，并改正两处
 * 与 G100S 不符的内容：没有备用系统分区；不保留配置时的默认地址是 10.0.10.1。
 */

const decl = (method, params) => rpc.declare({ object: 'luci.fwupdate', method, params: params ?? [], expect: { '': {} } });
const callStatus = decl('status'), callCheck = decl('check'), callDownload = decl('download'), callCancel = decl('cancel');
const callUpgrade = decl('upgrade', [ 'keep' ]), callIgnore = decl('ignore', [ 'revision' ]);

const { esc, n0, size, pad } = util;

const short = r => String(r ?? '').split('-')[0] || '未知';
const when = t => {
	const d = new Date(typeof t === 'number' ? t * 1000 : t);
	return !t || isNaN(d) ? '—' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fail = (what, e) => ui.addNotification(null, E('p', {}, [ `${what}：${e?.message ?? e ?? '未知错误'}` ]), 'danger');
const button = (cls, text, click) => E('button', { 'type': 'button', 'class': `btn cbi-button ${cls}`, 'click': click }, [ text ]);

const DONE = '<path d="m5 12.500 4.500 4.500L19 7.500"/>', DOWN = '<path d="M12 4v11M7.500 11 12 15.500 16.500 11M5 20h14"/>', ASK = '<path d="M12 7v6M12 17h.01"/>';
const STATE = {
	available: [ DOWN, r => `有新固件 ${r}`, '' ],
	ignored: [ DOWN, r => `有新固件 ${r}`, '你选择了不再提醒这个版本' ],
	current: [ DONE, () => '已是最新固件', '' ],
	newer: [ DONE, () => '当前固件比最新发布版还新', '' ],
	different: [ ASK, () => '与发布版不是同一次编译', '版本号相同，但内容可能有差别' ],
	unchecked: [ ASK, () => '还没有检查过更新', '' ]
};
const UNKNOWN = [ ASK, () => '无法判断是否需要更新', '当前固件或发布版缺少可以比较的版本号' ];

/* 只支持发布说明里会出现的 Markdown；其余内容按纯文本显示 */
function inline(s) {
	const re = /\\([\\`*_[\]<>|~])|\[((?:\\.|[^\]\\])+)\]\((https:\/\/[^\s)]+)\)|\*\*(.+?)\*\*|`([^`]+)`/g;
	let out = '', at = 0;
	for (const m of s.matchAll(re)) {
		out += esc(s.slice(at, m.index));
		at = m.index + m[0].length;
		out += m[1] ? esc(m[1]) : m[2] ? `<a href="${esc(m[3])}" target="_blank" rel="noreferrer">${inline(m[2])}</a>` : m[4] ? `<b>${inline(m[4])}</b>` : `<code>${esc(m[5])}</code>`;
	}
	return out + esc(s.slice(at));
}
function markdown(text) {
	let out = '', list = [], para = [], open = 0;
	const flush = () => {
		if (list.length) out += `<ul>${list.map(x => `<li>${inline(x)}</li>`).join('')}</ul>`;
		if (para.length) out += `<p>${para.map(inline).join('<br>')}</p>`;
		list = [];
		para = [];
	};
	for (const raw of String(text).split(/\r?\n/)) {
		const l = raw.trim();
		let m;
		if ((m = /^#{1,6}\s+(.*)$/.exec(l))) { flush(); out += `<h4>${inline(m[1])}</h4>`; }
		else if ((m = /^<details><summary>(.*?)<\/summary>$/.exec(l))) { flush(); out += `<details><summary>${inline(m[1])}</summary>`; open++; }
		else if (l === '</details>') { flush(); if (open) { out += '</details>'; open--; } }
		else if ((m = /^[-*]\s+(.*)$/.exec(l))) { if (para.length) flush(); list.push(m[1]); }
		else if (!l) flush();
		else { if (list.length) flush(); para.push(l); }
	}
	flush();
	return out + '</details>'.repeat(open);
}

return view.extend({
	/* 保存按钮放在设置卡片里，不用页面底部那一栏 */
	addFooter() {
		return null;
	},

	load() {
		return Promise.all([ callStatus(), uci.load('fwupdate') ]);
	},

	render([ first ]) {
		const root = util.root('nc-home nc-fw'), $ = s => root.querySelector(s);
		/* 页面底部的保存按钮会查找 .cbi-map，这里只应找到下面的设置表单 */
		root.classList.remove('cbi-map');
		const handler = fn => ui.createHandlerFn(this, fn);
		const reload = () => callStatus().then(draw);

		function draw(st) {
			const rel = st.release, img = rel?.image, known = STATE[st.update], [ ic, title, note ] = known ?? UNKNOWN;
			const can = st.update === 'available' || st.update === 'ignored', dl = st.download?.state;
			const facts = [
				[ '当前版本', short(st.firmware?.revision) ], [ '最新版本', img ? short(img.parsed?.revision) : '—' ],
				[ '发布时间', when(rel?.published) ], [ '固件大小', img ? size(n0(img.size)) : '—' ]
			];
			root.innerHTML = `<h2>固件更新</h2><section class="cbi-section"><div class="fw-top"><span class="ic"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg></span><div class="fw-t"><h3>${esc(title(short(img?.parsed?.revision)))}</h3><div class="mut sm">${note ? `${note} · ` : ''}上次检查：${st.checked ? when(st.checked) : '从未'}</div></div><div class="fw-act"></div></div>
${st.error ? `<p class="fw-err">上次检查失败：${esc(st.error)}</p>` : ''}<div class="facts">${facts.map(([ k, v ]) => `<div><span class="mut sm">${k}</span><b class="num">${esc(v)}</b></div>`).join('')}</div></section>
${rel ? `<section class="cbi-section"><div class="hd"><h3>更新说明</h3>${/^https:\/\//.test(rel.url) ? `<a class="link" href="${esc(rel.url)}" target="_blank" rel="noreferrer">在 GitHub 上查看</a>` : ''}</div><div class="md">${rel.notes ? markdown(rel.notes) : '<p class="mut">这个版本没有填写说明</p>'}</div>${img ? `<details class="fw-file"><summary>文件信息</summary><dl><div><dt class="mut">文件名</dt><dd>${esc(img.name)}</dd></div><div><dt class="mut">SHA-256</dt><dd>${esc(img.sha256 ?? '—')}</dd></div></dl></details>` : ''}</section>` : ''}`;

			const act = $('.fw-act');
			if (st.update === 'available')
				act.append(button('cbi-button-neutral', '不再提醒', handler(() => callIgnore(img.parsed.revision).then(reload).catch(e => fail('操作失败', e)))));
			else if (st.update === 'ignored')
				act.append(button('cbi-button-neutral', '恢复提醒', handler(() => callIgnore('').then(reload).catch(e => fail('操作失败', e)))));
			act.append(button(can ? 'cbi-button-neutral' : 'cbi-button-action', '检查更新', handler(() => callCheck().then(draw).catch(e => fail('检查失败', e)))));
			if (can)
				act.append(button('cbi-button-action important', dl === 'ready' ? '安装' : dl === 'downloading' || dl === 'verifying' ? '继续安装' : '下载并安装', () => confirm(img)));
		}

		function confirm(img) {
			const keep = E('input', { 'type': 'checkbox', 'checked': true });
			ui.showModal(`安装固件 ${short(img.parsed.revision)}`, [
				E('p', {}, [ `将下载 ${size(n0(img.size))} 的固件，校验无误后写入闪存并自动重启，期间会断网几分钟。` ]),
				E('p', { 'class': 'alert-message warning' }, [ '这台设备没有备用系统分区。写入过程中断电可能导致无法启动，请先备份配置，并在能接触到设备时升级。' ]),
				E('p', {}, [ E('label', {}, [ keep, ' 保留现有配置' ]) ]),
				E('div', { 'class': 'button-row' }, [
					button('cbi-button-neutral', '取消', ui.hideModal), ' ',
					button('cbi-button-action important', '下载并安装', handler(() => download(keep.checked)))
				])
			], 'cbi-modal');
		}

		function download(keep) {
			const text = E('p', { 'class': 'spinning' }, [ '正在开始下载…' ]), fill = E('div', { 'style': 'width:0%' }), bar = E('div', { 'class': 'cbi-progressbar', 'title': '0%' }, [ fill ]);
			let stopped = false;
			ui.showModal('正在下载固件', [ text, bar, E('div', { 'class': 'button-row' }, [
				button('cbi-button-neutral', '取消', handler(() => { stopped = true; return callCancel().then(ui.hideModal).then(reload); }))
			]) ], 'cbi-modal');

			const poll = st => {
				const dl = st.download ?? {};
				if (stopped)
					return;
				if (dl.state === 'ready')
					return install(keep);
				if (dl.state !== 'downloading' && dl.state !== 'verifying') {
					ui.hideModal();
					fail('下载失败', dl.error);
					return draw(st);
				}
				const pct = dl.state === 'verifying' ? 100 : dl.size ? Math.min(100, Math.floor(n0(dl.received) / dl.size * 100)) : 0;
				text.textContent = dl.state === 'verifying' ? '正在校验文件…' : `已下载 ${size(n0(dl.received))}，共 ${size(n0(dl.size))}`;
				fill.style.width = `${pct}%`;
				bar.title = `${pct}%`;
				return new Promise(r => setTimeout(r, 2000)).then(callStatus).then(poll);
			};
			return callDownload().then(poll).catch(e => { ui.hideModal(); fail('下载失败', e); });
		}

		function install(keep) {
			ui.showModal('正在安装固件', [ E('p', { 'class': 'spinning' }, [ '正在检查固件…' ]) ], 'cbi-modal');
			return callUpgrade(keep).then(res => {
				if (res.result !== 0) {
					ui.hideModal();
					return fail('固件没有安装', res.message);
				}
				ui.showModal('正在安装固件', [ E('p', { 'class': 'spinning' }, [ `正在写入闪存，请不要断电。完成后会自动重启并重新连接${keep ? '' : '，新地址是 10.0.10.1'}。` ]) ], 'cbi-modal');
				ui.awaitReconnect(...(keep ? [ window.location.host ] : [ window.location.host, '10.0.10.1' ]));
			}).catch(e => { ui.hideModal(); fail('固件没有安装', e); });
		}

		const m = new form.Map('fwupdate'), s = m.section(form.NamedSection, 'main', 'fwupdate', '更新设置');
		let o = s.option(form.Flag, 'auto_check', '自动检查', '每天检查一次，有新固件时在概览页提示，不会自动安装。');
		o.default = '1';
		o.rmempty = false;
		o = s.option(form.Value, 'repo', '固件仓库', '从这个 GitHub 仓库的正式发布版获取更新。');
		o.placeholder = 'chengxiaowan/Dwrt';
		o = s.option(form.Value, 'mirror', '下载镜像', '直连 GitHub 较慢时使用，结尾的 / 不能省略，留空则直连。文件仍会按 GitHub 公布的 SHA-256 校验。');
		o.placeholder = 'https://gh-proxy.com/';
		o = s.option(form.Value, 'proxy', '代理', '检查和下载时使用的 HTTP 代理，格式如 http://10.0.10.2:7890，一般留空。');
		o.placeholder = '未使用';

		draw(first);
		return m.render().then(node => {
			(node.querySelector('.cbi-section') ?? node).append(E('div', { 'class': 'fw-save' }, [
				button('cbi-button-neutral', '复位', handler(ev => this.handleReset(ev))),
				button('cbi-button-action important', '保存并应用', handler(ev => this.handleSaveApply(ev, '0')))
			]));
			return E('div', { 'class': 'nc-fwpage' }, [ util.css(), root, node ]);
		});
	}
});
