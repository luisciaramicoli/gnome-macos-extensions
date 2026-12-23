import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {PACKAGE_VERSION} from 'resource:///org/gnome/shell/misc/config.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// Logo file inside the shell theme's "assets" folder.
// For the apple, use 'activities-apple.svg'.
const LOGO = 'activities.svg';
const MAX_RECENT = 8;

function logoIcon() {
    const file = Main.getThemeStylesheet()?.get_parent()?.get_child('assets').get_child(LOGO);
    return file?.query_exists(null)
        ? new Gio.FileIcon({file})
        : new Gio.ThemedIcon({name: 'start-here-symbolic'});
}

function openApp(...ids) {
    const system = Shell.AppSystem.get_default();
    const app = ids.map(id => system.lookup_app(id)).find(a => a);
    app?.activate();
}

function readText(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return new TextDecoder().decode(bytes);
    } catch {
        return '';
    }
}

// ---- Recent items ---------------------------------------------------------
async function recentFiles() {
    const privacy = new Gio.Settings({schema_id: 'org.gnome.desktop.privacy'});
    if (!privacy.get_boolean('remember-recent-files'))
        return [];
    const file = Gio.File.new_for_path(
        GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']));
    const text = await new Promise(resolve => {
        file.load_contents_async(null, (f, res) => {
            try {
                resolve(new TextDecoder().decode(f.load_contents_finish(res)[1]));
            } catch {
                resolve('');
            }
        });
    });
    const entries = [...text.matchAll(/<bookmark href="([^"]+)"[^>]*?modified="([^"]+)"/g)]
        .map(([, uri, modified]) => ({
            uri: uri.replaceAll('&apos;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&'),
            modified,
        }))
        .filter(e => e.uri.startsWith('file://'))
        .sort((a, b) => b.modified.localeCompare(a.modified));
    const result = [];
    for (const {uri} of entries.slice(0, 40)) {
        const f = Gio.File.new_for_uri(uri);
        if (f.query_file_type(Gio.FileQueryInfoFlags.NONE, null) !== Gio.FileType.REGULAR)
            continue;
        const name = f.get_basename();
        const [type] = Gio.content_type_guess(name, null);
        result.push({uri, name, gicon: Gio.content_type_get_icon(type)});
        if (result.length === MAX_RECENT)
            break;
    }
    return result;
}

// ---- About this computer --------------------------------------------------
async function graphicsCards() {
    try {
        const proc = Gio.Subprocess.new(['lspci', '-mm'],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const out = await new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    resolve(p.communicate_utf8_finish(res)[1]);
                } catch (e) {
                    reject(e);
                }
            });
        });
        return out.split('\n').filter(l => /"(VGA|3D|Display)[^"]*"/.test(l)).map(l => {
            const [, vendor = '', device = ''] = [...l.matchAll(/"([^"]*)"/g)].map(m => m[1]);
            const name = device.match(/\[([^\]]+)\]/)?.[1] ?? device;
            return `${vendor.split(' ')[0]} ${name}`;
        });
    } catch {
        return [];
    }
}

const AboutDialog = GObject.registerClass(
class AboutDialog extends ModalDialog.ModalDialog {
    _init() {
        super._init({styleClass: 'macos-about'});

        const dmi = n => readText(`/sys/class/dmi/id/${n}`).trim();
        const vendor = dmi('sys_vendor');
        // Lenovo keeps the commercial name in product_family.
        const model = (/lenovo/i.test(vendor) && dmi('product_family')) || dmi('product_name');
        const cpu = (readText('/proc/cpuinfo').match(/^model name\s*:\s*(.+)$/m)?.[1] ?? '')
            .replace(/\((R|TM)\)/g, '').replace(/\s+/g, ' ');
        const kib = Number(readText('/proc/meminfo').match(/^MemTotal:\s+(\d+)/m)?.[1] ?? 0);
        // The kernel reserves some memory; round up to the installed size.
        const gib = Math.ceil(kib / 1048576 / 4) * 4;

        const box = this.contentLayout;
        box.add_style_class_name('macos-about-content');
        box.add_child(new St.Icon({
            icon_name: 'computer-laptop',
            fallback_icon_name: 'computer',
            style_class: 'macos-about-icon',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        const title = vendor && !model.toLowerCase().startsWith(vendor.toLowerCase())
            ? `${vendor[0]}${vendor.slice(1).toLowerCase()} ${model}` : model;
        box.add_child(new St.Label({
            text: title || GLib.get_host_name(),
            style_class: 'macos-about-title',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        const grid = new Clutter.GridLayout({column_spacing: 12, row_spacing: 5});
        const table = new St.Widget({
            layout_manager: grid,
            style_class: 'macos-about-table',
            x_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(table);
        let row = 0;
        const add = (name, value) => {
            if (!value)
                return;
            grid.attach(new St.Label({
                text: name,
                style_class: 'macos-about-key',
                x_align: Clutter.ActorAlign.END,
            }), 0, row, 1, 1);
            grid.attach(new St.Label({text: value, style_class: 'macos-about-value'}), 1, row++, 1, 1);
        };
        add('Processador', cpu);
        add('Memória', gib ? `${gib} GB` : '');
        add('Sistema', GLib.get_os_info('PRETTY_NAME'));
        add('GNOME', PACKAGE_VERSION);
        this._destroyed = false;
        this.connect('destroy', () => (this._destroyed = true));
        graphicsCards().then(cards => {
            if (!this._destroyed)
                cards.forEach((c, i) => add(i ? '' : 'Gráficos', c));
        });

        this.setButtons([
            {
                label: 'Mais Informações…',
                action: () => {
                    this.close();
                    openApp('gnome-about-panel.desktop', 'org.gnome.Settings.desktop');
                },
            },
            {label: 'OK', action: () => this.close(), key: Clutter.KEY_Escape, default: true},
        ]);
    }
});

// ---- Force quit -----------------------------------------------------------
const ForceQuitDialog = GObject.registerClass(
class ForceQuitDialog extends ModalDialog.ModalDialog {
    _init() {
        super._init({styleClass: 'macos-force-quit'});
        const box = this.contentLayout;
        box.add_style_class_name('macos-force-quit-content');
        box.add_child(new St.Label({
            text: 'Forçar Encerramento de Aplicativos',
            style_class: 'macos-force-quit-title',
        }));
        this._message = new St.Label({style_class: 'macos-force-quit-text'});
        this._message.clutter_text.set({
            line_wrap: true,
            ellipsize: Pango.EllipsizeMode.NONE,
        });
        box.add_child(this._message);

        this._list = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scroll = new St.ScrollView({
            style_class: 'macos-force-quit-list',
            hscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            child: this._list,
            x_expand: true,
        });
        box.add_child(this._scroll);

        this.addButton({
            label: 'Cancelar',
            action: () => this.close(),
            key: Clutter.KEY_Escape,
        });
        this._quitButton = this.addButton({
            label: 'Forçar Encerrar',
            action: () => this._quit(),
        });

        this._system = Shell.AppSystem.get_default();
        this._system.connectObject('app-state-changed', () => this._refresh(), this);
        this._selected = null;
        this._refresh();
    }

    _refresh() {
        const apps = this._system.get_running().filter(a => a.get_windows().length);
        if (!apps.includes(this._selected))
            this._selected = apps[0] ?? null;
        this._confirming = false;

        this._list.destroy_all_children();
        this._rows = new Map();
        for (const app of apps) {
            const content = new St.BoxLayout({style_class: 'macos-force-quit-row-box', x_expand: true});
            content.add_child(app.create_icon_texture(28));
            content.add_child(new St.Label({
                text: app.get_name(),
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const row = new St.Button({
                style_class: 'macos-force-quit-row',
                child: content,
                can_focus: true,
                x_expand: true,
                accessible_name: app.get_name(),
            });
            row.connect('clicked', () => this._select(app));
            row.connect('key-focus-in', () => {
                this._select(app);
                ensureActorVisibleInScrollView(this._scroll, row);
            });
            this._rows.set(app, row);
            this._list.add_child(row);
        }
        this._sync();
    }

    _select(app) {
        if (this._selected !== app) {
            this._selected = app;
            this._confirming = false;
        }
        this._sync();
    }

    _sync() {
        for (const [app, row] of this._rows) {
            if (app === this._selected)
                row.add_style_pseudo_class('selected');
            else
                row.remove_style_pseudo_class('selected');
        }
        const name = this._selected?.get_name();
        if (!name)
            this._message.text = 'Nenhum aplicativo aberto.';
        else if (this._confirming)
            this._message.text = `Encerrar “${name}” agora? O que não foi salvo será perdido.`;
        else
            this._message.text = 'Se um aplicativo não responde, selecione-o e clique em Forçar Encerrar.';

        // Keep the same buttons, so the keyboard focus isn't lost.
        const quit = this._quitButton;
        quit.label = this._confirming ? 'Encerrar Agora' : 'Forçar Encerrar';
        quit.reactive = quit.can_focus = !!name;
        quit.set_style(this._confirming
            ? 'background-color: #d70015 !important; color: white !important;' : null);
    }

    _quit() {
        if (!this._selected)
            return;
        // Same as the Mac: ask once more, since unsaved work is lost.
        if (!this._confirming) {
            this._confirming = true;
            this._sync();
            return;
        }
        this._confirming = false;
        this._selected.get_windows().forEach(w => w.kill());
        this._sync();
    }
});

// ---- Menu -----------------------------------------------------------------
const AppleMenu = GObject.registerClass(
class AppleMenu extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0, 'Menu do sistema');
        this._extension = extension;
        this.add_style_class_name('macos-apple-button');
        this._logo = new St.Icon({gicon: logoIcon(), style_class: 'macos-apple-logo'});
        this.add_child(this._logo);
        St.ThemeContext.get_for_stage(global.stage).connectObject('changed',
            () => (this._logo.gicon = logoIcon()), this);

        this.menu.box.add_style_class_name('macos-apple-menu');
        this._actions = SystemActions.getDefault();

        this._add('Sobre Este Computador', () => new AboutDialog().open());
        this._separator();
        this._add('Ajustes do Sistema…', () => openApp('org.gnome.Settings.desktop'));
        this._add('Loja de Aplicativos…', () => openApp('org.gnome.Software.desktop'));
        this._separator();
        this._recent = new PopupMenu.PopupSubMenuMenuItem('Itens Recentes');
        this.menu.addMenuItem(this._recent);
        this._separator();
        this._add('Forçar Encerrar…', () => extension.openForceQuit(), 'Super+Alt+Esc');
        this._separator();
        this._suspend = this._add('Repousar', () => this._actions.activateSuspend());
        this._restart = this._add('Reiniciar…', () => this._actions.activateRestart());
        this._powerOff = this._add('Desligar…', () => this._actions.activatePowerOff());
        this._separator();
        this._lock = this._add('Bloquear Tela', () => this._actions.activateLockScreen(), 'Super+L');
        const user = GLib.get_real_name();
        this._add(`Encerrar Sessão de ${user && user !== 'Unknown' ? user : GLib.get_user_name()}…`,
            () => this._actions.activateLogout());

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._update();
        });
        this._fillRecent([]);
    }

    _add(text, action, shortcut = null) {
        const item = new PopupMenu.PopupMenuItem(text);
        item.label.x_expand = true;
        if (shortcut) {
            item.add_child(new St.Label({
                text: shortcut,
                style_class: 'macos-apple-shortcut',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        item.connect('activate', action);
        this.menu.addMenuItem(item);
        return item;
    }

    _separator() {
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    _update() {
        this._actions.forceUpdate();
        this._suspend.setSensitive(this._actions.canSuspend);
        this._restart.setSensitive(this._actions.canRestart);
        this._powerOff.setSensitive(this._actions.canPowerOff);
        this._lock.setSensitive(this._actions.canLockScreen);
        recentFiles().then(files => {
            if (this._recent)
                this._fillRecent(files);
        }).catch(logError);
    }

    _fillRecent(files) {
        // GNOME moves the selection here while the list is rebuilt; put it
        // back where it was.
        const selected = this._recent.active;
        this._recent.menu.removeAll();
        if (!files.length)
            this._recent.menu.addMenuItem(new PopupMenu.PopupMenuItem('Nenhum item', {reactive: false}));
        for (const {uri, name, gicon} of files) {
            const item = new PopupMenu.PopupImageMenuItem(name, gicon);
            item.label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
            item.connect('activate', () => {
                Gio.AppInfo.launch_default_for_uri_async(uri,
                    global.create_app_launch_context(global.get_current_time(), -1), null,
                    (_o, res) => {
                        try {
                            Gio.AppInfo.launch_default_for_uri_finish(res);
                        } catch (e) {
                            Main.notifyError(`Não foi possível abrir ${name}`, e.message);
                        }
                    });
            });
            this._recent.menu.addMenuItem(item);
        }
        if (!selected && this._recent.active) {
            this._recent.active = false;
            this.menu.actor.grab_key_focus();
        }
    }

    _onDestroy() {
        this._recent = null;
        St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
        super._onDestroy();
    }
});

export default class MacAppleMenuExtension extends Extension {
    enable() {
        this._button = new AppleMenu(this);
        Main.panel.addToStatusArea('macos-apple-menu', this._button, 0, 'left');

        // Takes the place of GNOME's "Activities" button. The overview is
        // still on the Super key.
        this._activities = Main.panel.statusArea.activities?.container ?? null;
        this._activities?.connectObject('notify::visible', c => {
            if (c.visible)
                c.hide();
        }, this);
        this._activities?.hide();

        this._settings = this.getSettings();
        Main.wm.addKeybinding('force-quit', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this.openForceQuit());
    }

    openForceQuit() {
        if (this._forceQuit)
            return;
        this._forceQuit = new ForceQuitDialog();
        this._forceQuit.connect('destroy', () => (this._forceQuit = null));
        this._forceQuit.open();
    }

    disable() {
        Main.wm.removeKeybinding('force-quit');
        this._forceQuit?.destroy();
        this._forceQuit = null;
        this._activities?.disconnectObject(this);
        this._activities?.show();
        this._activities = null;
        this._button.destroy();
        this._button = null;
        this._settings = null;
    }
}
