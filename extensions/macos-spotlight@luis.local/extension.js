import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {AppSearchProvider} from 'resource:///org/gnome/shell/ui/appDisplay.js';
import {loadRemoteSearchProviders} from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const WIDTH = 660;
const MAX_RESULTS_HEIGHT = 430;
const TOP_FRACTION = 0.2;
const REMOTE_DELAY_MS = 120;
const CALCULATOR = 'org.gnome.Calculator.desktop';

// Section title and number of results per provider; others use DEFAULT.
const SECTIONS = {
    [CALCULATOR]: {title: 'Calculadora', max: 1, rank: 0},
    'applications': {title: 'Aplicativos', max: 5, rank: 1},
    'org.gnome.Nautilus.desktop': {title: 'Arquivos', max: 6, rank: 2},
    'org.gnome.Settings.desktop': {title: 'Ajustes', max: 3, rank: 3},
};
const DEFAULT = {max: 2, rank: 5};

const Spotlight = GObject.registerClass({
    Signals: {'closed': {}},
}, class Spotlight extends St.Widget {
    _init() {
        super._init({
            reactive: true,
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });
        this._open = false;
        this._terms = [];
        this._groups = new Map();
        this._rows = [];
        this._selected = -1;
        this._userMoved = false;

        // Clicking anywhere outside closes it.
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => this.close());
        this._backdrop = new St.Widget({reactive: true});
        this._backdrop.add_action(click);
        this.add_child(this._backdrop);

        this._panel = new St.BoxLayout({
            style_class: 'macos-spotlight',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        this._panel.set_pivot_point(0.5, 0);
        this.add_child(this._panel);

        this._entry = new St.Entry({
            style_class: 'macos-spotlight-entry',
            hint_text: 'Busca Spotlight',
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({
                icon_name: 'edit-find-symbolic',
                style_class: 'macos-spotlight-glass',
            }),
        });
        this._panel.add_child(this._entry);

        this._list = new St.BoxLayout({
            style_class: 'macos-spotlight-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scroll = new St.ScrollView({
            style_class: 'macos-spotlight-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            child: this._list,
            visible: false,
        });
        this._panel.add_child(this._scroll);

        const text = this._entry.clutter_text;
        text.connect('text-changed', () => this._onTextChanged());
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._onKey(keys.get_key()[1]));
        text.add_action(keys);
        // Enter is consumed by the text field itself.
        text.connect('activate', () => this._activate(this._selected));
        this.connect('destroy', () => this._teardown());
    }

    get isOpen() {
        return this._open;
    }

    open() {
        if (this._open || Main.sessionMode.isLocked)
            return;
        const monitor = Main.layoutManager.currentMonitor;
        this.set_position(0, 0);
        this.set_size(global.stage.width, global.stage.height);
        this._backdrop.set_size(global.stage.width, global.stage.height);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = Math.min(WIDTH * scale, monitor.width - 40);
        this._panel.width = width;
        this._panel.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + monitor.height * TOP_FRACTION));
        this._scroll.set_style(`max-height: ${Math.min(MAX_RESULTS_HEIGHT,
            Math.round(monitor.height * 0.55 / scale))}px;`);

        this.get_parent().set_child_above_sibling(this, null);
        this.show();
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        this._open = true;
        this._pointer = global.get_pointer();
        this._loadProviders();
        this._entry.text = '';
        this._clearResults();
        this._entry.grab_key_focus();

        this._panel.remove_all_transitions();
        this._panel.set({opacity: 0, scale_x: 0.96, scale_y: 0.96});
        this._panel.ease({
            opacity: 255, scale_x: 1, scale_y: 1,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    }

    close() {
        if (!this._open)
            return;
        this._open = false;
        this._cancel();
        Main.popModal(this._grab);
        this._grab = null;
        this._panel.remove_all_transitions();
        this._panel.ease({
            opacity: 0, scale_x: 0.97, scale_y: 0.97,
            duration: 120,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => {
                if (!this._open)
                    this.hide();
            },
        });
        this.emit('closed');
    }

    toggle() {
        if (this._open)
            this.close();
        else
            this.open();
    }

    // Follows the choices in Settings > Search.
    _loadProviders() {
        if (!this._apps) {
            this._apps = new AppSearchProvider();
            this._searchSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.search-providers',
            });
            this._searchSettings.connectObject('changed', () => (this._remotes = null), this);
        }
        this._remotes ??= loadRemoteSearchProviders(this._searchSettings);
    }

    _cancel() {
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._remoteId)
            GLib.source_remove(this._remoteId);
        this._remoteId = 0;
    }

    _clearResults() {
        this._groups.clear();
        this._render();
    }

    _onTextChanged() {
        if (!this._open)
            return;
        this._cancel();
        const query = this._entry.text.trim();
        this._terms = query.split(/\s+/).filter(t => t);
        this._userMoved = false;
        if (!this._terms.length) {
            this._clearResults();
            return;
        }

        const cancellable = this._cancellable = new Gio.Cancellable();
        this._pending = new Set([this._apps, ...this._remotes].map(p => p.id));
        this._query(this._apps, cancellable);
        this._remoteId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, REMOTE_DELAY_MS, () => {
            this._remoteId = 0;
            this._remotes.forEach(p => this._query(p, cancellable));
        });
    }

    async _query(provider, cancellable) {
        const {max} = SECTIONS[provider.id] ?? DEFAULT;
        const terms = this._terms;
        let metas = [];
        try {
            let ids = await provider.getInitialResultSet(terms, cancellable);
            ids = provider.filterResults(ids ?? [], max)
                .filter(id => !id.startsWith('special:')).slice(0, max);
            if (ids.length && !cancellable.is_cancelled())
                metas = await provider.getResultMetas(ids, cancellable);
        } catch (e) {
            if (!cancellable.is_cancelled())
                console.warn(`Spotlight: ${provider.id}: ${e.message}`);
        }
        if (cancellable.is_cancelled() || !this._open)
            return;
        // Results of the previous text stay until the new ones arrive.
        this._pending.delete(provider.id);
        if (metas.length)
            this._groups.set(provider.id, {provider, metas, terms});
        else
            this._groups.delete(provider.id);
        this._render();
    }

    _render() {
        const previous = this._userMoved ? this._rows[this._selected]?._key : null;
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;

        const groups = [...this._groups.values()].sort((a, b) =>
            (SECTIONS[a.provider.id] ?? DEFAULT).rank - (SECTIONS[b.provider.id] ?? DEFAULT).rank);

        let first = true;
        for (const {provider, metas, terms} of groups) {
            const rest = [...metas];
            if (first) {
                this._addHeader('Melhor Resultado');
                this._addResult(provider, rest.shift(), terms, true);
                first = false;
            }
            if (!rest.length)
                continue;
            this._addHeader(SECTIONS[provider.id]?.title ?? provider.appInfo.get_name());
            rest.forEach(m => this._addResult(provider, m, terms, false));
        }

        if (this._terms.length && this._entry.text.trim()) {
            const query = this._entry.text.trim();
            this._addHeader('Web');
            this._addRow({
                key: 'web',
                icon: new St.Icon({icon_name: 'web-browser-symbolic', icon_size: 20}),
                name: `Buscar “${query}” na web`,
                activate: () => Gio.AppInfo.launch_default_for_uri(
                    `https://www.google.com/search?q=${encodeURIComponent(query)}`,
                    global.create_app_launch_context(global.get_current_time(), -1)),
            });
        }

        this._scroll.visible = this._rows.length > 0;
        if (this._rows.length) {
            const again = previous ? this._rows.findIndex(r => r._key === previous) : -1;
            this._select(Math.max(0, again), false);
        }
    }

    _addHeader(text) {
        this._list.add_child(new St.Label({text, style_class: 'macos-spotlight-header'}));
    }

    _addResult(provider, meta, terms, top) {
        const size = top ? 36 : 24;
        const activate = () => {
            if (provider.id === CALCULATOR) {
                // Like copying from the Mac's calculator result.
                const value = meta.clipboardText || meta.description || meta.name;
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, value);
                return;
            }
            if (provider.isRemoteProvider) {
                provider.activateResult(meta.id, terms);
                return;
            }
            const app = Shell.AppSystem.get_default().lookup_app(meta.id);
            if (app)
                app.activate();
            else
                provider._systemActions.activateAction(meta.id);
        };
        let icon = meta.createIcon?.(size);
        icon ??= new St.Icon({
            gicon: provider.appInfo?.get_icon() ?? null,
            fallback_icon_name: 'text-x-generic',
            icon_size: size,
        });
        let hint = (meta.description ?? '').replace(/\s*\n\s*/g, ' ').trim();
        if (provider.id === CALCULATOR)
            hint = hint ? `${hint}  ·  Enter copia` : 'Enter copia';
        this._addRow({key: `${provider.id}/${meta.id}`, icon, name: meta.name, hint, top, activate});
    }

    _addRow({key, icon, name, hint = '', top = false, activate}) {
        const box = new St.BoxLayout({x_expand: true, style_class: 'macos-spotlight-row-box'});
        box.add_child(new St.Bin({
            child: icon,
            style_class: 'macos-spotlight-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const title = new St.Label({
            text: name,
            style_class: 'macos-spotlight-name',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const detail = new St.Label({
            text: hint,
            style_class: 'macos-spotlight-hint',
            y_align: Clutter.ActorAlign.CENTER,
            visible: hint !== '',
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        detail.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        const labels = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'macos-spotlight-labels',
            orientation: top ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
        });
        labels.add_child(title);
        labels.add_child(detail);
        box.add_child(labels);

        const row = new St.Button({
            style_class: `macos-spotlight-row${top ? ' top' : ''}`,
            child: box,
            x_expand: true,
            accessible_name: name,
        });
        row._key = key;
        row._activate = activate;
        const index = this._rows.length;
        // Results appearing under a still pointer must not steal the
        // selection, so only react when the pointer really moved.
        row.connect('motion-event', () => {
            const [x, y] = global.get_pointer();
            const moved = x !== this._pointer[0] || y !== this._pointer[1];
            this._pointer = [x, y];
            if (moved && this._selected !== index) {
                this._userMoved = true;
                this._select(index, false);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        row.connect('clicked', () => this._activate(index));
        this._rows.push(row);
        this._list.add_child(row);
    }

    _select(index, scroll = true) {
        this._rows[this._selected]?.remove_style_pseudo_class('selected');
        this._selected = index;
        const row = this._rows[index];
        row?.add_style_pseudo_class('selected');
        if (!row || !scroll)
            return;
        if (index === 0)
            this._scroll.vadjustment.value = 0;
        else
            ensureActorVisibleInScrollView(this._scroll, row);
    }

    _activate(index) {
        const row = this._rows[index];
        if (!row)
            return;
        const activate = row._activate;
        this.close();
        Main.overview.hide();
        try {
            activate();
        } catch (e) {
            console.warn(`Spotlight: ${e.message}`);
        }
    }

    _onKey(symbol) {
        const n = this._rows.length;
        const move = d => {
            if (n) {
                this._userMoved = true;
                this._select((this._selected + d + n) % n);
            }
            return Clutter.EVENT_STOP;
        };
        switch (symbol) {
        case Clutter.KEY_Escape:
            if (this._entry.text)
                this._entry.text = '';
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            return move(1);
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            return move(-1);
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    _teardown() {
        this._cancel();
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        this._open = false;
        this._searchSettings?.disconnectObject(this);
    }
});

export default class MacSpotlightExtension extends Extension {
    enable() {
        this._spotlight = new Spotlight();
        Main.layoutManager.uiGroup.add_child(this._spotlight);
        this._settings = this.getSettings();
        Main.wm.addKeybinding('toggle-spotlight', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._spotlight.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-spotlight');
        this._spotlight.destroy();
        this._spotlight = null;
        this._settings = null;
    }
}
