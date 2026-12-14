// SPDX-License-Identifier: GPL-2.0-or-later

import NM from 'gi://NM?version=1.0';

const TYPES = new Map([
    [NM.DeviceType.ETHERNET, ['有线', 'network-wired-symbolic']],
    [NM.DeviceType.WIFI, ['Wi-Fi', 'network-wireless-symbolic']],
    [NM.DeviceType.MODEM, ['移动网络', 'network-cellular-symbolic']],
]);
const MAIN_TABLE = 254;
const PREFERRED_METRIC = 50;

function callAsync(start, finish) {
    return new Promise((resolve, reject) => {
        start((source, result) => {
            try {
                resolve(finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

export function openClient() {
    return callAsync(callback => NM.Client.new_async(null, callback),
        result => NM.Client.new_finish(result));
}

function defaultMetric(config) {
    const metrics = (config?.get_routes() ?? [])
        .filter(route => route.get_prefix() === 0 &&
            [0, MAIN_TABLE].includes(route.get_attribute('table')?.get_uint32() ?? 0))
        .map(route => route.get_metric());
    return metrics.length ? Math.min(...metrics) : null;
}

export function getLinks(client) {
    const links = [];
    for (const device of client.get_devices()) {
        const type = TYPES.get(device.get_device_type());
        const active = device.get_active_connection();
        if (!type || !device.get_managed() || device.get_state() !== NM.DeviceState.ACTIVATED ||
            !active || active.get_vpn())
            continue;
        const metrics = [defaultMetric(device.get_ip4_config()), defaultMetric(device.get_ip6_config())];
        if (metrics.every(metric => metric === null))
            continue;
        links.push({
            device, active, metrics, iface: device.get_ip_iface(),
            name: type[0], icon: type[1],
            metered: [NM.Metered.YES, NM.Metered.GUESS_YES].includes(device.get_metered()),
        });
    }
    return links;
}

export function currentLink(links) {
    return links.find(link => link.active.get_default()) ??
        links.find(link => link.active.get_default6()) ?? null;
}

function preferredMetrics(target, links) {
    const others = links.filter(link => link !== target);
    return target.metrics.map((metric, index) => {
        const lowest = Math.min(...others.map(link => link.metrics[index] ?? Infinity));
        if (metric === null || metric < lowest)
            return null;
        // Linux treats IPv6 metric 0 as 1024. IPv4 can use 0 directly.
        const minimum = index === 0 ? 0 : 1;
        if (lowest <= minimum)
            throw new Error('其他网卡的路由优先级已达上限');
        return Math.min(PREFERRED_METRIC, lowest - 1);
    });
}

async function updateApplied({device, active}, change) {
    if (device.get_active_connection() !== active)
        return;
    const [connection, version] = await callAsync(
        callback => device.get_applied_connection_async(0, null, callback),
        result => device.get_applied_connection_finish(result));
    if (device.get_active_connection() !== active || connection.get_uuid() !== active.get_uuid())
        return;
    const settings = [connection.get_setting_ip4_config(), connection.get_setting_ip6_config()];
    if (!change(settings))
        return;
    await callAsync(
        callback => device.reapply_async(connection, version,
            NM.DeviceReapplyFlags.PRESERVE_EXTERNAL_IP, null, callback),
        result => device.reapply_finish(result));
}

export class RouteController {
    constructor(client) {
        this._client = client;
        this._override = null;
        this._pending = Promise.resolve();
    }

    prefer(iface) {
        // Serialize reapply calls and allow recovery after a failed request.
        const operation = this._pending.then(() => this._apply(iface));
        this._pending = operation.catch(() => {});
        return operation;
    }

    async _restore() {
        const {link, changes} = this._override;
        await updateApplied(link, settings => {
            let changed = false;
            for (const [index, {before, after}] of changes) {
                // An external change takes precedence over our saved metric.
                if (settings[index]?.route_metric === after) {
                    settings[index].route_metric = before;
                    changed = true;
                }
            }
            return changed;
        });
        this._override = null;
    }

    async _apply(iface) {
        const links = getLinks(this._client);
        const target = links.find(link => link.iface === iface);
        const previous = this._override?.link;
        if (previous && previous.active !== target?.active) {
            await this._restore();
            const restored = links.find(link => link.active === previous.active);
            if (restored)
                restored.metrics = previous.metrics;
        }
        if (!target)
            return;

        const desired = preferredMetrics(target, links);
        if (desired.every(metric => metric === null))
            return;

        const changes = new Map(this._override?.changes);
        await updateApplied(target, settings => {
            let changed = false;
            for (const [index, after] of desired.entries()) {
                if (after === null || !settings[index])
                    continue;
                const metric = settings[index].route_metric;
                if (metric === after)
                    continue;
                const old = changes.get(index);
                const before = old?.after === metric ? old.before : metric;
                changes.set(index, {before, after});
                settings[index].route_metric = after;
                changed = true;
            }
            return changed;
        });
        if (changes.size)
            this._override = {link: this._override?.link ?? target, changes};
    }
}
