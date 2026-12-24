# luci-theme-dwrt

安静、内容优先的 LuCI 主题：电脑用左侧栏，手机用抽屉菜单，跟随系统深浅色。

| 文件 | 说明 |
| :--- | :--- |
| `htdocs/luci-static/dwrt/base.css`、`base-mobile.css` | luci-theme-bootstrap 的原样样式（Apache-2.0，LuCI 项目），不要直接修改；LuCI 更新时整份替换 |
| `htdocs/luci-static/dwrt/dwrt.css` | 本主题的样式，叠加在 base 之上 |
| `htdocs/luci-static/resources/menu-dwrt.js` | 侧栏、抽屉和三级菜单 |
| `htdocs/luci-static/resources/view/dwrt/theme.js` | 主题设置页 |
| `ucode/template/themes/dwrt/` | 页面外壳和登录页，改自 luci-theme-bootstrap |

base 取自 `feeds.conf.default` 固定的 LuCI 提交 `f912581d5a`。

圆角只用 `dwrt.css` 开头定义的变量，不另写数值：

| 变量 | 大小 | 用在 |
| :--- | :--- | :--- |
| `--r-sheet` | 26px | 侧栏、弹窗、手机上的保存条 |
| `--r-card` | 20px | 卡片 |
| `--r-box` | 16px | 下拉菜单、提示、接口块、登录页输入框和按钮 |
| `--r-ctl` | 12px | 输入框、分段标签、气泡提示 |
| `--r-in` | 8px | 代码、小标记 |
| `--r-pill` | 胶囊形 | 按钮、开关、进度条 |
| `--r-icon` | 边长的 26% | 图标底块、应用图标 |

嵌套时，内层圆角等于外层减去内边距，例如侧栏菜单项是 `calc(var(--r-sheet) - 10px)`。`dwrt/files` 里的页面也用这些变量，并带后备值，供其他主题使用。

右上角的外观按钮可选跟随系统、浅色、深色。选择存在浏览器的 `localStorage`（`dwrt-appearance`），每台设备各自记住，登录页也按它显示。

登录页左侧放图片和文字，右侧是登录面板；手机上图片在顶部。图片和文字在「系统 → 主题设置」里改，存在 uci 的 `luci.dwrt`：

| 选项 | 内容 | 不设置时 |
| :--- | :--- | :--- |
| `login_bg` | 图片网址，或路由器网页上以 `/` 开头的地址 | 渐变色 |
| `login_name` | 左上角名称 | 主机名 |
| `login_tag`、`login_title`、`login_desc` | 左下角的小标签、大标题、描述 | 默认文字 |
| `login_welcome`、`login_hint` | 登录面板的标题和说明 | 默认文字 |

上传的图片存为 `/etc/luci-uploads/dwrt-login-bg.jpg`，升级时保留，由 `htdocs/luci-static/dwrt/login-bg.jpg` 这个链接对外提供；改用别的图片或清空后会删除。

除 `login_bg` 和 `login_name` 外，设为 `-` 则不显示。这些内容不用登录就能看到，不要写私人信息。图片填外部地址时，每次打开登录页，浏览器都会访问该网站。
