# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概况

Dwrt 是 [fxfall/ZWRT](https://github.com/fxfall/ZWRT) 的下游 fork。ZWRT 基于 ImmortalWrt `openwrt-25.12`（Linux 7.3），面向中兴 ZX279133 / ZX279132 / ZX279131 / ZX279128S 路由器和 10G 光猫。主线分支是 `next`。

- `.github/workflows/dwrt-daily.yml` 在推送到 `next` 时构建并发布 G100S-17N3 固件（正式版，标为 Latest）；只改文档时不触发。**上游同步是手动的**：上游主线是 `master`（2026-12-30 重建，NNP 架构）。最后合并的上游提交写在该 workflow 的 `UPSTREAM` 中，合并新的上游提交后要同步更新；合并前先确认它仍在上游历史里。始终保留本仓库自己的 `.github/`。改动上游已有文件时要尽量小。
- `dwrt-g100s.yml` 在 runner 里临时把 `zte_g100s-17n3.mk` 的 `IMAGES :=` 改成 `sysupgrade.bin`，并逐行校验该 profile 的几个字段。仓库里的 `.mk` 仍是仅内存版；修改这个文件时要同步检查该 workflow。

- `dwrt/` 是本仓库自己的定制：`g100s-17n3.config` 设置固件名称和额外软件包，`files/` 覆盖到固件根文件系统。两者都由 `dwrt-g100s.yml` 使用，配置中未生效的行会让编译失败。不要改名为 `configs/`，CI 门禁会拒绝。
- `dwrt/oaf-rules.src` 是内置的应用识别规则，`dwrt-g100s.yml` 把它编译到固件的 `/usr/share/dwrt/oaf.db`，首次开机由 `95-dwrt-oaf` 安装到 `/etc/sqm-npu/oaf.db`；用户自己上传过的规则库不覆盖。应用图标是第三方商标，不得放进仓库或固件。
- 新生成的 Wi-Fi 默认关闭并以固件名命名：`dwrt-g100s.yml` 编译时修改 runner 中的 `mac80211.uc`，仓库文件不变。
- OTA 使用 `fwupdate`：读取本仓库 Releases 中的 Latest 正式版，按 `.bin` 文件名末尾的 `r<提交数>-<哈希>` 与 `DISTRIB_REVISION` 比较新旧，并要求文件名里有完整机型名 `zte_g100s-17n3`。因此不要改这个命名，也不要改写 `next` 的历史。自动发布的都是 Latest 正式版，未经真机测试，发布后 OTA 就会提示更新，但不会自动安装；发现某版有问题时，把它改回预发布版即可停止推送。
- 发布说明里的更新内容由 `dwrt/changelog.py` 按文件路径分组，对比的是上一个发布标签。`dwrt/g100s-17n3.config` 增减上游插件时，同步调整其中的 `RULES`。
- 日常改动在 `dev` 分支进行，再通过 PR 合并到 `next`。`dev` 不编译固件；合并到 `next` 后由 `dwrt-daily.yml` 调用 `dwrt-g100s.yml` 编译并发布 Release；单独手动运行 `dwrt-g100s.yml` 只编译，不发布。固件只用 GitHub Actions 编译，不在本地编译。

## 构建

完整构建需要 Linux 宿主机（依赖列表见 `docs/build-and-packages/build-guide.md`）。

```bash
./scripts/feeds update -a && ./scripts/feeds install -a

cat > .config <<'EOF'
CONFIG_TARGET_zte=y
CONFIG_TARGET_zte_zx279133=y
CONFIG_TARGET_zte_zx279133_DEVICE_star_sg350h=y
EOF
make defconfig
make download -j$(nproc)
make -j$(nproc)          # 失败后用 make -j1 V=s 定位
```

- ZX279132 机型使用 `zte/zx279132` 子目标。另外两个目标的前缀是 `CONFIG_TARGET_zx279131_generic_DEVICE_*` 和 `CONFIG_TARGET_zx279128_generic_DEVICE_*`。
- 产物在 `bin/targets/<target>/<subtarget>/`。`IMAGES :=` 的机型只产出 initramfs，这是有意设计。
- SR7420 的 `sysupgrade.bin` 需要通过 `SR7420_UBOOT_BIN=` 和 `SR7420_HEADER_BIN=` 传入仓库外的文件，缺少时会跳过该产物。

局部构建：

```bash
make package/zte/zte-pon-tools/{clean,compile} V=s     # 单个包
make target/linux/{clean,prepare} QUILT= V=s           # 检查补丁栈，输出中不得有 offset / fuzz
make target/linux/compile -j$(nproc) V=s               # 内核、DTB、内核模块
```

## 检查与测试

CI 门禁 `zwrt-ci-gate.yml` 分两步：静态检查（补丁 hunk 计数、profile 与 DTS 对应关系、禁用符号），然后以 `-F0` 应用全部补丁、编译全部 DTB，并对每个机型跑 `make defconfig`。它只覆盖 `target/linux/zte`，**不检查 zx279131 和 zx279128**。

静态检查可以直接在本地运行，不需要构建环境：

```bash
sed -n '/static-hygiene/,/^  kernel-0/p' .github/workflows/zwrt-ci-gate.yml \
  | awk "/python3 - <<'PY'/{f=1;next} /^          PY\$/{f=0} f" | sed 's/^          //' | python3 -
```

主机侧单元测试（C，启用 ASAN/UBSAN）：

```bash
sh package/zte/zte-pon-tools/tests/run_tests.sh
make -C package/fxfall/zmesh/zmesh -f Makefile.standalone test
make -C package/fxfall/zmesh-agent/zmesh-agent -f Makefile.standalone test
```

- `Makefile.standalone` 没有单测目标，遇到第一个失败就停止。跑单个测试时，从 `test` 目标中复制对应的 `$(CC)` 命令；各测试的 `-DZMESH_BUILTIN_MOD_*` 和源文件列表不同，不能混用。
- zmesh 的 `test_zmesh_roam_m5` 需要 `staging_dir/host*/bin/ucode`，未构建过的树上必然断言失败。
- zmesh-agent 的 `test_qwrt_qcom` 在 macOS 上会断言失败（原因未查明），它后面的测试需要单独运行。
- `zte-fwslot/test/run*.sh` 需要真实固件包和 LD_PRELOAD 垫片，参数见脚本头部。

真机验收运行 `zwrt-ppu-selftest --all`，要求 `FAIL=0`。

## 架构

### 目标平台

| 目标 | SoC | 数据面 |
| :--- | :--- | :--- |
| `target/linux/zte` | ZX279133（双核 A53）、ZX279132（四核 A53） | NPU（NNP 驱动 + 预编译微码） |
| `target/linux/zx279131` | ZX279131（arm64） | 独立 PP/SW，TC flower 卸载，无 NPU |
| `target/linux/zx279128` | ZX279128S（ARMv7 A9） | 独立 PPE，TC flower 卸载 |

三个目标各有自己的 `patches-7.3/`，部分补丁同名：有的内容相同，有的已经分化（如 `100-clk`、`120-gpio`）。修复公共外设驱动时要逐个目标核对，不能直接覆盖。

### 硬件转发（zte 目标，NNP）

流量走三级路径：L1 NPU 直通 → L2 内核软件 flowtable 兜底 → L3 CPU。

- **`package/kernel/nnp`**：统一驱动 `nnp.ko`（`kmod-nnp`，GPL-2.0），覆盖有线、PON、SQM 和流表。源码是普通文件，不再以内核补丁形式存在。用户态接口是 `/dev/nnp`，定义在 `zte/nnp_uapi.h`。
- **`package/firmware/zte`**：预编译微码 `nnp.bin`、`nnp-eth.bin`（`nnp-firmware`）。微码源码和工具链不公开；许可只允许非商用、原样再分发，且要附带 `LICENSE.nnp-firmware`。
- **`package/kernel/zte-nnp-wed`**：mt76 无线硬件卸载，预留内存由设备树的 `woe_ddr_reserved` 描述。
- **`package/utils/nnp-ctl`**：诊断工具；自检用 `zwrt-ppu-selftest` 和 `nnp_direct_ft_selftest.sh`。
- `patches-7.3/` 中仍有内核 flowtable（`3xx-netfilter-*`）和外设驱动的补丁。

### 机型定义

一个机型由两个自动通配加载的文件组成：

- `target/linux/zte/files/arch/arm64/boot/dts/zte/<soc>-<vendor>-<model>.dts`
- `target/linux/zte/image/boards/community/<vendor>_<model>.mk`

基类模板在 `image/pon-onus.mk`，按原厂 U-Boot 的引导方式选择。网口和 LED 由设备树的 `label`、`aliases` 自动发现，不要在 `02_network`、`01_leds` 或 `image/Config.in` 中加单机型分支。

### 用户态

- `package/zte/`：硬件相关工具和 LuCI。`zte-core` 提供 `libztecore.a` 与自检工具；`zte-client-limits`、`zte-wan-ports` 的源码也在它的目录里。PON 协议栈在 `zte-pon-tools`（`zte-pond`、`zte-ponctl`、`zte-pon-calibrate`），FTTR 下行在 `zte-fttrd`。
- `package/fxfall/`：与芯片关系较小的插件，包括 `zmesh`（控制端）、`zmesh-agent`、FlowProxy、Prism、Lumen。
- LuCI feed 指向 fxfall 的 fork，版本固定在 `feeds.conf.default`；改 feed 内的页面需要改那个仓库并更新 commit。

## 必须遵守的规则

完整规范见 `docs/development/new-device-and-pr-guide.md`，动内核补丁、微码或机型前先读。

- **补丁**：必须 0 offset、0 fuzz。修复已有驱动时，把改动折叠回引入该代码的宿主补丁，并刷新下游补丁；不要在栈顶新增 `7xx-fix-*`。手改补丁后要修正 `@@` 计数。
- **设备树**：`.dts` / `.dtsi` 不得放进补丁。
- **闪存安全**：原厂引导、光校准、无线校准分区必须 `read-only`，偏移以该机型实机的 `/proc/mtd` 为准，不得照抄其他机型。未经真机验证写闪存和回退的机型保持 `IMAGES :=`。
- **`SUPPORTED_DEVICES`** 只写单板 compatible，不写 `zte,zx279133` 这类 SoC 级名称，防止跨机型误刷。
- **ZX279132**：原厂 U-Boot 按 64 位读取 FIT 地址，镜像要用 `fit-64bit`。
- **USB**：没有 USB 口的机型要显式禁用 `&usb2`、`&usb3`，否则会占用 PPU 指令槽。
- **微码**：不修改预编译微码。外挂指令槽通过 `nnp_ext_api.h` 动态申请，规范见 `new-device-and-pr-guide.md` 第四节。
- **驱动通用性**：C 代码中不得按具体机型 compatible 特判，用设备树属性表达差异。
- **软件包**：不得跨包复制源码；常驻守护和热路径工具不得链接 `libm`；硬件专属包不设 `DEFAULT:=y`；`target/linux/zte` 的 `FEATURES` 不加 `ubifs`。
- **不提交**：`.config`、`*.defconfig`、`configs/`、编译产物、闭源 `.ko`，以及未脱敏的 SN、LOID、MAC。

提交标题用模块前缀，例如 `zte: g7715v5: ...`、`zte-pon-tools: ...`、`zmesh: ...`。`docs/` 中的总览和规范类文档有中英两份（`*.md` 与 `*.en.md`），修改时同步更新；单机型 `ttl-flash-*.md` 只有中文。
