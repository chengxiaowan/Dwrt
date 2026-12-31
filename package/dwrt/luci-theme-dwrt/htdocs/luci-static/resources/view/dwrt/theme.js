'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require fs';
'require request';
'require ui';

/*
 * 主题设置：登录页的图片和文字，存在 uci 的 luci.dwrt。
 * 选项不存在时用默认文字，值为 - 时不显示；页面上对应「默认文字」和「清空」。
 * 默认文字要与 ucode/template/themes/dwrt/sysauth.ut 一致。
 */

const callBoard = rpc.declare({ object: 'system', method: 'board' });

const zh = /^zh/.test(document.documentElement.lang);
const TEXTS = [
	[ 'login_name', '左上角名称', null ],
	[ 'login_tag', '小标签', 'Fiber · Router · Mesh' ],
	[ 'login_title', '大标题', zh ? '家里的网络，从这里开始' : 'Your home network starts here' ],
	[ 'login_desc', '描述', zh ? '光猫、路由和组网，都在这一台设备上管理。' : 'Manage fiber, routing and mesh on one device.' ],
	[ 'login_welcome', '面板标题', zh ? '欢迎回来' : 'Welcome back' ],
	[ 'login_hint', '面板说明', _('Please enter your username and password.') ]
];
/* 上传的图片放在升级时会保留的目录，主题目录里有一个指向它的链接 */
const FILE = '/etc/luci-uploads/dwrt-login-bg.jpg', FILE_URL = '/luci-static/dwrt/login-bg.jpg';
const isUploaded = v => String(v ?? '').split('?')[0] === FILE_URL;
const isPhoto = v => /^(https?:\/)?\//.test(v ?? '');

/* 缩到最长边 2560 并转成 JPEG：省空间，也会去掉照片里的定位等信息 */
async function toJpeg(file) {
	const url = URL.createObjectURL(file), img = new Image();
	try {
		img.src = url;
		await img.decode().catch(() => { throw new Error('浏览器打不开这个文件，请换成 JPG、PNG 或 WebP 图片'); });
		const scale = Math.min(1, 2560 / Math.max(img.naturalWidth, img.naturalHeight));
		const canvas = E('canvas', { 'width': Math.round(img.naturalWidth * scale), 'height': Math.round(img.naturalHeight * scale) });
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#fff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .86));
		if (!blob)
			throw new Error('图片转换失败');
		return blob;
	}
	finally {
		URL.revokeObjectURL(url);
	}
}

async function upload(file) {
	const data = new FormData();
	data.append('sessionid', rpc.getSessionID());
	data.append('filename', FILE);
	data.append('filemode', '0644');
	data.append('filedata', await toJpeg(file), 'login-bg.jpg');
	const res = await request.post(`${L.env.cgi_base}/cgi-upload`, data, { timeout: 0 });
	const reply = res.ok ? res.json() : null;
	if (!reply || reply.failure)
		throw new Error(reply?.message ?? `路由器返回 ${res.status}`);
	/* 换图后地址跟着变，浏览器才不会用旧缓存 */
	return `${FILE_URL}?v=${Date.now().toString(36)}`;
}

/* 与登录页共用样式，按电脑或手机的尺寸画好再整体缩小 */
function renderPreview() {
	const part = {
		login_name: E('div', { 'class': 'dw-hero-name' }),
		login_tag: E('span', { 'class': 'dw-hero-tag' }),
		login_title: E('p', { 'class': 'dw-hero-title' }),
		login_desc: E('p', { 'class': 'dw-hero-desc' }),
		login_welcome: E('h1'),
		login_hint: E('p', { 'class': 'dw-login-sub' })
	};
	const photo = E('img', { 'class': 'dw-photo', 'alt': '', 'referrerpolicy': 'no-referrer', 'load': ev => ev.target.classList.add('dw-loaded') });
	const page = E('div', { 'class': 'dw-split' }, [
		E('div', { 'class': 'dw-hero' }, [ photo, part.login_name, E('div', { 'class': 'dw-hero-text' }, [ part.login_tag, part.login_title, part.login_desc ]) ]),
		E('div', { 'class': 'dw-login' }, E('div', { 'class': 'dw-login-form' }, [
			E('img', { 'src': '/luci-static/dwrt/logo.svg', 'alt': '', 'width': 68, 'height': 68 }),
			part.login_welcome, part.login_hint,
			E('i', { 'class': 'dw-preview-input' }), E('i', { 'class': 'dw-preview-input' }), E('i', { 'class': 'dw-preview-input dw-preview-btn' })
		]))
	]);
	const box = E('div', { 'class': 'dw-preview', 'role': 'img', 'aria-label': '登录页预览' }, page);

	new ResizeObserver(() => {
		const full = page.offsetWidth;
		if (full)
			box.style.setProperty('--scale', box.clientWidth / full);
	}).observe(box);

	return {
		node: box,
		text: (name, value) => { part[name].textContent = value; part[name].hidden = !value; },
		photo: url => {
			if (photo.getAttribute('src') === url)
				return;
			photo.classList.remove('dw-loaded');
			isPhoto(url) ? photo.setAttribute('src', url) : photo.removeAttribute('src');
		}
	};
}

return view.extend({
	load() {
		return Promise.all([ callBoard().catch(() => ({})), uci.load('luci') ]);
	},

	render([ board ]) {
		if (!uci.get('luci', 'dwrt'))
			uci.add('luci', 'theme', 'dwrt');

		const hostname = board.hostname || 'Dwrt';
		const m = new form.Map('luci', '主题设置', '修改登录页的图片和文字，保存并应用后，下次打开登录页生效。');
		const s = m.section(form.NamedSection, 'dwrt', 'theme', '登录页', '这些内容不登录就能看到，不要写密码、电话等私人信息。');
		const opts = {};

		const bg = s.option(form.Value, 'login_bg', '图片地址', '上传图片后会自动填好，也可以填图片网址。留空则显示渐变色。填外部网址时，每次打开登录页，浏览器都会访问该网站。');
		bg.placeholder = 'https://example.com/photo.webp';
		bg.validate = (sid, value) => !value || isPhoto(value) || '请填写以 http://、https:// 或 / 开头的地址';
		/* 不再用上传的图片时删掉文件，否则凭地址还能打开 */
		const discard = value => isUploaded(uci.get('luci', 'dwrt', 'login_bg')) && !isUploaded(value)
			? fs.remove(FILE).catch(e => ui.addNotification(null, E('p', {}, [ `没能删除旧图片：${e.message}` ]), 'warning')) : null;
		bg.write = (sid, value) => Promise.resolve(discard(value)).then(() => uci.set('luci', sid, 'login_bg', value));
		bg.remove = sid => Promise.resolve(discard('')).then(() => uci.unset('luci', sid, 'login_bg'));

		const picker = E('input', { 'type': 'file', 'accept': 'image/*' });
		const pick = s.option(form.Button, '_upload', ' ', '图片存在路由器里，升级固件时保留。新上传的会替换上一张。');
		pick.inputtitle = '上传图片';
		pick.onclick = () => { picker.value = ''; picker.click(); };
		picker.addEventListener('change', async () => {
			const file = picker.files[0], button = document.querySelector('[data-name="_upload"] button');
			if (!file)
				return;
			button.disabled = true;
			button.textContent = '正在上传…';
			try {
				bg.getUIElement('dwrt').setValue(await upload(file));
				update(true);
			}
			catch (e) {
				ui.addNotification(null, E('p', {}, [ `图片没有上传成功：${e.message}` ]), 'danger');
			}
			button.disabled = false;
			button.textContent = '上传图片';
		});

		for (const [ name, title, preset ] of TEXTS) {
			const o = opts[name] = s.option(name === 'login_desc' ? form.TextValue : form.Value, name, title);
			if (preset === null) {
				o.placeholder = hostname;
				o.description = '留空则显示主机名。';
				continue;
			}
			if (name === 'login_desc') {
				o.rows = 3;
				o.wrap = true;
				o.description = '可以换行。';
			}
			o.load = sid => {
				const value = uci.get('luci', sid, name);
				return value == null ? preset : value === '-' ? '' : value.replace(/\\n/g, '\n');
			};
			o.write = (sid, value) => value === preset ? uci.unset('luci', sid, name) : uci.set('luci', sid, name, value);
			o.remove = sid => { if (uci.get('luci', sid, name) !== '-') uci.set('luci', sid, name, '-'); };
		}

		const reset = s.option(form.Button, '_reset', ' ', '清空某一项，登录页就不显示它。');
		reset.inputtitle = '恢复默认文字';
		reset.onclick = () => {
			for (const [ name, , preset ] of TEXTS)
				opts[name].getUIElement('dwrt').setValue(preset ?? '');
			update(true);
		};

		/* 预览用的是本主题的样式，用别的主题打开时不显示 */
		const preview = /\/dwrt$/.test(L.env.media ?? '') ? renderPreview() : null;
		const update = photo => {
			if (!preview)
				return;
			for (const [ name ] of TEXTS)
				preview.text(name, (opts[name].formvalue('dwrt') ?? '').trim() || (name === 'login_name' ? hostname : ''));
			if (photo)
				preview.photo(bg.formvalue('dwrt') ?? '');
		};

		/* 保存后表单会整个重画，每次都要把预览放回去；控件挂到页面上之后才能读到值 */
		const renderContents = m.renderContents;
		m.renderContents = function(...args) {
			return Promise.resolve(renderContents.apply(this, args)).then(node => {
				if (preview) {
					node.querySelector('.cbi-section-node')?.before(preview.node);
					window.requestAnimationFrame(() => update(true));
				}
				return node;
			});
		};

		return m.render().then(node => {
			node.addEventListener('input', () => update(false));
			node.addEventListener('change', () => update(true));
			return node;
		});
	}
});
