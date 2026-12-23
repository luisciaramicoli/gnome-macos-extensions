import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Mpris from 'resource:///org/gnome/shell/ui/mpris.js';
import {QuickSettingsItem, QuickToggle, QuickMenuToggle, QuickSlider}
    from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// "Now Playing" card: cover, track, artist and controls.
const NowPlaying = GObject.registerClass(
class NowPlaying extends QuickSettingsItem {
    _init(source) {
        super._init({
            style_class: 'macos-cc-card macos-cc-media',
            can_focus: true,
            visible: false,
        });
        this._source = source;
        this._player = null;

        const row = new St.BoxLayout({x_expand: true, style_class: 'macos-cc-media-row'});
        this.set_child(row);
        this._cover = new St.Icon({
            style_class: 'macos-cc-cover',
            fallback_icon_name: 'audio-x-generic-symbolic',
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.add_child(this._cover);

        const text = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._title = new St.Label({style_class: 'macos-cc-media-title'});
        this._artist = new St.Label({style_class: 'macos-cc-media-artist'});
        for (const l of [this._title, this._artist]) {
            l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            text.add_child(l);
        }
        row.add_child(text);

        const button = (icon, action) => {
            const b = new St.Button({
                style_class: 'macos-cc-media-button',
                child: new St.Icon({icon_name: icon}),
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            b.connect('clicked', () => this._player && action(this._player));
            row.add_child(b);
            return b;
        };
        this._prev = button('media-skip-backward-symbolic', p => p.previous());
        this._play = button('media-playback-start-symbolic', p => p.playPause());
        this._next = button('media-skip-forward-symbolic', p => p.next());

        this.connect('clicked', () => {
            this._player?.raise();
            Main.panel.closeQuickSettings();
        });

        source.connectObject(
            'player-added', (_s, p) => this._watch(p),
            'player-removed', (_s, p) => {
                p.disconnectObject(this);
                this._sync();
            }, this);
        source.players.forEach(p => this._watch(p));
        this._sync();
    }

    _watch(player) {
        player.connectObject('changed', () => this._sync(), this);
        this._sync();
    }

    _sync() {
        const players = this._source.players;
        // Prefer whatever is playing, then the one already shown.
        this._player = players.find(p => p.status === 'Playing') ??
            players.find(p => p === this._player) ?? players[0] ?? null;
        this.visible = this._player !== null;
        const p = this._player;
        if (!p)
            return;
        this._title.text = p.trackTitle || p.source.title || '';
        this._artist.text = (p.trackArtists ?? []).join(', ');
        this._artist.visible = this._artist.text !== '';
        this._cover.gicon = p.trackCoverUrl
            ? new Gio.FileIcon({file: Gio.File.new_for_uri(p.trackCoverUrl)})
            : p.app?.get_icon() ?? null;
        this._play.child.icon_name = p.status === 'Playing'
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        for (const [b, ok] of [[this._prev, p.canGoPrevious], [this._next, p.canGoNext]]) {
            b.reactive = ok;
            b.opacity = ok ? 255 : 90;
        }
    }

    unwatch() {
        this._source.players.forEach(p => p.disconnectObject(this));
        this._source.disconnectObject(this);
    }
});

export default class MacControlCenterExtension extends Extension {
    enable() {
        const qs = Main.panel.statusArea.quickSettings;
        this._menu = qs.menu;
        this._grid = qs.menu._grid;
        this._wrapped = [];
        this._menu.box.add_style_class_name('macos-cc');
        this._order = this._grid.get_children();

        // Volume and brightness become titled cards.
        this._sliders = [
            [qs._brightness, 'Tela'],
            [qs._volumeOutput, 'Som'],
            [qs._volumeInput, 'Microfone'],
        ].flatMap(([indicator, title]) => (indicator?.quickSettingsItems ?? [])
            .filter(i => i instanceof QuickSlider)
            .map(item => [item, title]));
        this._sliders.forEach(([item, title]) => this._wrapSlider(item, title));

        // Reuse the shell's own player list (the calendar's), if available.
        const source = Main.panel.statusArea.dateMenu
            ?._messageList?._messageView?._mediaSource ?? new Mpris.MprisSource();
        this._media = new NowPlaying(source);
        this._menu.addItem(this._media, 2);

        this._system = qs._system?.quickSettingsItems[0] ?? null;
        // The power menu is placed relative to its button *inside* the row,
        // which only works with the row at the top. Follow the row instead.
        this._powerAnchor = this._system?.menu?.actor.get_constraints()
            .find(c => c instanceof Clutter.BindConstraint) ?? null;
        if (this._powerAnchor) {
            this._powerSource = this._powerAnchor.source;
            this._powerAnchor.source = this._system;
        }

        this._grid.connectObject('child-added', () => this._queueArrange(), this);
        this._menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._arrange();
        }, this);
        this._arrange();
    }

    _wrapSlider(item, title) {
        const content = item.child;
        item.set_child(null);
        const card = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style_class: 'macos-cc-card macos-cc-slider',
        });
        card.add_child(new St.Label({text: title, style_class: 'macos-cc-slider-title'}));
        card.add_child(content);
        item.set_child(card);
        this._wrapped.push([item, card, content]);
    }

    _isToggle(c) {
        return c instanceof QuickToggle || c instanceof QuickMenuToggle;
    }

    _queueArrange() {
        if (this._arranging)
            return;
        this._arranging = true;
        Promise.resolve().then(() => {
            this._arranging = false;
            if (this._grid)
                this._arrange();
        });
    }

    // Toggles first, then media, sliders and the system row.
    _arrange() {
        const grid = this._grid;
        const children = grid.get_children();
        const background = children.filter(c => c.constructor.name === 'BackgroundAppsToggle');
        const toggles = children.filter(c => this._isToggle(c) && !background.includes(c));
        const tail = [this._media, ...this._sliders.map(([i]) => i),
            ...background, this._system].filter(c => c);
        [...toggles, ...tail].forEach(c => grid.set_child_above_sibling(c, null));

        // An odd toggle would leave a hole: let the last one fill the row.
        for (const t of toggles)
            grid.layout_manager.child_set_property(grid, t, 'column-span', 1);
        const shown = toggles.filter(t => t.visible);
        if (shown.length % 2)
            grid.layout_manager.child_set_property(grid, shown.at(-1), 'column-span', 2);
    }

    disable() {
        this._menu.disconnectObject(this);
        if (this._powerAnchor)
            this._powerAnchor.source = this._powerSource;
        this._powerAnchor = this._powerSource = null;
        this._grid.disconnectObject(this);
        this._media.unwatch();
        this._media.destroy();
        this._media = null;
        for (const [item, card, content] of this._wrapped) {
            card.remove_child(content);
            item.set_child(content);
            card.destroy();
        }
        const alive = this._grid.get_children();
        alive.filter(c => this._isToggle(c) && c.constructor.name !== 'BackgroundAppsToggle')
            .forEach(c => this._grid.layout_manager.child_set_property(
                this._grid, c, 'column-span', 1));
        this._order.filter(c => alive.includes(c))
            .forEach(c => this._grid.set_child_above_sibling(c, null));
        this._menu.box.remove_style_class_name('macos-cc');
        this._wrapped = this._sliders = this._order = null;
        this._menu = this._grid = this._system = null;
    }
}
