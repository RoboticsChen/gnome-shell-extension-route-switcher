// SPDX-License-Identifier: GPL-2.0-or-later

import GLib from 'gi://GLib';

import {RouteSelector} from '../src/probes.js';
import {getSites, validateSites} from '../src/sites.js';

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

const rows = [
    [true, 'EXAMPLE.com', 3],
    [false, 'example.net', 1],
    [true, 'https://example.org/test', 1],
];
const sites = getSites({get_value: () => new GLib.Variant('a(bsu)', rows)});
check(sites.length === 2 && sites[0].url === 'https://example.com/', 'Normalize enabled sites');
check(sites[1].url === rows[2][1], 'Preserve full URLs');
check(validateSites([...rows, [true, 'https://example.com/', 1]]), 'Reject duplicate domains');
check(validateSites([[true, 'https://user@example.org', 1]]), 'Reject credentials');

function evaluate(selector, wired, wifi) {
    return selector.evaluate([
        {iface: 'wired', times: wired},
        {iface: 'wifi', times: wifi},
    ], sites, 'wired');
}

function near(value, expected) {
    check(Math.abs(value - expected) < 0.001, `Expected ${expected}, got ${value}`);
}

const weighted = new RouteSelector();
near(evaluate(weighted, [100, 1600], [200, 200]).scores.get('wired'), 200);
near(evaluate(weighted, [100, 100], [200, 200]).scores.get('wired'), 170);
const penalty = evaluate(new RouteSelector(), [100, null], [200, 200]);
near(penalty.scores.get('wired'), Math.pow(100 ** 3 * 4000, 0.25));

const selector = new RouteSelector();
const first = evaluate(selector, [200, null], [170, null]);
near(first.scores.get('wired'), 200);
check(first.target === null, 'Wait for confirmation');
check(evaluate(selector, [200, null], [170, null]).target === 'wifi', 'Switch at 15%');
check(evaluate(selector, [null, null], [120, null]).target === 'wifi', 'Fail over immediately');
check(evaluate(selector, [null, null], [null, null]).target === null, 'Keep route if all fail');
for (let round = 0; round < 3; round++)
    check(evaluate(selector, [200, 200], [171, 171]).target === null, 'Ignore a 14.5% gain');

print('Site validation and selection passed');
