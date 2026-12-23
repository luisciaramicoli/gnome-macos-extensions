import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WindowManager from 'resource:///org/gnome/shell/ui/windowManager.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

// ---- Tweak here -----------------------------------------------------------
const OPEN = {from: 0.80, ms: 340};       // initial size and duration
const CLOSE = {to: 0.88, ms: 210};
const DIALOG_OPEN = {from: 0.90, ms: 220};
const DIALOG_CLOSE = {to: 0.94, ms: 150};
const SNAP_MS = 340;                      // window snapping, maximizing...
const PREVIEW_MS = 280;                   // preview while dragging to an edge
const PREVIEW_GAP = 8;                    // space around the preview
// ---------------------------------------------------------------------------

export default class MacWindowsExtension extends Extension {
    enable() {
        // GNOME binds its open/close handlers at startup, so they can't be
        // replaced. Both ask _shouldAnimateActor() and then call actor.ease()
        // once: that call is where our animation goes in.
        const original = this._original = Main.wm._shouldAnimateActor;
        this._patched = function (actor, types) {
            const animate = original.call(this, actor, types);
            const {stack} = new Error();
            const opening = stack.includes('_mapWindow@');
            const closing = stack.includes('_destroyWindow@');
            const resizing = stack.includes('_sizeChangeWindow@');
            if (animate && (opening || closing) &&
                St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE)
                interceptEase(actor, opening);
            else if (animate && resizing)
                interceptResize(actor);
            return animate;
        };
        Main.wm._shouldAnimateActor = this._patched;
        this._patchPreview();
    }

    _patchPreview() {
        this._injections = new InjectionManager();
        const proto = WindowManager.TilePreview.prototype;
        this._injections.overrideMethod(proto, 'open',
            original => function (window, tileRect, monitorIndex) {
                const known = this._rect;
                original.call(this, window, tileRect, monitorIndex);
                if (!this._rect || this._rect === known)
                    return;
                this.ease({
                    x: tileRect.x + PREVIEW_GAP,
                    y: tileRect.y + PREVIEW_GAP,
                    width: tileRect.width - 2 * PREVIEW_GAP,
                    height: tileRect.height - 2 * PREVIEW_GAP,
                    opacity: 255,
                    duration: PREVIEW_MS,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            });
        this._injections.overrideMethod(proto, '_updateStyle',
            original => function (...args) {
                original.apply(this, args);
                this.add_style_class_name('macos-tile-preview');
            });
    }

    disable() {
        if (Main.wm._shouldAnimateActor === this._patched)
            Main.wm._shouldAnimateActor = this._original;
        this._original = this._patched = null;
        this._injections.clear();
        this._injections = null;
    }
}

function interceptEase(actor, opening) {
    const dialog = actor.meta_window.get_window_type() !== Meta.WindowType.NORMAL;

    // Closed while still opening: carry on from the current size.
    delete actor.ease;
    const {ease} = actor;
    actor.ease = function (params) {
        // Only the open/close call; a resize may slip in before it.
        const ours = opening
            ? params.scale_x === 1 && params.opacity === 255
            : params.opacity === 0 || params.scale_y === 0;
        if (!ours)
            return ease.call(this, params);
        delete this.ease;

        this.set_pivot_point(0.5, 0.5);
        if (opening) {
            const {from, ms} = dialog ? DIALOG_OPEN : OPEN;
            this.set({scale_x: from, scale_y: from, opacity: 0});
            // The fade is quicker than the zoom, so the window is already
            // solid while it settles.
            ease.call(this, {
                opacity: 255,
                duration: ms * 0.5,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            return ease.call(this, {
                scale_x: 1,
                scale_y: 1,
                duration: ms,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: params.onStopped,
            });
        }
        const {to, ms} = dialog ? DIALOG_CLOSE : CLOSE;
        return ease.call(this, {
            scale_x: to,
            scale_y: to,
            opacity: 0,
            duration: ms,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onStopped: params.onStopped,
        });
    };
}

// Snap to an edge, maximize and restore: same movement, slower and softer.
function interceptResize(actor) {
    delete actor.ease;
    const {ease} = actor;
    actor.ease = function (params) {
        const info = this.__animationInfo;
        if (!info?.clone || params.scale_x !== 1 || params.translation_x !== 0)
            return ease.call(this, params);
        delete this.ease;

        // The old picture of the window moves along and fades out early, so
        // the stretched content is barely seen.
        const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
        const {clone, oldRect} = info;
        const rect = this.meta_window.get_frame_rect();
        if (St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE) {
            clone.ease({
                x: rect.x,
                y: rect.y,
                scale_x: rect.width / oldRect.width,
                scale_y: rect.height / oldRect.height,
                duration: SNAP_MS,
                mode,
            });
        }
        clone.ease({opacity: 0, duration: SNAP_MS * 0.6, mode});
        return ease.call(this, {...params, duration: SNAP_MS, mode});
    };
}
