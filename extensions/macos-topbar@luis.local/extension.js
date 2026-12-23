import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

// wl-copy (used by terminal apps to copy text) opens an invisible window for
// a split second because Mutter has no data-control protocol. Hide it.
const CLIPBOARD_HELPER = 'io.github.bugaevc.wl-clipboard';

function isClipboardHelper(app) {
    if (!app)
        return false;
    if ((app.get_id() ?? '').startsWith(CLIPBOARD_HELPER))
        return true;
    const wins = app.get_windows();
    return wins.length > 0 && wins.every(w => w.get_wm_class() === CLIPBOARD_HELPER);
}

export default class MacTopBarExtension extends Extension {
    enable() {
        const panel = Main.panel;

        // Keep the helper out of the dock and Alt+Tab.
        const origGetRunning = Shell.AppSystem.prototype.get_running;
        this._origGetRunning = origGetRunning;
        this._patchedGetRunning = function (...args) {
            return origGetRunning.apply(this, args).filter(a => !isClipboardHelper(a));
        };
        Shell.AppSystem.prototype.get_running = this._patchedGetRunning;
        panel.add_style_class_name('macos-topbar');

        // Clock: move from the center to the far right.
        this._dateMenu = panel.statusArea.dateMenu;
        const clock = this._dateMenu.container;
        this._clockParent = clock.get_parent();
        this._clockIndex = this._clockParent.get_children().indexOf(clock);
        this._clockParent.remove_child(clock);
        panel._rightBox.add_child(clock);

        // Bold name of the focused app, next to the logo.
        this._label = new St.Label({
            style_class: 'macos-topbar-appname',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._labelBin = new St.Bin({
            style_class: 'panel-button macos-topbar-appname-bin',
            child: this._label,
            reactive: false,
        });
        panel._leftBox.insert_child_at_index(this._labelBin, 1);

        this._tracker = Shell.WindowTracker.get_default();
        this._focusId = this._tracker.connect('notify::focus-app', () => this._update());
        this._showId = Main.overview.connect('showing', () => this._update());
        this._hideId = Main.overview.connect('hidden', () => this._update());
        this._update();
    }

    _update() {
        const app = this._tracker.focus_app;
        // Don't flicker the app name while wl-copy briefly takes focus.
        if (isClipboardHelper(app))
            return;
        const name = Main.overview.visible || !app ? '' : app.get_name();
        this._label.text = name;
        this._labelBin.visible = name !== '';
    }

    disable() {
        const panel = Main.panel;
        if (Shell.AppSystem.prototype.get_running === this._patchedGetRunning)
            Shell.AppSystem.prototype.get_running = this._origGetRunning;
        this._origGetRunning = this._patchedGetRunning = null;
        this._tracker.disconnect(this._focusId);
        Main.overview.disconnect(this._showId);
        Main.overview.disconnect(this._hideId);
        this._labelBin.destroy();
        this._labelBin = this._label = null;

        const clock = this._dateMenu.container;
        clock.get_parent()?.remove_child(clock);
        this._clockParent.insert_child_at_index(clock, this._clockIndex);
        this._dateMenu = this._clockParent = null;

        panel.remove_style_class_name('macos-topbar');
    }
}
