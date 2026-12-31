#!/usr/bin/env python3
"""生成发布说明中的更新内容，与 G100S-17N3 有关的改动排在前面。

用法: changelog.py <起始提交> <结束提交>
"""
import re
import subprocess
import sys

UPSTREAM = 'https://github.com/fxfall/ZWRT'
DOWNSTREAM = 'https://github.com/chengxiaowan/Dwrt'
MAX_ITEMS = 40     # 每组最多列出的条数
MAX_CHARS = 60000  # GitHub 发布说明的上限是 125000 字符

DEVICE, PON, DRIVER, WIFI, SYSTEM, DWRT, OTHER = range(7)
TITLES = {
    DEVICE: 'G100S-17N3 机型',
    PON: '光口（PON）',
    DRIVER: '驱动、内核与硬件加速',
    WIFI: 'Wi-Fi',
    SYSTEM: '系统与已安装的插件',
    DWRT: 'Dwrt 定制',
}

# 从上到下匹配，先匹配到的生效；都不匹配的归入 OTHER。
RULES = [(re.compile(pattern), group) for pattern, group in [
    (r'^\.github/|^dwrt/|^package/dwrt/|^CLAUDE\.md$', DWRT),
    (r'^docs/|\.md$', OTHER),
    (r'g100s?-(17n3|thermal)', DEVICE),
    (r'^target/linux/zte/(files/.*/dts/.*\.dts$|image/boards/|image/sr|sr\d)', OTHER),
    (r'^target/linux/zte/.*[-_]pon[-_.]|^package/zte/(zte-pon-tools|luci-app-zte-pon)/', PON),
    (r'^target/linux/(zte|generic)/|^package/kernel/(linux|nnp)/|^package/firmware/zte/'
     r'|^package/utils/nnp-ctl/|^package/zte/(npu-qos|zx-sec-ctl)/', DRIVER),
    (r'^package/kernel/(mt76|mac80211|zte-nnp-wed)/|^package/network/services/hostapd/'
     r'|^package/network/config/wifi-scripts/|^package/zte/zte-wlan-caldata/', WIFI),
    (r'^package/zte/(zte-core|zte-audit|luci-app-zte-audit|sqm-npu-policy|luci-app-zte-sqm'
     r'|zte-fttrd|luci-app-zte-fttr)/', SYSTEM),
    (r'^package/(base-files|system|emortal|libs|network|utils)/|^feeds\.conf\.default$', SYSTEM),
]]


def classify(files):
    """一个提交涉及多个分组时，取最靠前的一组。"""
    groups = []
    for name in filter(None, files):
        groups.append(next((g for rule, g in RULES if rule.search(name)), OTHER))
    return min(groups, default=OTHER)


def item(commit, subject, repo):
    # 标题来自上游，转义后再写入，避免 @ 到无关的人或打乱排版。
    subject = re.sub(r'([\\`*_\[\]<>|~])', r'\\\1', subject).replace('@', '@\u200b')
    # 上游提交里的编号属于上游仓库，不转换会链接到本仓库的同号 PR。
    subject = re.sub(r'#(\d+)', rf'[#\1]({repo}/issues/\1)', subject)
    return f'- {subject} ([{commit[:10]}]({repo}/commit/{commit}))'


def section(items):
    lines = items[:MAX_ITEMS]
    if len(items) > MAX_ITEMS:
        lines = lines + [f'- 另有 {len(items) - MAX_ITEMS} 项未列出']
    return '\n'.join(lines)


def main():
    base, head = sys.argv[1:3]
    log = subprocess.run(
        ['git', '-c', 'core.quotePath=false', 'log', '--no-merges', '--no-renames',
         '--name-only', '--format=%x01%H%x02%s', f'{base}..{head}'],
        check=True, capture_output=True, text=True, encoding='utf-8', errors='replace').stdout
    groups = {}
    for entry in log.split('\x01')[1:]:
        header, _, files = entry.partition('\n')
        commit, _, subject = header.partition('\x02')
        group = classify(files.split('\n'))
        repo = DOWNSTREAM if group == DWRT else UPSTREAM
        groups.setdefault(group, []).append(item(commit, subject, repo))

    out = ['### 更新内容']
    if not groups:
        out.append('与上一版相比没有代码改动。')
    elif set(groups) <= {DWRT, OTHER}:
        out.append('上游没有影响本机功能的改动。')
    for group, title in TITLES.items():
        if group in groups:
            out.append(f'**{title}**\n\n{section(groups[group])}')
    if OTHER in groups:
        items = groups[OTHER]
        out.append(f'<details><summary>其他机型、未安装的插件和文档（{len(items)} 项）</summary>\n\n'
                   f'{section(items)}\n\n</details>')
    text = '\n\n'.join(out)
    if len(text) > MAX_CHARS:
        text = '### 更新内容\n\n改动较多，请查看提交记录。'
    print(text)


if __name__ == '__main__':
    main()
