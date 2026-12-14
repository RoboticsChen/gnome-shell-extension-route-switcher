# 默认路由切换 · Route Switcher

在 GNOME Shell 50 的快速设置里，手动选择有线、Wi-Fi 或移动网络作为默认出口，也可以让扩展根据多个网页的响应时间自动选择。首次启用时由系统管理路由，选择「自动选择」或点击刷新后才开始测速。

![快速设置里的默认路由菜单，显示自动模式和两张网卡的示例响应时间](images/menu.png)

## 安装

运行环境需要 GNOME Shell 50、NetworkManager、libnm 的 GObject 绑定和 `/usr/bin/curl`。从源码构建需要 Git、Make 和 `gnome-extensions`。

```sh
git clone https://github.com/RoboticsChen/gnome-shell-extension-route-switcher.git
cd gnome-shell-extension-route-switcher
make pack
gnome-extensions install dist/route-switcher@local.shell-extension.zip
```

如果已安装旧版，在安装前用 `gnome-extensions disable route-switcher@local` 停用扩展，并把最后一条命令改为 `gnome-extensions install --force dist/route-switcher@local.shell-extension.zip`。升级沿用原有模式、网页和权重。

注销并重新登录 GNOME 后，在「扩展」中启用「默认路由切换」，或执行以下命令。

```sh
gnome-extensions enable route-switcher@local
```

## 使用

点右上角快速设置里的「默认路由」右侧箭头。勾选表示选择的模式，「当前」表示 NetworkManager 报告的实际默认网卡。按钮主体从系统默认进入自动模式，从自动或手动模式回到系统默认。

| 菜单项 | 操作 |
| --- | --- |
| 系统默认 | 恢复扩展临时调整过的路由优先级，交回 NetworkManager 管理。 |
| 自动选择 | 有两张或更多可选网卡时，立即测速，此后每 30 秒重测。 |
| 网卡名称 | 手动指定网卡。断开后等待它重连，期间由系统选择可用出口。 |
| 刷新 | 立即测速。自动模式下，这次结果也会参与切换判断。 |
| 齿轮 | 打开测速网页设置。也可执行 `gnome-extensions prefs route-switcher@local`。 |

「综合响应」是各网页首字节耗时加权、平滑后的结果，越小越快。手动或系统默认模式下，数字来自上次测速。

标记「按量」的网络包括系统推测可能计费的热点。它们也会参加测速和自动选择。切换默认路由会影响其他应用的新连接，可能消耗移动流量；已有连接可能需要重连。

## 选择网页和权重

默认使用 `baidu.com` 和 `google.com`，权重均为 1。填写域名时，扩展会用 HTTPS 请求该域名的根路径。也可填写完整的 HTTP(S) 网址来指定路径。

![设置页显示两个默认域名，各占 50%](images/preferences.png)

可添加、修改、停用或删除网页，最多 8 个，至少启用 1 个。权重为 1 到 100 的整数，只看相对大小。例如 3 和 1 对应 75% 和 25%。「等权」把所有启用项设为 1，「恢复默认」还原初始列表。点击「应用」保存。自动模式会取消旧测速、清空历史并重新测量。

请使用支持 HEAD 请求的公开 HTTP(S) 网址，不要填写含口令或令牌的链接。网址保存在本机 GSettings 中，测速时直接传给 curl。每张网卡独立访问这些网页，不经过应用层代理。

## 测量与计算

每张网卡与每个启用的网页并行测试，每组连续发送 3 次 HEAD 请求，取首字节耗时中位数。单次超时 4 秒，接受 2xx 和 3xx，不跟随跳转。失败样本按无穷大参与中位数排序，至少两次成功才算可达。首字节耗时包括 DNS、连接、TLS 和服务器处理时间。

所有网卡都访问不了的网页不参与本轮计算，其余权重重新归一化。部分网页不可达时，该网卡的对应项按 4000 ms 计算。综合延迟为加权几何平均 `exp(Σ(权重 × ln(延迟)) / Σ权重)`。首次直接采用实测值，此后取本轮 30% 加历史平滑值 70%。更换网卡、设置或选择模式时重置历史。

同一候选网卡连续两轮综合延迟比当前网卡低至少 15% 才切换。当前网卡所有网页均不可达而其他网卡可用时，本轮立即切换。全部网卡不可达时保持原路由。

## 路由和恢复

仅枚举 NetworkManager 管理、已连接且主路由表中已有默认路由的有线、Wi-Fi 和移动网络。优先测 IPv4，仅有 IPv6 时测 IPv6。按地址族分别调整现有路由，不给网卡创建它不支持的出口，不改 VPN、Tailscale、代理或 DNS 设置。策略路由、指定了独立 metric 的静态路由和应用自己的代理可能仍改变实际流量路径。

插件通过 NetworkManager 的 `GetAppliedConnection` 和 `Reapply` 临时降低目标网卡的 route metric，不写回连接配置。切换目标、选择系统默认或停用插件时，恢复仍由插件控制的值。如桌面异常退出，可重新连接对应网卡来恢复保存的配置。若网络管理权限不足，菜单会提示失败。

## 开发与验证

在仓库根目录运行 `make check`，使用 GJS 和 `glib-compile-schemas` 校验配置、评分、切换及恢复逻辑。路由测试使用模拟设备。运行 `make pack` 会把安装包写入 `dist/`。

快速设置和设置窗口分别位于 [extension.js](src/extension.js) 和 [prefs.js](src/prefs.js)。两个入口共用 [sites.js](src/sites.js) 校验网址。[probes.js](src/probes.js) 负责测速和评分，[routes.js](src/routes.js) 负责 NetworkManager 操作。

## 许可

[GPL-2.0-or-later](LICENSE)
