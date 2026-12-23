import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import St from 'gi://St';

// Lighter, brighter blur than GNOME's default (radius 90, brightness 0.65),
// so the wallpaper is still recognizable, like on macOS.
const BLUR_RADIUS = 36;
const BLUR_BRIGHTNESS = 0.78;

// How far up to draw the clock, as a fraction of the screen height.
// Only the labels are shifted (translation), so GNOME's layout and its
// clock/password animations are untouched.
const RAISE = 0.28;

// Put the date above the time and raise it, like macOS.
function restyle(dialog) {
    const clock = dialog?._clock;
    if (!clock?._date || !clock?._time)
        return;
    clock.set_child_below_sibling(clock._date, clock._time);
    clock.add_style_class_name('macos-lock-clock');
    const height = Main.layoutManager.primaryMonitor?.height ?? 1080;
    const dy = -Math.round(height * RAISE);
    for (const label of [clock._date, clock._time])
        label.translation_y = dy;
}

function unstyle(dialog) {
    const clock = dialog?._clock;
    if (!clock?._date || !clock?._time)
        return;
    clock.set_child_above_sibling(clock._date, clock._time);
    clock.remove_style_class_name('macos-lock-clock');
    for (const label of [clock._date, clock._time])
        label.translation_y = 0;
}

export default class MacLockScreenExtension extends Extension {
    enable() {
        // The extension stays enabled while locked (session-modes),
        // so patching only happens once per login.
        if (this._origInit)
            return;
        const origInit = UnlockDialog.prototype._init;
        this._origInit = origInit;
        UnlockDialog.prototype._init = function (...args) {
            origInit.apply(this, args);
            restyle(this);
        };

        const origEffects = UnlockDialog.prototype._updateBackgroundEffects;
        this._origEffects = origEffects;
        UnlockDialog.prototype._updateBackgroundEffects = function (...args) {
            origEffects?.apply(this, args);
            const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
            for (const widget of this._backgroundGroup ?? []) {
                widget.get_effect('blur')?.set({
                    radius: BLUR_RADIUS * scale,
                    brightness: BLUR_BRIGHTNESS,
                });
            }
        };
        restyle(Main.screenShield?._dialog);
    }

    disable() {
        // Called when the session ends or the user turns it off.
        if (!this._origInit)
            return;
        UnlockDialog.prototype._init = this._origInit;
        this._origInit = null;
        if (this._origEffects)
            UnlockDialog.prototype._updateBackgroundEffects = this._origEffects;
        this._origEffects = null;
        unstyle(Main.screenShield?._dialog);
    }
}
