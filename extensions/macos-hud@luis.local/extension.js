import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OsdWindow from 'resource:///org/gnome/shell/ui/osdWindow.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

// ---- Tweak here -----------------------------------------------------------
const ICON_SIZES = [104, 88, 72, 56, 40, 28]; // Alt+Tab: biggest that fits
const SEGMENTS = 16;                          // volume/brightness steps
const OSD_FADE_IN = 140;
const OSD_FADE_OUT = 420;
// ---------------------------------------------------------------------------

// ---- Volume and brightness ------------------------------------------------
// GNOME's own level keeps running (hidden) and drives our segmented bar.
class MacOsd {
    constructor(osd) {
        this._osd = osd;
        const {_hbox: box, _vbox: vbox, _level: level} = osd;
        box.orientation = Clutter.Orientation.VERTICAL;
        box.add_style_class_name('macos-osd');

        vbox.remove_child(level);
        osd.add_child(level);
        level.opacity = 0;

        this._bar = new St.DrawingArea({
            style_class: 'macos-osd-bar',
            x_align: Clutter.ActorAlign.CENTER,
            visible: level.visible,
        });
        vbox.add_child(this._bar);
        this._bar.connect('repaint', () => this._draw());
        level.connectObject(
            'notify::visible', () => (this._bar.visible = level.visible),
            'notify::value', () => this._bar.queue_repaint(),
            'notify::maximum-value', () => this._bar.queue_repaint(), this);
        osd.connectObject('destroy', () => (this._osd = null), this);
    }

    _draw() {
        const {_level: level} = this._osd;
        const cr = this._bar.get_context();
        const [width, height] = this._bar.get_surface_size();
        const max = Math.max(1, level.maximum_value);
        const filled = level.value / max * SEGMENTS;
        // Above 100% (over-amplification) the segments turn orange.
        const normal = SEGMENTS / max;
        const gap = Math.max(2, Math.round(height / 4));
        const w = (width - gap * (SEGMENTS - 1)) / SEGMENTS;
        for (let i = 0; i < SEGMENTS; i++) {
            const x = i * (w + gap);
            cr.setSourceRGBA(1, 1, 1, 0.16);
            cr.rectangle(x, 0, w, height);
            cr.fill();
            const part = Math.clamp(filled - i, 0, 1);
            if (part <= 0.01)
                continue;
            if (i >= Math.round(normal))
                cr.setSourceRGBA(1, 0.62, 0.04, 1);
            else
                cr.setSourceRGBA(1, 1, 1, 0.95);
            cr.rectangle(x, 0, w * part, height);
            cr.fill();
        }
        cr.$dispose();
    }

    destroy() {
        const osd = this._osd;
        this._osd = null;
        if (!osd)
            return;
        osd.disconnectObject(this);
        const {_hbox: box, _vbox: vbox, _level: level} = osd;
        level.disconnectObject(this);
        this._bar.destroy();
        osd.remove_child(level);
        vbox.add_child(level);
        level.opacity = 255;
        box.orientation = Clutter.Orientation.HORIZONTAL;
        box.remove_style_class_name('macos-osd');
    }
}

// ---- Alt+Tab --------------------------------------------------------------
function setIconSize() { // replaces AppSwitcher._setIconSize
    const list = this._list;
    list.ensure_style();
    const node = this._items[0].get_theme_node();
    const pad = node.get_horizontal_padding() +
        node.get_border_width(St.Side.LEFT) + node.get_border_width(St.Side.RIGHT);
    const available = Main.layoutManager.primaryMonitor.width -
        this.get_parent().get_theme_node().get_horizontal_padding() -
        this.get_theme_node().get_horizontal_padding();
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const count = this._items.length;
    this._iconSize = ICON_SIZES.find(size =>
        (size * scale + pad) * count + list.spacing * (count - 1) <= available) ??
        ICON_SIZES.at(-1);
    for (const icon of this.icons)
        icon.set_size(this._iconSize);
}

function placeName(popup) {
    const {_macName: name, _switcherList: list} = popup;
    const item = list?._items[popup._selectedIndex];
    if (!name || !item)
        return;
    name.text = popup._items[popup._selectedIndex].app.get_name();
    const [x, y] = list.get_transformed_position();
    const [width, height] = list.get_transformed_size();
    const [itemX, itemY] = item.get_transformed_position();
    const [itemWidth, itemHeight] = item.get_transformed_size();
    const [, nameWidth] = name.get_preferred_width(-1);
    const [, nameHeight] = name.get_preferred_height(-1);
    const margin = 14;
    const ideal = itemX + (itemWidth - nameWidth) / 2;
    const last = Math.max(x + margin, x + width - margin - nameWidth);
    const top = itemY + itemHeight;
    name.set_position(
        Math.round(Math.clamp(ideal, x + margin, last)),
        Math.round(top + (y + height - top - nameHeight) / 2));
}

export default class MacHudExtension extends Extension {
    enable() {
        this._osds = new Map();
        this._injections = new InjectionManager();
        this._patchOsd();
        this._patchSwitcher();
    }

    _patchOsd() {
        const osds = this._osds;
        // Monitors come and go, so each window is restyled on first use.
        this._injections.overrideMethod(OsdWindow.OsdWindowManager.prototype,
            '_showOsdWindow', original => function (index, ...args) {
                const osd = this._osdWindows[index];
                if (osd && !osds.has(osd)) {
                    osds.set(osd, new MacOsd(osd));
                    osd.connect('destroy', () => osds.delete(osd));
                }
                original.call(this, index, ...args);
            });
        this._injections.overrideMethod(OsdWindow.OsdWindow.prototype,
            'show', original => function () {
                const appearing = !this.visible;
                original.call(this);
                // Pressed again while fading out: come back.
                if (this.visible && (appearing || this._macHiding)) {
                    this.ease({
                        opacity: 255,
                        duration: OSD_FADE_IN,
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    });
                }
                this._macHiding = false;
            });
        this._injections.overrideMethod(OsdWindow.OsdWindow.prototype,
            '_hide', () => function () {
                this._hideTimeoutId = 0;
                this._macHiding = true;
                this.ease({
                    opacity: 0,
                    duration: OSD_FADE_OUT,
                    mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                    onComplete: () => {
                        this._macHiding = false;
                        this._reset();
                        global.compositor.enable_unredirect();
                    },
                });
            });
    }

    _patchSwitcher() {
        const proto = AltTab.AppSwitcherPopup.prototype;
        this._injections.overrideMethod(proto, '_init', original => function (...args) {
            original.apply(this, args);
            const list = this._switcherList;
            list.add_style_class_name('macos-switcher');
            list._setIconSize = setIconSize;
            // Only the selected app shows its name, below the icon.
            for (const icon of this._items)
                icon.label.hide();
            for (const arrow of list._arrows)
                arrow.opacity = 0;
            const name = new St.Label({style_class: 'macos-switcher-name', opacity: 0});
            Main.uiGroup.add_child(name);
            this._macName = name;
            this.bind_property('opacity', name, 'opacity', 0);
            list._scrollView.hadjustment.connectObject(
                'notify::value', () => placeName(this), name);
            this.connect('destroy', () => {
                this._macName = null;
                name.destroy();
            });
        });
        this._injections.overrideMethod(proto, '_select', original => function (...args) {
            original.apply(this, args);
            placeName(this);
        });
        this._injections.overrideMethod(proto, '_showImmediately', original => function () {
            const waiting = this._initialDelayTimeoutId !== 0;
            original.call(this);
            if (!waiting)
                return;
            placeName(this);
            this.opacity = 0;
            this.ease({
                opacity: 255,
                duration: 110,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
    }

    disable() {
        this._injections.clear();
        this._injections = null;
        for (const osd of this._osds.values())
            osd.destroy();
        this._osds = null;
    }
}
