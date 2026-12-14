// SPDX-License-Identifier: GPL-2.0-or-later

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {MAX_SITES, MAX_WEIGHT, validateSites} from './sites.js';

function iconButton(icon, tooltip, action) {
    const button = new Gtk.Button({
        icon_name: icon, tooltip_text: tooltip, valign: Gtk.Align.CENTER,
        css_classes: ['flat', 'circular'],
    });
    button.connect('clicked', action);
    return button;
}

export default class RoutePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: '自动选择', icon_name: 'network-wired-symbolic'});
        const group = new Adw.PreferencesGroup({title: '测速域名与权重'});
        const rows = [];
        const add = iconButton('list-add-symbolic', '添加网页', () => {
            const entry = appendRow(true, '', 1);
            update();
            entry.grab_focus();
        });
        group.header_suffix = add;
        page.add(group);

        const actions = new Adw.PreferencesGroup();
        const controls = new Gtk.Box({spacing: 8});
        const reset = new Gtk.Button({label: '恢复默认'});
        const equalize = new Gtk.Button({label: '等权'});
        const apply = new Gtk.Button({label: '应用', css_classes: ['suggested-action']});
        const message = new Gtk.Label({
            hexpand: true, wrap: true, xalign: 0, css_classes: ['error', 'caption'],
        });
        for (const widget of [reset, equalize, message, apply])
            controls.append(widget);
        actions.add(controls);
        page.add(actions);
        window.set_default_size(690, 340);
        window.set_search_enabled(false);
        window.add(page);

        function values() {
            return rows.map(({enabled, entry, weight}) =>
                [enabled.active, entry.text.trim(), weight.get_value_as_int()]);
        }

        function update() {
            const sites = values();
            const total = sites.reduce((sum, [active, , weight]) => sum + (active ? weight : 0), 0);
            rows.forEach(({enabled, weight, entry}, index) => {
                weight.sensitive = enabled.active;
                entry.tooltip_text = sites[index][1] || '例如 baidu.com';
                const percent = total ? Number((100 * sites[index][2] / total).toFixed(1)) : 0;
                if (!enabled.active)
                    entry.title = '已停用';
                else
                    entry.title = sites[index][1] ? `占比 ${percent}%` : '域名或网址';
            });
            message.label = validateSites(sites);
            apply.sensitive = !message.label &&
                !new GLib.Variant('a(bsu)', sites).equal(settings.get_value('sites'));
            add.sensitive = rows.length < MAX_SITES;
            equalize.sensitive = sites.some(([active, , weight]) => active && weight !== 1);
        }

        function appendRow(active, url, value) {
            const entry = new Adw.EntryRow({title: '域名或网址', text: url, input_purpose: Gtk.InputPurpose.URL});
            const enabled = new Gtk.Switch({active, valign: Gtk.Align.CENTER, tooltip_text: '参与测速'});
            const weight = Gtk.SpinButton.new_with_range(1, MAX_WEIGHT, 1);
            weight.value = value;
            weight.numeric = true;
            weight.valign = Gtk.Align.CENTER;
            weight.tooltip_text = `相对权重（1–${MAX_WEIGHT}）`;
            const row = {entry, enabled, weight};
            const remove = iconButton('edit-delete-symbolic', '删除网页', () => {
                rows.splice(rows.indexOf(row), 1);
                group.remove(entry);
                update();
            });
            const suffix = new Gtk.Box({spacing: 8, valign: Gtk.Align.CENTER});
            suffix.append(weight);
            suffix.append(remove);
            entry.add_prefix(enabled);
            entry.add_suffix(suffix);
            group.add(entry);
            rows.push(row);
            enabled.connect('notify::active', update);
            weight.connect('value-changed', update);
            entry.connect('changed', update);
            return entry;
        }

        function load(variant) {
            for (const {entry} of rows)
                group.remove(entry);
            rows.length = 0;
            for (const [active, url, weight] of variant.deepUnpack())
                appendRow(active, url, weight);
            update();
        }

        equalize.connect('clicked', () => {
            for (const {enabled, weight} of rows) {
                if (enabled.active)
                    weight.value = 1;
            }
        });
        reset.connect('clicked', () => load(settings.get_default_value('sites')));
        apply.connect('clicked', () => {
            const sites = values();
            if (validateSites(sites))
                return;
            if (!settings.set_value('sites', new GLib.Variant('a(bsu)', sites))) {
                message.label = '无法保存设置';
                return;
            }
            update();
            window.add_toast(new Adw.Toast({title: '已应用测速设置', timeout: 2}));
        });
        load(settings.get_value('sites'));
    }
}
