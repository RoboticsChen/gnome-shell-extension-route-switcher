// SPDX-License-Identifier: GPL-2.0-or-later

import Gio from 'gi://Gio';

const TIMEOUT_SECONDS = 4;
const SMOOTHING = 0.3;
const MIN_IMPROVEMENT = 0.15;

async function probe(link, url, cancellable) {
    // Bind each request to an interface, even when it is not the default route.
    const process = Gio.Subprocess.new([
        '/usr/bin/curl', '-q', link.metrics[0] === null ? '-6' : '-4',
        '--interface', `if!${link.iface}`, '--noproxy', '*', '--silent',
        '--globoff', '--proto', '=https,http', '--head', '--output', '/dev/null',
        '--max-time', String(TIMEOUT_SECONDS),
        '--write-out', '%{response_code} %{time_starttransfer}', url,
    ], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const cancelId = cancellable.connect(() => process.force_exit());
    try {
        const output = await new Promise((resolve, reject) => {
            process.communicate_utf8_async(null, cancellable, (source, result) => {
                try {
                    resolve(source.communicate_utf8_finish(result)[1]);
                } catch (error) {
                    reject(error);
                }
            });
        });
        const [status, seconds] = output.trim().split(' ').map(Number);
        if (process.get_successful() && status >= 200 && status < 400 && seconds > 0)
            return Math.max(1, Math.round(seconds * 1000));
        return null;
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}

async function sampleSite(link, url, cancellable) {
    // Count failures in the median so that a single lucky response cannot win.
    const attempts = [];
    for (let attempt = 0; attempt < 3; attempt++) {
        cancellable.set_error_if_cancelled();
        attempts.push(await probe(link, url, cancellable) ?? Infinity);
    }
    const median = attempts.sort((left, right) => left - right)[1];
    return Number.isFinite(median) ? median : null;
}

export function measure(links, sites, cancellable) {
    return Promise.all(links.map(async link => ({
        iface: link.iface,
        times: await Promise.all(sites.map(site => sampleSite(link, site.url, cancellable))),
    })));
}

function scoreLinks(samples, sites, previous) {
    // Only drop a site when every interface failed to reach it.
    const weights = sites.map(({weight}, index) =>
        samples.some(sample => sample.times[index] !== null) ? weight : 0);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const scores = new Map();
    for (const {iface, times} of samples) {
        if (!total || times.every(time => time === null)) {
            scores.set(iface, null);
            continue;
        }
        const logSum = times.reduce((sum, time, index) =>
            sum + weights[index] * Math.log(time ?? TIMEOUT_SECONDS * 1000), 0);
        const measured = Math.exp(logSum / total);
        const baseline = previous.get(iface) ?? measured;
        scores.set(iface, baseline + SMOOTHING * (measured - baseline));
    }
    return scores;
}

export class RouteSelector {
    constructor() {
        this._scores = new Map();
        this._candidate = null;
    }

    evaluate(samples, sites, current) {
        const scores = scoreLinks(samples, sites, this._scores);
        this._scores = scores;
        let best = null;
        for (const [iface, score] of scores) {
            if (score !== null && (best === null || score < scores.get(best)))
                best = iface;
        }

        // Confirm the same challenger twice, unless the current link went offline.
        const last = this._candidate;
        this._candidate = null;
        if (!best || best === current)
            return {scores, target: null};
        const baseline = scores.get(current);
        if (baseline == null)
            return {scores, target: best};
        if (scores.get(best) > baseline * (1 - MIN_IMPROVEMENT) + 1e-9)
            return {scores, target: null};
        if (last?.current === current && last.best === best)
            return {scores, target: best};
        this._candidate = {current, best};
        return {scores, target: null};
    }
}
