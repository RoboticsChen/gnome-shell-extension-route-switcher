// SPDX-License-Identifier: GPL-2.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {measure, RouteSelector} from './probes.js';
import {currentLink, getLinks, openClient, RouteController} from './routes.js';
import {getSites} from './sites.js';

const ICON = 'network-transmit-receive-symbolic';
const AUTO_INTERVAL_SECONDS = 30;
const NETWORK_SETTLE_MS = 500;

function setChecked(item, checked) {
    item.setOrnament(checked ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
}

function topology(links) {
    // Metric values change when we switch routes. Only compare address families.
    return JSON.stringify(links.map(link => [link.iface, link.active.get_path(),
        ...link.metrics.map(metric => metric !== null)]));
}

function headerButton(icon, name, handler) {
    const button = new St.Button({
        style_class: 'icon-button', can_focus: true, accessible_name: name,
        child: new St.Icon({icon_name: icon, icon_size: 16}),
    });
    button.connect('clicked', handler);
    return button;
}

export default class RouteSwitcher extends Extension {
    async enable() {
        await this._release;
        this._client = await openClient();
        this._router = new RouteController(this._client);
        this._settings = this.getSettings();
        this._mode = this._settings.get_string('mode');
        this._topology = null;
        this._scores = new Map();
        this._rows = new Map();
        this._indicator = new QuickSettings.SystemIndicator();
        this._toggle = new QuickSettings.QuickMenuToggle({
            title: '默认路由', iconName: ICON, toggleMode: false,
            menuButtonAccessibleName: '选择默认路由网卡',
        });
        this._toggle.connect('clicked', () =>
            this._select(this._mode === 'system' ? 'auto' : 'system'));
        this._toggle.connect('destroy', () => this._stop());
        this._indicator.quickSettingsItems.push(this._toggle);
        this._buildMenu();
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
        this._settings.connectObject('changed::sites', () => {
            this._scores.clear();
            this._applyMode();
        }, this._toggle);
        this._watchNetwork();
        this._sync();
    }

    _watchNetwork() {
        const watchDevice = device => device.connectObject('state-changed',
            () => this._queueSync(), this._toggle);
        this._client.get_devices().forEach(watchDevice);
        this._client.connectObject(
            'device-added', (_client, device) => watchDevice(device),
            'notify::active-connections', () => this._queueSync(),
            'notify::primary-connection', () => this._queueSync(),
            this._toggle);
        Gio.NetworkMonitor.get_default().connectObject('network-changed',
            () => this._queueSync(), this._toggle);
    }

    _buildMenu() {
        const {menu} = this._toggle;
        menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._sync();
        });
        const actions = new St.BoxLayout({x_expand: true, x_align: Clutter.ActorAlign.END});
        this._testButton = headerButton('view-refresh-symbolic', '立即测速', () => this._test());
        actions.add_child(this._testButton);
        actions.add_child(headerButton('emblem-system-symbolic', '设置测速网页与权重', () => {
            Main.panel.statusArea.quickSettings.menu.close();
            this.openPreferences();
        }));
        menu.addHeaderSuffix(actions);
        // GNOME 50 appends an expanding spacer that would share the row with actions.
        menu._headerSpacer?.hide();
        this._system = menu.addAction('系统默认', () => this._select('system'));
        this._auto = menu.addAction('自动选择', () => this._select('auto'));

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._devices = new PopupMenu.PopupMenuSection();
        menu.addMenuItem(this._devices);
    }

    _buildRows(links) {
        this._devices.removeAll();
        this._rows.clear();
        for (const link of links) {
            const duplicate = links.some(other => other !== link && other.name === link.name);
            const name = duplicate ? `${link.name} · ${link.iface}` : link.name;
            const item = this._devices.addAction(name, () => this._select(`device:${link.iface}`));
            item.label.x_expand = true;
            const delay = new St.Label({
                style_class: 'route-switcher-detail', y_align: Clutter.ActorAlign.CENTER,
            });
            item.add_child(delay);
            this._rows.set(link.iface, {item, name, delay});
        }
    }

    _queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, NETWORK_SETTLE_MS, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        const links = getLinks(this._client);
        const key = topology(links);
        if (key !== this._topology) {
            this._topology = key;
            this._scores.clear();
            this._buildRows(links);
            this._applyMode();
        } else {
            this._render();
        }
    }

    _select(mode) {
        this._mode = mode;
        this._settings.set_string('mode', mode);
        this._applyMode();
    }

    _applyMode() {
        this._cancelTest();
        this._request = null;
        this._error = '';
        this._preferred = null;
        this._selector = new RouteSelector();
        this._sites = getSites(this._settings);
        if (this._mode !== 'auto' || this._rows.size < 2) {
            const iface = this._mode.startsWith('device:') ? this._mode.slice(7) : null;
            this._switch(iface);
            return;
        }

        this._scores.clear();
        if (!this._sites.length) {
            this._render();
            return;
        }
        this._test();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, AUTO_INTERVAL_SECONDS, () => {
            this._test();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _cancelTest() {
        if (this._timer)
            GLib.Source.remove(this._timer);
        this._timer = 0;
        this._probe?.cancel();
        this._probe = null;
    }

    async _test() {
        if (this._probe || !this._sites.length)
            return;
        const links = getLinks(this._client);
        if (topology(links) !== this._topology) {
            this._sync();
            return;
        }
        const probe = new Gio.Cancellable();
        this._probe = probe;
        this._render();
        try {
            const samples = await measure(links, this._sites, probe);
            if (probe.is_cancelled())
                return;
            const active = getLinks(this._client);
            if (topology(active) !== this._topology) {
                this._sync();
                return;
            }
            const current = currentLink(active)?.iface;
            const {scores, target} = this._selector.evaluate(samples, this._sites, current);
            this._scores = scores;
            if (this._error === '测速失败')
                this._error = '';
            if (target && this._mode === 'auto')
                this._switch(target);
        } catch (error) {
            if (!probe.is_cancelled()) {
                probe.cancel();
                this._selector = new RouteSelector();
                this._report('测速失败', error);
            }
        } finally {
            if (this._probe === probe) {
                this._probe = null;
                this._render();
            }
        }
    }

    async _switch(iface) {
        const request = {};
        this._request = request;
        this._render();
        try {
            await this._router.prefer(iface);
            if (this._request === request) {
                this._preferred = iface;
                this._error = '';
            }
        } catch (error) {
            if (this._request === request)
                this._report('切换失败', error);
        } finally {
            if (this._request === request) {
                this._request = null;
                this._queueSync();
                this._render();
            }
        }
    }

    _report(message, error) {
        if (this._error !== message)
            Main.notifyError(`默认路由：${message}`, error.message);
        this._error = message;
    }

    _render() {
        const links = getLinks(this._client);
        const current = currentLink(links);
        const automatic = this._mode === 'auto';
        const system = this._mode === 'system';
        const modeText = system ? '系统' : automatic ? '自动' : '手动';
        this._toggle.checked = !system;
        this._toggle.iconName = current?.icon ?? ICON;
        this._toggle.subtitle = this._error || `${modeText} · ${current?.name ?? '无出口'}`;
        setChecked(this._system, system);
        setChecked(this._auto, automatic);
        this._renderRows(links, current);
        this._testButton.reactive = !this._probe && !this._request && links.length > 0 &&
            this._sites.length > 0;
        this._testButton.child.icon_name = this._probe ? 'content-loading-symbolic' : 'view-refresh-symbolic';
        this._toggle.menu.setHeader(ICON, '默认路由', this._status(current));
    }

    _renderRows(links, current) {
        for (const link of links) {
            const row = this._rows.get(link.iface);
            if (!row)
                continue;
            const score = this._scores.get(link.iface);
            setChecked(row.item, this._mode === `device:${link.iface}`);
            row.item.label.text = [row.name, link.metered ? '按量' : '', link === current ? '当前' : '']
                .filter(Boolean).join(' · ');
            if (score === undefined)
                row.delay.text = this._probe ? '测速中…' : '未测速';
            else
                row.delay.text = score === null ? '不可达' : `综合响应 ${Math.round(score)} ms`;
            row.item.accessible_name = `${link.iface}，${row.item.label.text}，${row.delay.text}`;
        }
    }

    _status(current) {
        if (this._error)
            return this._error;
        if (!this._sites.length)
            return '请设置测速网页';
        if (this._mode.startsWith('device:') && !this._rows.has(this._mode.slice(7)))
            return `等待 ${this._mode.slice(7)} 连接`;
        if (this._request)
            return '正在应用…';
        if (this._preferred && current?.iface !== this._preferred)
            return '所选网卡尚未生效';
        if (this._scores.size && [...this._scores.values()].every(score => score === null))
            return '均不可达，保留路由';
        if (this._mode === 'auto' && this._rows.size < 2)
            return '等待其他网卡';
        return '';
    }

    _stop() {
        if (!this._router)
            return;
        this._cancelTest();
        if (this._syncId)
            GLib.Source.remove(this._syncId);
        this._syncId = 0;
        this._request = null;
        this._release = this._router.prefer(null).catch(error =>
            console.error('默认路由：恢复原配置失败', error));
        this._router = null;
    }

    disable() {
        this._stop();
        this._toggle.menu.destroy();
        this._toggle.destroy();
        this._indicator.destroy();
        this._rows.clear();
        this._scores.clear();
        this._selector = this._sites = null;
        this._client = this._settings = null;
        this._toggle = this._indicator = null;
        this._devices = this._auto = this._system = this._testButton = null;
    }
}
