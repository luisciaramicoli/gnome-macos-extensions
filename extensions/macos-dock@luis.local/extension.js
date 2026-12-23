import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// ---- Tweak here -----------------------------------------------------------
const MAX_SCALE = 1.7;      // size of the icon under the pointer
const REACH = 2.8;          // how many icons to each side are affected
const GROW_MS = 170;        // growing: higher = slower and softer
const SHRINK_MS = 210;      // shrinking back when the pointer leaves
const GLIDE_MS = 45;        // smoothing while moving between icons
const BOUNCE_HEIGHT = 0.62; // fraction of the icon size
const BOUNCE_MS = 330;      // time going up (same going down)
const BOUNCE_MAX_MS = 10000;
// ---------------------------------------------------------------------------

const DTD_NAME = 'dashtodockContainer';
const TEXTURE_FACTOR = 2;   // icons are rendered at 2x so they stay sharp
const HEADROOM = 220;       // px above the dock where icons may be drawn

const animationsEnabled = () => St.Settings.get().enable_animations;

// Horizontal margins set by the theme (we only add to them).
const cssMargins = item => {
    const node = item.get_theme_node?.();
    return node ? [node.get_margin(St.Side.LEFT), node.get_margin(St.Side.RIGHT)] : [0, 0];
};

class DockMagnifier {
    constructor(dock) {
        this._dock = dock;
        this._dash = dock.dash;
        this._amp = 0;
        this._speed = 0;
        this._dragging = false;
        this._menuOpen = false;
        this._px = 0;
        this._last = '';
        this._sharp = new Map();
        this._launchPatched = new Map();
        this._bouncing = new Map();
        this._margins = new Map();

        // Let the icons be drawn outside of the dock.
        const {_boxContainer: outer, _box: inner} = this._dash;
        this._redirect = this._dash.offscreen_redirect;
        this._dash.offscreen_redirect = 0;
        outer.clip_to_view = false;
        inner.clip_to_view = false;
        // The scroll view's edge fade also cuts whatever sticks out.
        // The theme asks for it, and St recreates it on every style change
        // (hover, app opened...), so turn it off in the style itself.
        this._viewStyle = this._dash._scrollView.get_style();
        this._dash._scrollView.set_style(
            `${this._viewStyle ?? ''} -st-hfade-offset: 0px; -st-vfade-offset: 0px;`);
        this._removeFade();
        const slideBox = dock._box;
        const proto = Object.getPrototypeOf(slideBox);
        slideBox.set_clip = function (x, y, w, h) {
            proto.set_clip.call(this, x - HEADROOM, y - HEADROOM,
                w + 2 * HEADROOM, h + HEADROOM);
        };
        dock._slider.queue_relayout();

        this._timeline = new Clutter.Timeline({
            actor: dock, duration: 1000, repeat_count: -1,
        });
        this._timeline.connect('new-frame', () => this._frame());

        slideBox.connectObject('notify::hover', () => this._wake(), this);
        this._dash.connectObject(
            'menu-opened', () => (this._menuOpen = true),
            'menu-closed', () => {
                this._menuOpen = false;
                this._wake();
            }, this);
        inner.connectObject(
            'child-added', () => this._queuePrepare(),
            'child-removed', () => (this._last = ''), this);
        Main.overview.connectObject(
            'item-drag-begin', () => (this._dragging = true),
            'item-drag-end', () => (this._dragging = false),
            'item-drag-cancelled', () => (this._dragging = false), this);
        Shell.AppSystem.get_default().connectObject('app-state-changed', (_s, app) => {
            if (app.state !== Shell.AppState.STARTING)
                return;
            this._dash.getAppIcons().filter(i => i.app === app).forEach(i => this.bounce(i));
        }, this);
        dock.connectObject('destroy', () => this.destroy(true), this);

        this._prepare();
        this._wake(); // the pointer may already be on the dock
    }

    // Safety net, in case something adds the fade anyway.
    _removeFade() {
        const view = this._dash._scrollView;
        for (const effect of view.get_effects())
            view.remove_effect(effect);
    }

    // Everything in the dock, left to right.
    _items() {
        const items = this._dash._box.get_children().filter(c => c.visible);
        const apps = this._dash._showAppsIcon;
        if (apps?.visible && !items.includes(apps)) {
            if (apps.get_parent()?.get_first_child() === apps)
                items.unshift(apps);
            else
                items.push(apps);
        }
        return items;
    }

    _baseIcon(item) {
        const icon = item === this._dash._showAppsIcon ? item.icon : item.child?.icon;
        return icon?.setIconSize ? icon : null;
    }

    _queuePrepare() {
        this._last = '';
        if (this._prepareId)
            return;
        this._prepareId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            this._prepareId = 0;
            this._prepare();
        });
    }

    _prepare() {
        for (const item of this._items()) {
            const base = this._baseIcon(item);
            if (!base || this._sharp.has(base))
                continue;
            this._sharpen(base);
            base.reactive = true; // the enlarged part also counts as the icon

            const appIcon = item.child;
            if (appIcon?.app && appIcon.animateLaunch) {
                appIcon.animateLaunch = () => this.bounce(appIcon);
                this._launchPatched.set(appIcon, true);
                appIcon.connectObject('destroy', () => {
                    this._launchPatched.delete(appIcon);
                    this._bouncing.delete(appIcon);
                }, this);
            }
        }
    }

    // Draw the texture at 2x and scale it down, so zooming in isn't blurry.
    _sharpen(base) {
        const own = Object.hasOwn(base, 'createIcon');
        const orig = base.createIcon;
        base.createIcon = size => {
            const icon = orig.call(base, size * TEXTURE_FACTOR);
            if (!icon)
                return icon;
            const px = size * St.ThemeContext.get_for_stage(global.stage).scale_factor;
            icon.set_scale(1 / TEXTURE_FACTOR, 1 / TEXTURE_FACTOR);
            const holder = new Clutter.Actor({width: px, height: px});
            holder.add_child(icon);
            return holder;
        };
        this._sharp.set(base, {own, orig});
        base.connectObject('destroy', () => this._sharp.delete(base), this);
        base.update();
    }

    _wake() {
        if (!this._timeline.is_playing()) {
            this._removeFade();
            this._lastTime = 0;
            this._timeline.start();
        }
    }

    _frame() {
        const now = GLib.get_monotonic_time() / 1000;
        const dt = this._lastTime ? Math.min(now - this._lastTime, 50) : 16;
        this._lastTime = now;

        const hover = this._dock._box.hover;
        const active = !this._dragging && (hover || this._menuOpen);
        const animate = animationsEnabled();

        if (hover && active && !this._menuOpen) {
            const x = global.get_pointer()[0];
            // Start right at the pointer, then glide after it.
            const glide = animate && this._amp > 0.02 ? 1 - Math.exp(-dt / GLIDE_MS) : 1;
            this._px += (x - this._px) * glide;
            if (Math.abs(x - this._px) < 0.2)
                this._px = x;
        }

        // Critically damped spring: eases in and out, never overshoots, and
        // keeps its speed when the direction changes halfway.
        const target = active ? 1 : 0;
        if (animate) {
            const omega = 2 / (active ? GROW_MS : SHRINK_MS);
            const decay = Math.exp(-omega * dt);
            const diff = this._amp - target;
            const temp = (this._speed + omega * diff) * dt;
            this._speed = (this._speed - omega * temp) * decay;
            this._amp = Math.clamp(target + (diff + temp) * decay, 0, 1);
        }
        if (!animate || Math.abs(target - this._amp) < 0.002) {
            this._amp = target;
            this._speed = 0;
        }

        this._apply();

        if (this._amp === 0 && !active)
            this._timeline.stop();
    }

    _apply() {
        const key = `${this._px}:${this._amp}`;
        if (key === this._last)
            return;
        this._last = key;
        this._removeFade();

        const items = this._items();
        if (!items.length)
            return;
        const spacing = this._dash._box.get_theme_node().get_length('spacing');
        const css = items.map(cssMargins);
        const widths = items.map((item, i) =>
            item.get_preferred_width(-1)[1] - item.margin_left - item.margin_right +
            css[i][0] + css[i][1]);
        const total = widths.reduce((a, b) => a + b, 0) + spacing * (items.length - 1);

        // The dock is centered, so its resting position is known even while
        // enlarged. Measuring against it avoids feedback (jitter).
        const m = Main.layoutManager.monitors[this._dock.monitorIndex] ??
            Main.layoutManager.primaryMonitor;
        const left = m.x + (m.width - total) / 2;
        const px = Math.clamp(this._px, left, left + total);
        const pitch = this._dash.iconSize *
            St.ThemeContext.get_for_stage(global.stage).scale_factor + 14;

        // Never grow past the space the dock may use.
        const room = Math.max(0, m.width - 40 - total);
        const maxScale = 1 + Math.min(MAX_SCALE - 1, room / (REACH * pitch));

        let x = left, before = 0, after = 0;
        const sizes = items.map((item, i) => {
            const w = widths[i];
            const base = this._baseIcon(item);
            const d = Math.abs(x + w / 2 - px) / pitch;
            const wave = d < REACH ? Math.cos(d / REACH * Math.PI / 2) ** 2 : 0;
            const scale = base ? 1 + (maxScale - 1) * wave * this._amp : 1;
            const extra = (scale - 1) * w;
            const part = Math.clamp((px - x) / w, 0, 1);
            before += extra * part;
            after += extra * (1 - part);
            x += w + spacing;
            return {item, base, scale, extra};
        });

        // Layout works in whole pixels, which makes slow movements shake. So
        // give it whole numbers (an even total keeps the centering exact) and
        // move each icon by the leftover fraction.
        const totalExtra = 2 * Math.round((before + after) / 2);
        // Keep the point under the pointer still.
        const shift = Math.round((after - before) / 2);
        let sum = 0, done = 0;
        sizes.forEach(({item, base, scale, extra}, i) => {
            const end = i === sizes.length - 1 ? totalExtra : Math.round(sum + extra);
            const whole = end - done;
            const lead = Math.floor(whole / 2);
            this._setMargins(item, css[i][0] + lead, css[i][1] + whole - lead);
            if (base) {
                const pad = base.get_theme_node().get_padding(St.Side.BOTTOM);
                base.set_pivot_point(0.5, base.height ? 1 - pad / base.height : 1);
                base.set_scale(scale, scale);
                const ideal = sum + extra / 2 - before;
                const laidOut = done + lead - totalExtra / 2 + shift;
                base.translation_x = ideal - laidOut;
                if (item.label)
                    item.label.translation_y = -(scale - 1) * this._dash.iconSize;
            }
            sum += extra;
            done = end;
        });
        this._dock.translation_x = shift;
    }

    // St puts the theme's margins back whenever an item changes style (click,
    // focus, app opened...). With the pointer still nothing would redo ours and
    // the big icon would cover its neighbours, so restore them right away.
    _setMargins(item, left, right) {
        if (!this._margins.has(item)) {
            const restore = () => {
                const [l, r] = this._margins.get(item);
                if (this._amp === 0 || (item.margin_left === l && item.margin_right === r))
                    return;
                item.margin_left = l;
                item.margin_right = r;
                this._last = ''; // the theme's own margins may have changed
            };
            item.connectObject(
                'notify::margin-left', restore,
                'notify::margin-right', restore,
                'destroy', () => this._margins.delete(item), this);
        }
        this._margins.set(item, [left, right]);
        item.margin_left = left;
        item.margin_right = right;
    }

    bounce(appIcon) {
        if (this._bouncing.has(appIcon) || !animationsEnabled())
            return;
        this._removeFade();
        const base = appIcon.icon;
        const {app} = appIcon;
        const once = app.state === Shell.AppState.RUNNING;
        const start = GLib.get_monotonic_time() / 1000;
        this._bouncing.set(appIcon, true);

        const jump = () => base.ease({
            translation_y: -this._dash.iconSize * BOUNCE_HEIGHT,
            duration: BOUNCE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => base.ease({
                translation_y: 0,
                duration: BOUNCE_MS,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    const elapsed = GLib.get_monotonic_time() / 1000 - start;
                    if (!once && this._bouncing.has(appIcon) && elapsed < BOUNCE_MAX_MS &&
                        app.state !== Shell.AppState.RUNNING)
                        jump();
                    else
                        this._bouncing.delete(appIcon);
                },
            }),
        });
        jump();
    }

    destroy(dockGone = false) {
        if (!this._dock)
            return;
        const dock = this._dock;
        this._dock = null;
        this._timeline.stop();
        this._timeline = null;
        if (this._prepareId)
            GLib.source_remove(this._prepareId);
        this._prepareId = 0;
        Main.overview.disconnectObject(this);
        Shell.AppSystem.get_default().disconnectObject(this);
        this._bouncing.clear();
        if (dockGone)
            return;

        dock.disconnectObject(this);
        dock._box.disconnectObject(this);
        this._dash.disconnectObject(this);
        this._dash._box.disconnectObject(this);
        for (const item of this._margins.keys())
            item.disconnectObject(this);
        this._margins.clear();
        for (const item of this._items()) {
            [item.margin_left, item.margin_right] = cssMargins(item);
            if (item.label)
                item.label.translation_y = 0;
        }
        for (const [base, {own, orig}] of this._sharp) {
            base.disconnectObject(this);
            base.remove_all_transitions();
            base.set({scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0, reactive: false});
            if (own)
                base.createIcon = orig;
            else
                delete base.createIcon;
            base.update();
        }
        this._sharp.clear();
        for (const appIcon of this._launchPatched.keys()) {
            appIcon.disconnectObject(this);
            delete appIcon.animateLaunch;
        }
        this._launchPatched.clear();
        dock.translation_x = 0;
        // St adds the fade back by itself.
        this._dash._scrollView.set_style(this._viewStyle);
        delete dock._box.set_clip;
        this._dash._boxContainer.clip_to_view = true;
        this._dash._box.clip_to_view = true;
        this._dash.offscreen_redirect = this._redirect;
        dock._slider.queue_relayout();
    }
}

export default class MacDockExtension extends Extension {
    enable() {
        this._docks = new Map();
        // Dash to Dock may load after us and recreates its docks when
        // monitors or settings change.
        Main.uiGroup.connectObject('child-added', (_g, actor) => {
            if (actor.name === DTD_NAME)
                this._queueScan();
        }, this);
        this._queueScan();
    }

    _queueScan() {
        if (this._scanId)
            return;
        this._scanId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            this._scanId = 0;
            for (const dock of Main.uiGroup.get_children()) {
                // Only horizontal docks: that's what this effect is made for.
                if (dock.name !== DTD_NAME || this._docks.has(dock) ||
                    !dock.dash?._isHorizontal)
                    continue;
                this._docks.set(dock, new DockMagnifier(dock));
                dock.connectObject('destroy', () => this._docks.delete(dock), this);
            }
        });
    }

    disable() {
        if (this._scanId)
            GLib.source_remove(this._scanId);
        this._scanId = 0;
        Main.uiGroup.disconnectObject(this);
        for (const [dock, magnifier] of this._docks) {
            dock.disconnectObject(this);
            magnifier.destroy();
        }
        this._docks = null;
    }
}
