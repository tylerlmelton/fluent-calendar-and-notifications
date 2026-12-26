const Applet = imports.ui.applet;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GObject = imports.gi.GObject;
const Lang = imports.lang;
const Clutter = imports.gi.Clutter;
const Meta = imports.gi.Meta;
const Pango = imports.gi.Pango;
const St = imports.gi.St;
const Util = imports.misc.util;
const PopupMenu = imports.ui.popupMenu;
let LoginManager = null;
try {
    LoginManager = imports.misc.loginManager;
} catch (e) {
    // Cinnamon < 6.8 does not ship imports.misc.loginManager
}
const Settings = imports.ui.settings;
const CinnamonDesktop = imports.gi.CinnamonDesktop;
const Main = imports.ui.main;
const Separator = imports.ui.separator;

const Extension = imports.ui.extension;
const UUID = 'fluent-calendar@tylerlmelton';
const Me = (typeof Extension.getCurrentExtension === 'function')
    ? Extension.getCurrentExtension()
    : { imports: imports.ui.appletManager.applets[UUID] };

const Calendar = Me.imports.calendar;
const EventView = Me.imports.eventView;

const DAY_FORMAT = CinnamonDesktop.WallClock.lctime_format("cinnamon", "%A");
const DATE_FORMAT_SHORT = CinnamonDesktop.WallClock.lctime_format("cinnamon", _("%B %-e, %Y"));
const DATE_FORMAT_FULL = CinnamonDesktop.WallClock.lctime_format("cinnamon", _("%A, %B %-e, %Y"));

/* Holds the clock label and latches its width: grows to any wider string, but
 * only snaps back down when the width drops by more than ~2 average character
 * widths - ignores jitter from digit changes while still reclaiming space when
 * a whole word shrinks ("Saturday" -> "Sunday").
 *
 * The latch is applied to the bin's own width request rather than the label,
 * otherwise the label's natural width could never shrink again. */
const LatchedWidthBin = GObject.registerClass(
class LatchedWidthBin extends St.Bin {
    _init(params) {
        super._init(params);
        this._latchedWidth = 0;
    }

    resetLatch() {
        this._latchedWidth = 0;
        this.updateLatch();
    }

    _maxCharCount(actor) {
        if (!actor || !actor.visible)
            return 0;

        if (typeof actor.get_text === 'function')
            return actor.get_text().length;

        if (typeof actor.get_children === 'function') {
            let maxLen = 0;
            for (let child of actor.get_children()) {
                maxLen = Math.max(maxLen, this._maxCharCount(child));
            }
            return maxLen;
        }

        return 0;
    }

    updateLatch() {
        let child = this.get_child();
        if (!child)
            return;

        let [, natWidth] = child.get_preferred_width(-1);
        if (natWidth <= 0)
            return;

        let avgChar = natWidth / Math.max(1, this._maxCharCount(child));

        if (natWidth > this._latchedWidth ||
            natWidth < this._latchedWidth - 2 * avgChar) {
            this._latchedWidth = natWidth;
            this.queue_relayout();
        }
    }

    vfunc_get_preferred_width(forHeight) {
        let [min, nat] = super.vfunc_get_preferred_width(forHeight);
        return [Math.max(min, this._latchedWidth), Math.max(nat, this._latchedWidth)];
    }
});

class CinnamonCalendarApplet extends Applet.Applet {
    constructor(orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        try {
            this.menuManager = new PopupMenu.PopupMenuManager(this);
            this.orientation = orientation;
            this._willUnmount = false;
            this._portalSettings = null;
            this._portalColorSchemeId = 0;

            let isVertical = (orientation === St.Side.LEFT || orientation === St.Side.RIGHT);
            this.actor.set_style_class_name(isVertical ? 'fluent-calendar-slot vertical' : 'fluent-calendar-slot');

            this._clockLabel = new St.Label({
                style_class: 'applet-label'
            });
            this._clockLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

            this._stackedBox = new St.BoxLayout({
                vertical: true,
                style_class: 'fluent-clock-box'
            });

            this._timeLabel = new St.Label({
                style_class: 'applet-label fluent-clock-time'
            });
            this._timeLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

            this._dateLabel = new St.Label({
                style_class: 'applet-label fluent-clock-date'
            });
            this._dateLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

            this._stackedBox.add(this._timeLabel, { x_align: St.Align.END, x_fill: false });
            this._stackedBox.add(this._dateLabel, { x_align: St.Align.END, x_fill: false });

            this._clockContainer = new St.BoxLayout({ vertical: false });
            this._clockContainer.add(this._stackedBox, { expand: true, x_fill: true, y_align: St.Align.MIDDLE, y_fill: false });
            this._clockContainer.add(this._clockLabel, { expand: true, x_fill: false, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE, y_fill: false });
            this._clockLabel.hide();

            this._labelBin = new LatchedWidthBin({ x_fill: true });
            this._labelBin.set_child(this._clockContainer);

            this._panelTile = new St.BoxLayout({
                style_class: 'fluent-calendar-tile',
                vertical: isVertical,
                x_expand: true,
                y_expand: true
            });
            this._panelTile.add(this._labelBin, {
                expand: true,
                x_fill: true,
                y_align: St.Align.MIDDLE,
                y_fill: false
            });

            this.actor.add(this._panelTile, {
                expand: true,
                x_fill: true,
                y_fill: true
            });
            this.actor.set_label_actor(this._timeLabel);

            this.actor.connect('button-press-event', (actor, event) => {
                if (event.get_button() === 1 && !global.settings.get_boolean('panel-edit-mode')) {
                    this.actor.add_style_class_name('fluent-panel-pressed');
                }
                return Clutter.EVENT_PROPAGATE;
            });
            this.actor.connect('button-release-event', () => {
                this.actor.remove_style_class_name('fluent-panel-pressed');
                return Clutter.EVENT_PROPAGATE;
            });

            this._initPortalThemeWatcher();
            this._updatePanelTheme();

            this._initContextMenu();
            this.menu.setCustomStyleClass('calendar-background fluent-calendar-menu');

            this.settings = new Settings.AppletSettings(this, "fluent-calendar@tylerlmelton", this.instance_id);
            this.desktop_settings = new Gio.Settings({ schema_id: "org.cinnamon.desktop.interface" });

            this.clock = new CinnamonDesktop.WallClock();
            this.clock_notify_id = 0;
            this.theme_set_id = 0;
            this.panel_edit_mode_id = 0;

            // Events
            this.events_manager = new EventView.EventsManager(this.settings, this.desktop_settings);
            this.events_manager.connect("events-manager-ready", this._events_manager_ready.bind(this));
            this.events_manager.connect("has-calendars-changed", this._has_calendars_changed.bind(this));

            let box = new St.BoxLayout(
                {
                    style_class: 'calendar-main-box',
                    vertical: false
                }
            );
            this.menu.addActor(box);

            this.event_list = this.events_manager.get_event_list();
            this.event_list.connect("launched-calendar", Lang.bind(this.menu, this.menu.toggle));

            // hack to allow event list scrollbar to be dragged.
            this.event_list.connect("start-pass-events", Lang.bind(this.menu, () => {
                this.menu.passEvents = true;
            }));
            this.event_list.connect("stop-pass-events", Lang.bind(this.menu, () => {
                this.menu.passEvents = false;
            }));

            box.add_actor(this.event_list.actor);

            let calbox = new St.BoxLayout(
                {
                    vertical: true
                }
            );

            this.go_home_button = new St.BoxLayout(
                {
                    style_class: "calendar-today-home-button",
                    x_align: Clutter.ActorAlign.CENTER,
                    reactive: true,
                    vertical: true
                }
            );

            this.go_home_button.connect("enter-event", Lang.bind(this, (actor, event) => {
                actor.add_style_pseudo_class("hover");
            }));

            this.go_home_button.connect("leave-event", Lang.bind(this, (actor, event) => {
                actor.remove_style_pseudo_class("hover");
            }));

            this.go_home_button.connect("button-press-event", Lang.bind(this, (actor, event) => {
                if (event.get_button() == Clutter.BUTTON_PRIMARY) {
                    return Clutter.EVENT_STOP;
                }
            }));

            this.go_home_button.connect("button-release-event", Lang.bind(this, (actor, event) => {
                if (event.get_button() == Clutter.BUTTON_PRIMARY) {
                    // button immediately becomes non-reactive, so leave-event will never fire.
                    actor.remove_style_pseudo_class("hover");
                    this._resetCalendar();
                    return Clutter.EVENT_STOP;
                }
            }));

            calbox.add_actor(this.go_home_button);

            // Calendar
            this._day = new St.Label(
                {
                    style_class: "calendar-today-day-label"
                }
            );
            this.go_home_button.add_actor(this._day);

            // Date
            this._date = new St.Label(
                {
                    style_class: "calendar-today-date-label"
                }
            );
            this.go_home_button.add_actor(this._date);

            this._calendar = new Calendar.Calendar(this.settings, this.events_manager);
            this._calendar.connect("selected-date-changed", Lang.bind(this, this._updateClockAndDate));
            calbox.add_actor(this._calendar.actor);

            box.add_actor(calbox);

            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            let item = new PopupMenu.PopupMenuItem(_("Date and Time Settings"));
            item.connect("activate", Lang.bind(this, this._onLaunchSettings));

            this.menu.addMenuItem(item);

            this.settings.bind("show-events", "show_events", this._onSettingsChanged);
            this.settings.bind("stacked-date-format", "stacked_date_format", this._onSettingsChanged);
            this.settings.bind("lowercase-meridiem", "lowercase_meridiem", this._onSettingsChanged);
            this.settings.bind("use-custom-format", "use_custom_format", this._onSettingsChanged);
            this.settings.bind("custom-format", "custom_format", this._onSettingsChanged);
            this.settings.bind("custom-tooltip-format", "custom_tooltip_format", this._onSettingsChanged);
            this.settings.bind("keyOpen", "keyOpen", this._setKeybinding);
            this._setKeybinding();

            /* FIXME: Add gobject properties to the WallClock class to allow easier access from
             * its clients, and possibly a separate signal to notify of updates to these properties
             * (though GObject "changed" would be sufficient.) */
            this._desktopSettingsIds = [
                this.desktop_settings.connect("changed::clock-use-24h", () => this._onSettingsChanged()),
                this.desktop_settings.connect("changed::clock-show-seconds", () => this._onSettingsChanged()),
                this.desktop_settings.connect("changed::clock-show-date", () => this._onSettingsChanged())
            ];

            this._loginManager = null;
            this._loginManagerId = 0;
            this._sleepSignalId = 0;
            if (LoginManager) {
                this._loginManager = LoginManager.getLoginManager();
                this._loginManagerId = this._loginManager.connect('prepare-for-sleep', (aboutToSuspend) => {
                    if (!aboutToSuspend)
                        this._updateClockAndDate();
                });
            } else {
                try {
                    this._sleepSignalId = Gio.DBus.system.signal_subscribe(
                        'org.freedesktop.login1',
                        'org.freedesktop.login1.Manager',
                        'PrepareForSleep',
                        '/org/freedesktop/login1',
                        null,
                        Gio.DBusSignalFlags.NONE,
                        (_conn, _sender, _path, _iface, _signal, params) => {
                            let [aboutToSuspend] = params.deep_unpack();
                            if (!aboutToSuspend)
                                this._updateClockAndDate();
                        }
                    );
                } catch (e) {
                    global.logError(`fluent-calendar@tylerlmelton: Failed to subscribe to PrepareForSleep: ${e}`);
                }
            }

            // Change the format string if the mouse is over the calender to account for the tooltip.
            this._is_entered = false;
            this.actor.connect('enter-event', Lang.bind(this, function (menu, event) {
                this._is_entered = true;
                this._updateFormatString();
            }))
            this.actor.connect('leave-event', Lang.bind(this, function (menu, event) {
                this._is_entered = false;
                this.actor.remove_style_class_name('fluent-panel-pressed');
                this._updateFormatString();
            }))
        }
        catch (e) {
            global.logError(e);
        }
    }

    _setKeybinding() {
        if (typeof Main.keybindingManager.addXletHotKey === 'function') {
            Main.keybindingManager.addXletHotKey(this, "fluent-calendar-open", this.keyOpen, Lang.bind(this, this._openMenu));
        } else {
            Main.keybindingManager.addHotKey("fluent-calendar-open-" + this.instance_id, this.keyOpen, Lang.bind(this, this._openMenu));
        }
    }

    _clockNotify(obj, pspec, data) {
        this._updateClockAndDate();
    }

    on_applet_clicked(event) {
        this._openMenu();
    }

    _openMenu() {
        this.menu.toggle();
    }

    _onSettingsChanged() {
        this._updateFormatString();
        this._updateClockAndDate();
        this._labelBin.resetLatch();
        this.event_list.actor.visible = this.events_manager.is_active();
        this.events_manager.select_date(this._calendar.getSelectedDate(), true);
    }

    on_custom_format_button_pressed() {
        Util.spawnCommandLine("xdg-open https://cinnamon-spices.linuxmint.com/strftime.php");
    }

    _onLaunchSettings() {
        this.menu.close();
        Util.spawnCommandLine("cinnamon-settings calendar");
    }

    _useStackedClock() {
        let in_vertical_panel = (this.orientation == St.Side.LEFT || this.orientation == St.Side.RIGHT);
        return !this.use_custom_format && !in_vertical_panel;
    }

    _getStackedFormats() {
        let use_24h = this.desktop_settings.get_boolean("clock-use-24h");
        let show_seconds = this.desktop_settings.get_boolean("clock-show-seconds");
        let showDate = this.desktop_settings.get_boolean("clock-show-date");
        let meridiem = (this.lowercase_meridiem === false) ? "%p" : "%P";
        let timeFormat;

        if (use_24h) {
            timeFormat = show_seconds ? "%H:%M:%S" : "%H:%M";
        } else {
            timeFormat = show_seconds ? `%-I:%M:%S ${meridiem}` : `%-I:%M ${meridiem}`;
        }

        return {
            timeFormat,
            dateFormat: this.stacked_date_format || "%-m/%-d/%Y",
            showDate
        };
    }

    _updateFormatString() {
        let in_vertical_panel = (this.orientation == St.Side.LEFT || this.orientation == St.Side.RIGHT);

        if (this.use_custom_format) {
            let custom_format = this.custom_format;

            /* The frequency that the clock updates is based on the format string.
             * Thus, when the tooltip is displayed, we join the regular custom format string
             * with the custom tooltip format. That way, the format string is guaranteed
             * to contain whatever has the finest resolution between them. */
            if (this._is_entered) {
                custom_format += this.custom_tooltip_format;
            }

            if (!this.clock.set_format_string(custom_format)) {
                global.logError("Fluent Calendar applet: bad time format string - check your string.");
                this.clock.set_format_string("~CLOCK FORMAT ERROR~ %l:%M %p");
            }
        } else if (in_vertical_panel) {
            let use_24h = this.desktop_settings.get_boolean("clock-use-24h");
            let show_seconds = this.desktop_settings.get_boolean("clock-show-seconds");

            if (use_24h) {
                if (show_seconds) {
                    this.clock.set_format_string("%H%n%M%n%S");
                } else {
                    this.clock.set_format_string("%H%n%M%");
                }
            } else {
                if (show_seconds) {
                    this.clock.set_format_string("%l%n%M%n%S");
                } else {
                    this.clock.set_format_string("%l%n%M%");
                }
            }
        } else {
            let { timeFormat, dateFormat, showDate } = this._getStackedFormats();
            this.clock.set_format_string(showDate ? `${timeFormat}%n${dateFormat}` : timeFormat);
        }
    }

    _initPortalThemeWatcher() {
        try {
            let schemaSource = Gio.SettingsSchemaSource.get_default();
            if (schemaSource && schemaSource.lookup('org.x.apps.portal', true)) {
                this._portalSettings = new Gio.Settings({ schema_id: 'org.x.apps.portal' });
                this._portalColorSchemeId = this._portalSettings.connect(
                    'changed::color-scheme',
                    () => this._onPanelThemeChanged()
                );
            }
        } catch (e) {
            this._portalSettings = null;
        }
    }

    _detectPanelIsDark() {
        const getLuminance = (color) =>
            (0.299 * color.red + 0.587 * color.green + 0.114 * color.blue) / 255.0;

        try {
            let panelActor = this.panel ? this.panel.actor : null;
            if (panelActor && panelActor.realized) {
                let bg = panelActor.get_theme_node().get_background_color();
                if (bg && bg.alpha >= 30) {
                    return getLuminance(bg) < 0.5;
                }
            }
        } catch (e) {
            // Fall through to theme probes
        }

        const probeBg = (styleClass) => {
            if (!global.stage) return null;
            let probe = new St.Widget({
                style_class: styleClass,
                reactive: false,
                opacity: 0,
                width: 0,
                height: 0
            });
            try {
                global.stage.add_child(probe);
                probe.ensure_style();
                return probe.get_theme_node().get_background_color();
            } catch (e) {
                return null;
            } finally {
                if (probe.get_parent()) probe.get_parent().remove_child(probe);
                probe.destroy();
            }
        };

        let panelBg = probeBg('panel-bottom');
        if (panelBg && panelBg.alpha >= 30) return getLuminance(panelBg) < 0.5;

        let menuBg = probeBg('menu');
        if (menuBg && menuBg.alpha >= 30) return getLuminance(menuBg) < 0.5;

        try {
            if (this._portalSettings) {
                let scheme = this._portalSettings.get_string('color-scheme');
                if (scheme === 'prefer-dark') return true;
                if (scheme === 'prefer-light') return false;
            }
        } catch (e) {
            // Ignore
        }

        try {
            let themeSettings = new Gio.Settings({ schema_id: 'org.cinnamon.theme' });
            let name = (themeSettings.get_string('name') || '').toLowerCase();
            if (name.includes('dark')) return true;
            if (name.includes('light')) return false;
        } catch (e) {
            // Ignore
        }

        return true;
    }

    _updatePanelTheme() {
        if (!this.actor || this.actor.is_finalized()) return;
        let isDark = this._detectPanelIsDark();
        let themeClass = isDark ? 'fluent-panel-dark' : 'fluent-panel-light';
        this.actor.remove_style_class_name('fluent-panel-dark');
        this.actor.remove_style_class_name('fluent-panel-light');
        this.actor.add_style_class_name(themeClass);
    }

    _onPanelThemeChanged() {
        this._updatePanelTheme();
        Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (this._willUnmount) return GLib.SOURCE_REMOVE;
            this._updatePanelTheme();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onThemeSet() {
        this._onPanelThemeChanged();
        this._labelBin.resetLatch();
    }

    _onPanelEditModeChanged() {
        if (global.settings.get_boolean('panel-edit-mode')) {
            this.actor.remove_style_class_name('fluent-panel-pressed');
        }
        this._labelBin.resetLatch();
    }

    on_panel_height_changed() {
        this._labelBin.resetLatch();
    }

    _events_manager_ready(em) {
        this.event_list.actor.visible = this.events_manager.is_active();
        this.events_manager.select_date(this._calendar.getSelectedDate(), true);
    }

    _has_calendars_changed(em) {
        this.event_list.actor.visible = this.events_manager.is_active();
    }

    _updateClockAndDate() {
        let stacked = this._useStackedClock();
        this._stackedBox.visible = stacked;
        this._clockLabel.visible = !stacked;

        if (stacked) {
            let { timeFormat, dateFormat, showDate } = this._getStackedFormats();
            let time_string = this.clock.get_clock_for_format(timeFormat);
            let date_string = showDate ? this.clock.get_clock_for_format(dateFormat) : null;

            if (time_string) {
                this._timeLabel.set_text(time_string);
            }
            this._dateLabel.visible = showDate;
            if (showDate && date_string) {
                this._dateLabel.set_text(date_string);
            }
            this.actor.set_label_actor(this._timeLabel);
            this._labelBin.updateLatch();
        } else {
            let label_string = this.clock.get_clock();

            if (!this.use_custom_format) {
                label_string = label_string.capitalize();
            }
            else if (this._is_entered) {
                label_string = this.clock.get_clock_for_format(this.custom_format);
            }

            if (label_string) {
                this._clockLabel.set_text(label_string);
                this.actor.set_label_actor(this._clockLabel);
                this._labelBin.updateLatch();
            }
        }

        this.go_home_button.reactive = !this._calendar.todaySelected();
        if (this._calendar.todaySelected()) {
            this.go_home_button.reactive = false;
            this.go_home_button.set_style_class_name("calendar-today-home-button");
        } else {
            this.go_home_button.reactive = true;
            this.go_home_button.set_style_class_name("calendar-today-home-button-enabled");
        }

        let dateFormattedTooltip = this.clock.get_clock_for_format(DATE_FORMAT_FULL).capitalize();
        if (this.use_custom_format) {
            dateFormattedTooltip = this.clock.get_clock_for_format(this.custom_tooltip_format);
            if (dateFormattedTooltip === null) {
                global.logError("Fluent Calendar applet: bad tooltip time format string - check your string.");
                dateFormattedTooltip = this.clock.get_clock_for_format("~CLOCK FORMAT ERROR~ %l:%M %p");
            }
        }

        let dateFormattedShort = this.clock.get_clock_for_format(DATE_FORMAT_SHORT).capitalize();
        let dayFormatted = this.clock.get_clock_for_format(DAY_FORMAT).capitalize();

        this._day.set_text(dayFormatted);
        this._date.set_text(dateFormattedShort);
        this.set_applet_tooltip(dateFormattedTooltip);

        this.events_manager.select_date(this._calendar.getSelectedDate());
    }

    on_applet_added_to_panel() {
        this._onPanelThemeChanged();
        this._onSettingsChanged();

        if (this.clock_notify_id == 0) {
            this.clock_notify_id = this.clock.connect("notify::clock", () => this._clockNotify());
        }

        if (this.theme_set_id == 0) {
            this.theme_set_id = Main.themeManager.connect("theme-set", () => this._onThemeSet());
        }

        if (this.panel_edit_mode_id == 0) {
            this.panel_edit_mode_id = global.settings.connect("changed::panel-edit-mode", () => this._onPanelEditModeChanged());
        }

        /* Populates the calendar so our menu allocation is correct for animation */
        this.events_manager.start_events();
        this._resetCalendar();
    }

    on_applet_removed_from_panel() {
        this._willUnmount = true;
        if (typeof Main.keybindingManager.removeXletHotKey === 'function') {
            Main.keybindingManager.removeXletHotKey(this, "fluent-calendar-open");
        } else {
            Main.keybindingManager.removeHotKey("fluent-calendar-open-" + this.instance_id);
        }
        if (this.clock_notify_id > 0) {
            this.clock.disconnect(this.clock_notify_id);
            this.clock_notify_id = 0;
        }
        if (this.theme_set_id > 0) {
            Main.themeManager.disconnect(this.theme_set_id);
            this.theme_set_id = 0;
        }
        if (this.panel_edit_mode_id > 0) {
            global.settings.disconnect(this.panel_edit_mode_id);
            this.panel_edit_mode_id = 0;
        }
        if (this._portalSettings && this._portalColorSchemeId > 0) {
            this._portalSettings.disconnect(this._portalColorSchemeId);
            this._portalColorSchemeId = 0;
        }
        if (this.desktop_settings && this._desktopSettingsIds) {
            for (let id of this._desktopSettingsIds) {
                this.desktop_settings.disconnect(id);
            }
            this._desktopSettingsIds = [];
        }
        if (this._loginManager && this._loginManagerId > 0) {
            this._loginManager.disconnect(this._loginManagerId);
            this._loginManagerId = 0;
        }
        if (this._sleepSignalId > 0) {
            Gio.DBus.system.signal_unsubscribe(this._sleepSignalId);
            this._sleepSignalId = 0;
        }
    }

    _installEdgeSnapPositioning() {
        const origCalcPos = this.menu._calculatePosition.bind(this.menu);
        this.menu._calculatePosition = () => {
            let [xPos, yPos] = origCalcPos();
            if (this.orientation === St.Side.BOTTOM || this.orientation === St.Side.TOP) {
                let monitor = Main.layoutManager.findMonitorForActor(this.actor);
                let [, , natWidth] = this.menu.actor.get_preferred_size();
                if (monitor && natWidth > 0) {
                    let x1 = monitor.x;
                    let x2 = monitor.x + monitor.width;
                    let panels = Main.panelManager.getPanelsInMonitor(monitor.index) || [];
                    for (let p of panels) {
                        if (!p.getIsVisible()) continue;
                        let pw = (typeof p.get_width === 'function') ? p.get_width() : (p.actor ? p.actor.width : 0);
                        if (p.panelPosition === PopupMenu.PanelLoc.left) x1 += pw;
                        else if (p.panelPosition === PopupMenu.PanelLoc.right) x2 -= pw;
                    }
                    if (this.locationLabel === 'right') {
                        xPos = x2 - natWidth;
                    } else if (this.locationLabel === 'left') {
                        xPos = x1;
                    }
                }
            }
            return [xPos, yPos];
        };
    }

    _initContextMenu() {
        this.menu = new Applet.AppletPopupMenu(this, this.orientation);
        this._installEdgeSnapPositioning();
        this.menuManager.addMenu(this.menu);

        // Whenever the menu is opened, select today
        this.menu.connect('open-state-changed', Lang.bind(this, function (menu, isOpen) {
            if (this.actor && !this.actor.is_finalized()) {
                this.actor.remove_style_class_name('fluent-panel-pressed');
                if (isOpen) {
                    this.actor.add_style_class_name('fluent-panel-open');
                } else {
                    this.actor.remove_style_class_name('fluent-panel-open');
                }
            }
            if (isOpen) {
                this._resetCalendar();
                this.events_manager.select_date(this._calendar.getSelectedDate(), true);
            }
        }));
    }

    _resetCalendar() {
        this._calendar.setDate(new Date(), true);
    }

    on_orientation_changed(orientation) {
        this.orientation = orientation;
        let isVertical = (orientation === St.Side.LEFT || orientation === St.Side.RIGHT);
        if (isVertical) {
            this.actor.add_style_class_name('vertical');
        } else {
            this.actor.remove_style_class_name('vertical');
        }
        if (this._panelTile) {
            this._panelTile.set_vertical(isVertical);
        }
        this.menu.setOrientation(orientation);
        this._onSettingsChanged();
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new CinnamonCalendarApplet(orientation, panel_height, instance_id);
}
