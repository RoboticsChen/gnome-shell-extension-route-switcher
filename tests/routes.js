// SPDX-License-Identifier: GPL-2.0-or-later

import NM from 'gi://NM?version=1.0';

import {RouteController} from '../src/routes.js';

// Exercise the NetworkManager callback API without changing system routes.
function device(iface, metric) {
    const active = {get_uuid: () => iface, get_vpn: () => false};
    const config = {route_metric: metric};
    const route = {
        get_prefix: () => 0,
        get_attribute: () => null,
        get_metric: () => config.route_metric,
    };
    return {
        config,
        get_device_type: () => NM.DeviceType.ETHERNET,
        get_managed: () => true,
        get_state: () => NM.DeviceState.ACTIVATED,
        get_active_connection: () => active,
        get_ip_iface: () => iface,
        get_metered: () => NM.Metered.NO,
        get_ip4_config: () => ({get_routes: () => [route]}),
        get_ip6_config: () => null,
        get_applied_connection_async: (_flags, _cancel, done) => done(),
        get_applied_connection_finish() {
            const applied = {...config};
            return [{
                get_uuid: () => iface,
                get_setting_ip4_config: () => applied,
                get_setting_ip6_config: () => null,
            }, 1];
        },
        reapply_async(connection, _version, _flags, _cancel, done) {
            config.route_metric = connection.get_setting_ip4_config().route_metric;
            done();
        },
        reapply_finish: () => true,
    };
}

const wired = device('wired', 100);
const wifi = device('wifi', 600);
const controller = new RouteController({get_devices: () => [wired, wifi]});

function expectMetrics(first, second) {
    if (wired.config.route_metric !== first || wifi.config.route_metric !== second)
        throw new Error(`Expected metrics ${first}, ${second}`);
}

await controller.prefer('wifi');
expectMetrics(100, 50);
await controller.prefer('wifi');
await controller.prefer(null);
expectMetrics(100, 600);
await Promise.all([controller.prefer('wifi'), controller.prefer('wired')]);
expectMetrics(100, 600);
await controller.prefer('wifi');
wifi.config.route_metric = 300;
await controller.prefer(null);
expectMetrics(100, 300);
print('Route switching and restoration passed');
