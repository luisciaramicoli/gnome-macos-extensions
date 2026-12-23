import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const SLIDE_IN_MS = 520;
const SLIDE_OUT_MS = 320;

// Move the pieces of a GNOME banner into the macOS arrangement:
// [big app icon] [title ........ time]
//                [body              ]
function restyle(banner) {
    if (!banner || banner._macStyled)
        return;
    banner._macStyled = true;
    banner.add_style_class_name('macos-banner');

    const {source} = banner.notification;
    const header = banner._header;
    const row = banner._icon.get_parent();

    const appIcon = new St.Icon({
        style_class: 'macos-banner-icon',
        y_align: Clutter.ActorAlign.CENTER,
        gicon: source.icon ?? banner.icon ??
            new Gio.ThemedIcon({name: 'preferences-system-notifications'}),
        fallback_icon_name: 'application-x-executable',
    });
    row.insert_child_at_index(appIcon, 0);
    appIcon.connect('notify::is-symbolic', () => syncSymbolic());
    const syncSymbolic = () => {
        if (appIcon.is_symbolic)
            appIcon.add_style_class_name('symbolic');
        else
            appIcon.remove_style_class_name('symbolic');
    };
    syncSymbolic();

    // The notification's own image (contact photo, cover...) goes to the right.
    row.set_child_above_sibling(banner._icon, null);
    banner._icon.y_align = Clutter.ActorAlign.CENTER;
    if (!source.icon)
        banner._icon.hide();

    banner._mediaControls.visible = banner._mediaControls.get_n_children() > 0;

    // Title and time on the same line.
    const content = banner.titleLabel.get_parent();
    const titleRow = new St.BoxLayout({style_class: 'macos-banner-title-row', x_expand: true});
    content.insert_child_at_index(titleRow, 0);
    content.remove_child(banner.titleLabel);
    banner.titleLabel.x_expand = true;
    titleRow.add_child(banner.titleLabel);
    const {timeLabel, closeButton} = header;
    timeLabel.get_parent().remove_child(timeLabel);
    timeLabel.y_align = Clutter.ActorAlign.CENTER;
    titleRow.add_child(timeLabel);

    // Close button only while hovering.
    closeButton.get_parent().remove_child(closeButton);
    titleRow.add_child(closeButton);
    closeButton.add_style_class_name('macos-banner-close');
    closeButton.y_align = Clutter.ActorAlign.CENTER;
    const syncClose = () => {
        const over = banner.hover || closeButton.hover;
        closeButton.visible = over;
        timeLabel.visible = !over;
    };
    banner.connect('notify::hover', syncClose);
    closeButton.connect('notify::hover', syncClose);
    syncClose();
    header.hide();
}

export default class MacNotificationsExtension extends Extension {
    enable() {
        const tray = Main.messageTray;
        this._injections = new InjectionManager();
        this._alignment = tray.bannerAlignment;
        tray.bannerAlignment = Clutter.ActorAlign.END;

        const offset = bin => bin.width + 24;

        this._injections.overrideMethod(tray, '_showNotification', original => function (...args) {
            this._bannerBin.translation_x = 0;
            this._macFresh = true;
            original.apply(this, args);
        });

        this._injections.overrideMethod(tray, '_updateShowingNotification', original => function (...args) {
            const fresh = this._macFresh;
            this._macFresh = false;
            restyle(this._banner);
            original.apply(this, args);

            // Replace GNOME's drop-and-pop with a slide from the right edge.
            const bin = this._bannerBin;
            const from = fresh ? offset(bin) : bin.translation_x;
            bin.remove_transition('y');
            bin.remove_transition('scale-x');
            bin.remove_transition('scale-y');
            bin.remove_transition('opacity');
            bin.set({y: 0, scale_x: 1, scale_y: 1, opacity: 255, translation_x: from});
            this._notificationState = 1; // SHOWING
            bin.ease({
                translation_x: 0,
                duration: SLIDE_IN_MS,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onComplete: () => {
                    this._notificationState = 2; // SHOWN
                    this._showNotificationCompleted();
                    this._updateState();
                },
            });
        });

        this._injections.overrideMethod(tray, '_hideNotification', original => function (animate) {
            original.call(this, animate);
            if (!animate || this._notificationState !== 3 /* HIDING */)
                return;
            const bin = this._bannerBin;
            bin.remove_transition('opacity');
            bin.opacity = 255;
            // GNOME finishes hiding when its own "y" transition ends, so keep
            // that one running (on an unused property) and slide sideways.
            const t = bin.get_transition('y');
            if (t) {
                t.set_duration(SLIDE_OUT_MS);
                t.set_to(bin.y);
            }
            bin.ease({
                translation_x: offset(bin),
                duration: SLIDE_OUT_MS,
                mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            });
        });
    }

    disable() {
        this._injections.clear();
        this._injections = null;
        Main.messageTray.bannerAlignment = this._alignment;
        Main.messageTray._bannerBin.translation_x = 0;
        delete Main.messageTray._macFresh;
    }
}
