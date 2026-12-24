# luci-theme-dwrt

安静、内容优先的 LuCI 主题：电脑用左侧栏，手机用抽屉菜单，跟随系统深浅色。

| 文件 | 说明 |
| :--- | :--- |
| `htdocs/luci-static/dwrt/base.css`、`base-mobile.css` | luci-theme-bootstrap 的原样样式（Apache-2.0，LuCI 项目），不要直接修改；LuCI 更新时整份替换 |
| `htdocs/luci-static/dwrt/dwrt.css` | 本主题的样式，叠加在 base 之上 |
| `htdocs/luci-static/resources/menu-dwrt.js` | 侧栏、抽屉和三级菜单 |
| `ucode/template/themes/dwrt/` | 页面外壳和登录页，改自 luci-theme-bootstrap |

base 取自 `feeds.conf.default` 固定的 LuCI 提交 `f912581d5a`。

登录页背景图默认不启用，用下面的命令设置，删除该选项即恢复纯色背景：

    uci set luci.dwrt=theme
    uci set luci.dwrt.login_bg='https://example.com/background.webp'
    uci commit luci

填外部地址时，每次打开登录页，浏览器都会访问该网站。
