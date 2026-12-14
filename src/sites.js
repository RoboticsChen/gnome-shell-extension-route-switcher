// SPDX-License-Identifier: GPL-2.0-or-later

import GLib from 'gi://GLib';

export const MAX_SITES = 8;
export const MAX_WEIGHT = 100;

function probeUrl(address) {
    const value = address.trim();
    if (/^https?:\/\//i.test(value))
        return value;
    const host = GLib.hostname_to_ascii(value.replace(/\/$/, ''));
    if (!host || host.length > 253 || !host.includes('.') ||
        !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))
        throw new Error('无效域名');
    return `https://${host.toLowerCase()}/`;
}

export function validateSites(rows) {
    if (rows.length > MAX_SITES)
        return `最多可配置 ${MAX_SITES} 个网页`;
    const seen = new Set();
    for (const [, address, weight] of rows) {
        try {
            const url = probeUrl(address);
            const uri = GLib.Uri.parse(url, GLib.UriFlags.ENCODED | GLib.UriFlags.SCHEME_NORMALIZE);
            const host = uri.get_host();
            if (!host || !['http', 'https'].includes(uri.get_scheme()) ||
                uri.get_userinfo() !== null || /[\s\\#]/.test(url))
                return '网址不能包含登录信息、空格或锚点';
            const key = JSON.stringify([uri.get_scheme(), host.toLowerCase(), uri.get_port(),
                uri.get_path(), uri.get_query()]);
            if (seen.has(key))
                return '网页重复，请直接调整已有网页的权重';
            seen.add(key);
        } catch {
            return '请输入域名（如 baidu.com）或完整的 HTTP(S) 网址';
        }
        if (!Number.isInteger(weight) || weight < 1 || weight > MAX_WEIGHT)
            return `权重应为 1 到 ${MAX_WEIGHT} 的整数`;
    }
    return rows.some(([enabled]) => enabled) ? '' : '请至少启用一个网页';
}

export function getSites(settings) {
    const rows = settings.get_value('sites').deepUnpack();
    if (validateSites(rows))
        return [];
    return rows.filter(([enabled]) => enabled)
        .map(([, address, weight]) => ({url: probeUrl(address), weight}));
}
