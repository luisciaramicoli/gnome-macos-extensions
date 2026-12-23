import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import Clutter from 'gi://Clutter';

const ROWS = 5;
const COLUMNS = 7;

export default class LaunchpadExtension extends Extension {
    enable() {
        const controls = Main.overview._overview._controls;
        this._controls = controls;
        const layout = controls.layout_manager;
        this._layout = layout;

        // App grid fills everything between the search entry and the dock.
        layout._getAppDisplayBoxForState = function (state, box, searchHeight, dashHeight, _wsBox, spacing) {
            const [width, height] = box.get_size();
            const {y1: startY} = this._workAreaBox;
            const appBox = new Clutter.ActorBox();
            if (state === ControlsState.APP_GRID)
                appBox.set_origin(0, startY + searchHeight + spacing);
            else
                appBox.set_origin(0, box.y2);
            appBox.set_size(width, height - searchHeight - spacing - dashHeight - spacing);
            return appBox;
        };

        // Fixed 7x5 grid, like Launchpad.
        this._grid = controls._appDisplay._grid;
        this._grid.setGridModes([{rows: ROWS, columns: COLUMNS}]);

        // GNOME only pushes overflow forward when a page gets bigger;
        // pull icons back so every page is filled up to 7x5.
        const lm = this._grid.layout_manager;
        const refill = () => {
            for (let pass = 0; pass < 2; pass++) {
                for (let i = 0; i < lm._pages.length; i++)
                    lm._fillItemVacancies(i);
            }
            this._grid.queue_relayout();
        };
        this._lm = lm;
        this._lmIds = [
            lm.connect('notify::rows-per-page', refill),
            lm.connect('notify::columns-per-page', refill),
        ];
        refill();

        // Launchpad has no side arrows: make them invisible and unclickable.
        const app = controls._appDisplay;
        this._arrows = [app._nextPageArrow, app._prevPageArrow].filter(a => a);
        for (const a of this._arrows) {
            a.set_opacity_override(0);
            a.reactive = false;
        }

        // The (invisible) workspaces are stacked above the app grid and would
        // steal hover/clicks from the top rows: put them below the grid.
        controls.set_child_below_sibling(controls._workspacesDisplay, controls._appDisplay);

        // Fade out the workspace previews while the app grid is shown.
        const update = () => {
            const v = controls._stateAdjustment.value;
            const ws = controls._workspacesDisplay;
            if (v <= 1) {
                ws.set_opacity_override(-1);
            } else {
                const f = Math.max(0, Math.min(1, 2 - v));
                ws.set_opacity_override(Math.round(255 * f * f));
            }
        };
        this._adjId = controls._stateAdjustment.connect('notify::value', update);
        update();

        controls.add_style_class_name('launchpad');
        layout.layout_changed();
    }

    disable() {
        const controls = this._controls;
        if (!controls)
            return;
        controls._stateAdjustment.disconnect(this._adjId);
        controls._workspacesDisplay.set_opacity_override(-1);
        controls.set_child_above_sibling(controls._workspacesDisplay, null);
        delete this._layout._getAppDisplayBoxForState;
        for (const a of this._arrows) {
            a.set_opacity_override(-1);
            a.reactive = true;
        }
        this._arrows = [];
        this._lmIds.forEach(id => this._lm.disconnect(id));
        this._lmIds = [];
        this._lm = null;
        this._grid.setGridModes(null);
        controls.remove_style_class_name('launchpad');
        this._layout.layout_changed();
        this._controls = this._layout = this._grid = null;
    }
}
