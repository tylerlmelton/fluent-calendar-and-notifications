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
const Mainloop = imports.mainloop;
const MessageTray = imports.ui.messageTray;
const Urgency = imports.ui.messageTray.Urgency;
const NotificationDestroyedReason = imports.ui.messageTray.NotificationDestroyedReason;
let LoginManager = null;
try {
    LoginManager = imports.misc.loginManager;
} catch (e) {
    // Cinnamon < 6.8 does not ship imports.misc.loginManager
}
const Settings = imports.ui.settings;
const CinnamonDesktop = imports.gi.CinnamonDesktop;
const Main = imports.ui.main;

const Extension = imports.ui.extension;
const UUID = 'fluent-calendar-and-notifications@tylerlmelton';
const Me = (typeof Extension.getCurrentExtension === 'function')
    ? Extension.getCurrentExtension()
    : { imports: imports.ui.appletManager.applets[UUID] };

const Calendar = Me.imports.calendar;
const EventView = Me.imports.eventView;

const DATE_FORMAT_HEADER = CinnamonDesktop.WallClock.lctime_format("cinnamon", _("%A, %B %-e"));
const DATE_FORMAT_FULL = CinnamonDesktop.WallClock.lctime_format("cinnamon", _("%A, %B %-e, %Y"));

function clampByte(v) {
    return Math.max(0, Math.min(255, Math.round(v)));
}

function mixRgb(r, g, b, target, factor) {
    return {
        r: clampByte(r + (target - r) * factor),
        g: clampByte(g + (target - g) * factor),
        b: clampByte(b + (target - b) * factor)
    };
}

function getColorSaturation(color) {
    let r = color.red / 255.0;
    let g = color.green / 255.0;
    let b = color.blue / 255.0;
    let max = Math.max(r, g, b);
    let min = Math.min(r, g, b);
    if (max === 0) return 0;
    return (max - min) / max;
}

function buildAccentPalette(r, g, b, isDark) {
    r = clampByte(r);
    g = clampByte(g);
    b = clampByte(b);

    let luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
    let isBright = luminance > 0.58;

    let hover = isDark
        ? mixRgb(r, g, b, 255, 0.14)
        : (luminance > 0.7 ? mixRgb(r, g, b, 0, 0.10) : mixRgb(r, g, b, 255, 0.12));

    let iconRgb = { r, g, b };
    if (isDark && luminance < 0.34) {
        iconRgb = mixRgb(r, g, b, 255, 0.30);
    } else if (!isDark && luminance > 0.72) {
        iconRgb = mixRgb(r, g, b, 0, 0.28);
    }

    return {
        r, g, b,
        css: `rgb(${r}, ${g}, ${b})`,
        hoverCss: `rgb(${hover.r}, ${hover.g}, ${hover.b})`,
        iconCss: `rgb(${iconRgb.r}, ${iconRgb.g}, ${iconRgb.b})`,
        fg: isBright ? '#0e141a' : '#ffffff',
        selectedBg: `rgba(${r}, ${g}, ${b}, ${isDark ? 0.14 : 0.11})`,
        selectedHoverBg: `rgba(${r}, ${g}, ${b}, ${isDark ? 0.22 : 0.17})`
    };
}

function formatNotificationTime(origTime, use24h) {
    if (!origTime) return '';
    let now = new Date();
    let diff = Math.floor((now.getTime() - origTime.getTime()) / 1000);
    let str = use24h
        ? origTime.toLocaleFormat('%x, %H:%M')
        : origTime.toLocaleFormat('%x, %-I:%M %p');

    if (diff <= 15) {
        return _("Just now");
    } else if (diff <= 59) {
        return ngettext("%d second ago", "%d seconds ago", diff).format(diff);
    } else if (diff <= 3540) {
        let mins = Math.floor(diff / 60);
        return ngettext("%d minute ago", "%d minutes ago", mins).format(mins);
    }
    return str;
}

/* Holds the clock label and latches its width: grows to any wider string, but
 * only snaps back down when the width drops by more than ~2 average character
 * widths - ignores jitter from digit changes while still reclaiming space when
 * a whole word shrinks ("Saturday" -> "Sunday").
 *
 * The latch is applied to the bin's own width request rather than the label,
 * otherwise the label's natural width could never shrink again. */
const _gtypeSuffix = (global._fluentCalendarGTypeCounter = (global._fluentCalendarGTypeCounter || 0) + 1);
const LatchedWidthBin = GObject.registerClass({
    GTypeName: `FluentCalendarLatchedWidthBin_${_gtypeSuffix}`,
}, class LatchedWidthBin extends St.Bin {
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
            this._portalAccentRgbId = 0;
            this._portalAccentSubId = 0;
            this._accentRgb = null;
            this._isDarkTheme = true;

            // Notifications state
            this.notifications = [];
            this._messageTraySignalId = 0;
            this._notifSettings = null;
            this._notifSettingsId = 0;
            this._notificationsEnabled = true;
            this._handledNotificationsRegistered = false;
            this._criticalPulseId = 0;
            this._criticalPulseOn = false;

            let isVertical = (orientation === St.Side.LEFT || orientation === St.Side.RIGHT);
            this.actor.set_style_class_name(isVertical ? 'fluent-calendar-slot vertical' : 'fluent-calendar-slot');

            // Panel clock widgets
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

            // Panel notification indicator (bell / DND icon on left of clock)
            this._notifBadgeBox = new St.BoxLayout({
                style_class: 'fluent-panel-notif-box',
                vertical: false,
                y_align: Clutter.ActorAlign.CENTER
            });

            this._panelDndIcon = new St.Icon({
                icon_name: 'notifications-disabled-symbolic',
                icon_type: St.IconType.SYMBOLIC,
                style_class: 'fluent-panel-notif-icon fluent-panel-dnd-icon',
                icon_size: 14
            });
            this._panelDndIcon.hide();

            this._panelNotifIcon = new St.Icon({
                icon_name: 'preferences-system-notifications-symbolic',
                icon_type: St.IconType.SYMBOLIC,
                style_class: 'fluent-panel-notif-icon',
                icon_size: 14
            });
            this._panelNotifIcon.hide();

            this._notifBadgeBox.add_actor(this._panelDndIcon);
            this._notifBadgeBox.add_actor(this._panelNotifIcon);
            this._notifBadgeBox.hide();

            this._panelTile = new St.BoxLayout({
                style_class: 'fluent-calendar-tile',
                vertical: isVertical,
                x_expand: true,
                y_expand: true
            });
            this._panelTile.add(this._notifBadgeBox, {
                expand: false,
                x_fill: false,
                x_align: St.Align.MIDDLE,
                y_align: St.Align.MIDDLE,
                y_fill: false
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
            this._initNotificationSettings();

            this.settings = new Settings.AppletSettings(this, UUID, this.instance_id);
            this.desktop_settings = new Gio.Settings({ schema_id: "org.cinnamon.desktop.interface" });

            this.clock = new CinnamonDesktop.WallClock();
            this.clock_notify_id = 0;
            this.theme_set_id = 0;
            this.panel_edit_mode_id = 0;

            // Events
            this.events_manager = new EventView.EventsManager(this.settings, this.desktop_settings);
            this.events_manager.connect("events-manager-ready", this._events_manager_ready.bind(this));
            this.events_manager.connect("has-calendars-changed", this._has_calendars_changed.bind(this));

            this._initContextMenu();
            this._buildFlyoutUI();

            // Bind settings
            this.settings.bind("show-events", "show_events", this._onSettingsChanged);
            this.settings.bind("calendar-collapsed", "calendar_collapsed", this._applyCalendarCollapsedState);
            this.settings.bind("stacked-date-format", "stacked_date_format", this._onSettingsChanged);
            this.settings.bind("lowercase-meridiem", "lowercase_meridiem", this._onSettingsChanged);
            this.settings.bind("use-custom-format", "use_custom_format", this._onSettingsChanged);
            this.settings.bind("custom-format", "custom_format", this._onSettingsChanged);
            this.settings.bind("custom-tooltip-format", "custom_tooltip_format", this._onSettingsChanged);
            this.settings.bind("ignoreTransientNotifications", "ignoreTransientNotifications");
            this.settings.bind("showEmptyNotificationIcon", "showEmptyNotificationIcon", this._updateNotificationUI);
            this.settings.bind("showNewestFirst", "showNewestFirst", this._updateNotificationUI);
            this.settings.bind("keyOpen", "keyOpen", this._setKeybinding);
            this.settings.bind("keyNotificationsOpen", "keyNotificationsOpen", this._setKeybinding);
            this.settings.bind("keyClear", "keyClear", this._setKeybinding);
            this._setKeybinding();

            this._desktopSettingsIds = [
                this.desktop_settings.connect("changed::clock-use-24h", () => this._onSettingsChanged()),
                this.desktop_settings.connect("changed::clock-show-seconds", () => this._onSettingsChanged()),
                this.desktop_settings.connect("changed::clock-show-date", () => this._onSettingsChanged()),
                this.desktop_settings.connect("changed::gtk-theme", () => this._refreshAccentColor())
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
                    global.logError(`${UUID}: Failed to subscribe to PrepareForSleep: ${e}`);
                }
            }

            // Change the format string if the mouse is over the calendar to account for the tooltip.
            this._is_entered = false;
            this.actor.connect('enter-event', Lang.bind(this, function () {
                this._is_entered = true;
                this._updateFormatString();
            }));
            this.actor.connect('leave-event', Lang.bind(this, function () {
                this._is_entered = false;
                this.actor.remove_style_class_name('fluent-panel-pressed');
                this._updateFormatString();
            }));

            this._updatePanelTheme();
            this._refreshAccentColor();
            this._applyCalendarCollapsedState();
            this._updateDndUI();
            this._updateNotificationUI();
        }
        catch (e) {
            global.logError(e);
        }
    }

    _buildFlyoutUI() {
        this._flyoutStack = new St.BoxLayout({
            style_class: 'fluent-flyout-stack',
            vertical: true,
            width: 356,
            clip_to_allocation: true,
            style: 'spacing: 6px;'
        });
        this.menu.addActor(this._flyoutStack);

        // ====================================================================
        // CARD 1: NOTIFICATIONS CARD (Windows 11 Notification Center)
        // ====================================================================
        this._notifCard = new St.BoxLayout({
            style_class: 'fluent-card fluent-notif-card',
            vertical: true,
            width: 356,
            clip_to_allocation: true
        });

        let notifHeader = new St.BoxLayout({
            style_class: 'fluent-notif-header',
            vertical: false,
            style: 'padding: 13px 11px 10px 11px;'
        });

        this._notifTitleLabel = new St.Label({
            style_class: 'fluent-notif-title',
            text: _("Notifications"),
            y_align: Clutter.ActorAlign.CENTER
        });
        notifHeader.add(this._notifTitleLabel, {
            expand: true,
            x_fill: false,
            x_align: St.Align.START,
            y_align: St.Align.MIDDLE
        });

        let notifHeaderActions = new St.BoxLayout({
            style_class: 'fluent-notif-header-actions',
            vertical: false,
            y_align: Clutter.ActorAlign.CENTER,
            style: 'spacing: 6px;'
        });

        this._dndIcon = new St.Icon({
            icon_name: 'notifications-disabled-symbolic',
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 15
        });
        this._dndButton = new St.Button({
            style_class: 'fluent-icon-btn fluent-dnd-btn',
            can_focus: true,
            child: this._dndIcon
        });
        this._dndButton.connect('clicked', () => this._toggleDoNotDisturb());
        this._dndButton.connect('notify::hover', () => this._updateDndButtonStyle());
        notifHeaderActions.add_actor(this._dndButton);

        this._clearAllButton = new St.Button({
            style_class: 'fluent-pill-btn fluent-clear-btn',
            can_focus: true,
            label: _("Clear all")
        });
        this._clearAllButton.connect('clicked', () => this._clearAllNotifications());
        this._clearAllButton.hide();
        notifHeaderActions.add_actor(this._clearAllButton);

        notifHeader.add(notifHeaderActions, {
            expand: false,
            x_align: St.Align.END,
            y_align: St.Align.MIDDLE
        });

        this._notifCard.add(notifHeader, { expand: false, x_fill: true, y_fill: false });

        // Scrollable notification list
        this._notifBodyBin = new St.BoxLayout({
            style_class: 'fluent-notif-body',
            vertical: true,
            x_expand: true,
            y_expand: true
        });

        this._notificationbin = new St.BoxLayout({
            style_class: 'fluent-notif-list',
            vertical: true,
            x_expand: true
        });
        this._notificationbin.connect('actor-removed', (_bin, actor) => {
            if (this._reorderingNotifications || !actor || actor.is_finalized()) return;
            actor.remove_style_class_name('fluent-notif-wrapper');
            actor.set_width(-1);
            let child = (typeof actor.get_child === 'function') ? actor.get_child() : null;
            if (child && !child.is_finalized()) {
                child.remove_style_class_name('fluent-notif-table');
                child.set_width(-1);
            }
        });

        this._notifScrollView = new St.ScrollView({
            x_fill: true,
            y_fill: true,
            y_align: St.Align.START,
            width: 354,
            style_class: 'vfade fluent-notif-scroll'
        });
        this._notifScrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
        this._notifScrollView.set_clip_to_allocation(true);
        this._notifScrollView.add_actor(this._notificationbin);

        let vscroll = this._notifScrollView.get_vscroll_bar();
        vscroll.connect('scroll-start', () => {
            this.menu.passEvents = true;
        });
        vscroll.connect('scroll-stop', () => {
            this.menu.passEvents = false;
        });

        this._notifEmptyBox = new St.BoxLayout({
            style_class: 'fluent-notif-empty-box',
            vertical: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true
        });
        this._notifEmptyLabel = new St.Label({
            style_class: 'fluent-notif-empty-label',
            text: _("No new notifications")
        });
        this._notifEmptySubLabel = new St.Label({
            style_class: 'fluent-notif-empty-sub',
            text: _("Do Not Disturb is on")
        });
        this._notifEmptySubLabel.hide();
        this._notifEmptyBox.add(this._notifEmptyLabel, { x_align: St.Align.MIDDLE, x_fill: false });
        this._notifEmptyBox.add(this._notifEmptySubLabel, { x_align: St.Align.MIDDLE, x_fill: false });

        this._notifBodyBin.add(this._notifScrollView, { expand: true, x_fill: true, y_fill: true });
        this._notifBodyBin.add(this._notifEmptyBox, { expand: true, x_fill: true, y_fill: true });
        this._notifCard.add(this._notifBodyBin, { expand: true, x_fill: true, y_fill: true });

        // ====================================================================
        // CARD 2: CALENDAR CARD (Windows 11 Collapsible Calendar)
        // ====================================================================
        this._calCard = new St.BoxLayout({
            style_class: 'fluent-card fluent-cal-card',
            vertical: true,
            width: 356,
            clip_to_allocation: true
        });

        let calHeader = new St.BoxLayout({
            style_class: 'fluent-cal-header',
            vertical: false
        });

        this._dateHeaderLabel = new St.Label({
            style_class: 'fluent-cal-date-title',
            text: ''
        });
        this.go_home_button = new St.Button({
            style_class: 'fluent-cal-date-btn',
            can_focus: true,
            child: this._dateHeaderLabel,
            x_align: St.Align.START
        });
        this.go_home_button.connect('clicked', () => {
            if (!this._calendar.todaySelected()) {
                this._resetCalendar();
            }
        });
        calHeader.add(this.go_home_button, {
            expand: true,
            x_fill: false,
            x_align: St.Align.START,
            y_align: St.Align.MIDDLE
        });

        this._collapseIcon = new St.Icon({
            icon_name: 'pan-down-symbolic',
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 14
        });
        this._collapseButton = new St.Button({
            style_class: 'fluent-icon-btn fluent-cal-collapse-btn',
            can_focus: true,
            child: this._collapseIcon
        });
        this._collapseButton.connect('clicked', () => {
            this.calendar_collapsed = !this.calendar_collapsed;
            this._applyCalendarCollapsedState();
        });
        calHeader.add(this._collapseButton, {
            expand: false,
            x_align: St.Align.END,
            y_align: St.Align.MIDDLE
        });

        this._calCard.add_actor(calHeader);

        // Collapsible calendar body (grid + optional events list)
        this._calCollapsibleBox = new St.BoxLayout({
            style_class: 'fluent-cal-body',
            vertical: true
        });

        this._calendar = new Calendar.Calendar(this.settings, this.events_manager);
        this._calendar.connect("selected-date-changed", Lang.bind(this, this._updateClockAndDate));
        this._calCollapsibleBox.add_actor(this._calendar.actor);

        this.event_list = this.events_manager.get_event_list();
        this.event_list.connect("launched-calendar", Lang.bind(this.menu, this.menu.toggle));
        this.event_list.connect("start-pass-events", Lang.bind(this.menu, () => {
            this.menu.passEvents = true;
        }));
        this.event_list.connect("stop-pass-events", Lang.bind(this.menu, () => {
            this.menu.passEvents = false;
        }));

        this._eventsWrapper = new St.BoxLayout({
            style_class: 'fluent-events-wrapper',
            vertical: true
        });
        this._eventsWrapper.add_actor(this.event_list.actor);
        this._calCollapsibleBox.add_actor(this._eventsWrapper);

        this._calCard.add_actor(this._calCollapsibleBox);

        // Calendar Card Footer (Date & Time Settings + Notification Settings)
        this._calFooter = new St.BoxLayout({
            style_class: 'fluent-cal-footer',
            vertical: false
        });

        let dateSettingsBox = new St.BoxLayout({ style_class: 'fluent-footer-btn-content' });
        dateSettingsBox.add_actor(new St.Icon({
            icon_name: 'preferences-system-time-symbolic',
            icon_type: St.IconType.SYMBOLIC,
            icon_size: 14
        }));
        dateSettingsBox.add_actor(new St.Label({
            text: _("Date & time settings"),
            y_align: Clutter.ActorAlign.CENTER
        }));
        let dateSettingsBtn = new St.Button({
            style_class: 'fluent-footer-btn',
            can_focus: true,
            child: dateSettingsBox
        });
        dateSettingsBtn.connect('clicked', () => this._onLaunchSettings());

        let notifSettingsBtn = new St.Button({
            style_class: 'fluent-footer-icon-btn',
            can_focus: true,
            child: new St.Icon({
                icon_name: 'preferences-system-notifications-symbolic',
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 14
            })
        });
        notifSettingsBtn.connect('clicked', () => {
            this.menu.close();
            this.on_btn_open_notification_settings_clicked();
        });

        this._calFooter.add(dateSettingsBtn, {
            expand: true,
            x_fill: false,
            x_align: St.Align.START,
            y_align: St.Align.MIDDLE
        });
        this._calFooter.add(notifSettingsBtn, {
            expand: false,
            x_align: St.Align.END,
            y_align: St.Align.MIDDLE
        });

        this._calCard.add_actor(this._calFooter);

        // Stack order: Notifications on top, Calendar on bottom (Windows 11)
        this._flyoutStack.add(this._notifCard, { expand: true, x_fill: true, y_fill: true });
        this._flyoutStack.add(this._calCard, { expand: false, x_fill: true, y_fill: false });

        // Expose individual card actors for multi-card blur extensions (e.g., CinnaFrost)
        this.menu._blurCinnamonTargets = [this._notifCard, this._calCard];
    }

    _initNotificationSettings() {
        try {
            this._notifSettings = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.notifications' });
            this._notificationsEnabled = this._notifSettings.get_boolean('display-notifications');
            this._notifSettingsId = this._notifSettings.connect('changed::display-notifications', () => {
                this._notificationsEnabled = this._notifSettings.get_boolean('display-notifications');
                this._updateDndUI();
                this._updateNotificationUI();
            });
        } catch (e) {
            global.logError(`${UUID}: Failed to initialize notification settings: ${e}`);
            this._notifSettings = null;
            this._notificationsEnabled = true;
        }
    }

    _toggleDoNotDisturb() {
        if (!this._notifSettings) return;
        let nextEnabled = !this._notificationsEnabled;
        this._notifSettings.set_boolean('display-notifications', nextEnabled);
    }

    _updateDndButtonStyle() {
        if (!this._dndButton || this._dndButton.is_finalized()) return;
        let dndOn = !this._notificationsEnabled;
        if (dndOn) {
            let accent = this._getAccentPalette();
            let bg = this._dndButton.hover ? accent.hoverCss : accent.css;
            this._dndButton.set_style(`background-color: ${bg}; border-color: ${bg}; color: ${accent.fg};`);
        } else {
            this._dndButton.set_style(null);
        }
    }

    _updateDndUI() {
        let dndOn = !this._notificationsEnabled;
        if (this._dndButton) {
            if (dndOn) {
                this._dndButton.add_style_class_name('fluent-dnd-active');
            } else {
                this._dndButton.remove_style_class_name('fluent-dnd-active');
            }
            this._updateDndButtonStyle();
        }
        if (this._notifEmptySubLabel) {
            this._notifEmptySubLabel.visible = dndOn;
        }
    }

    _applyCalendarCollapsedState() {
        let collapsed = !!this.calendar_collapsed;
        if (this._calCollapsibleBox) {
            this._calCollapsibleBox.visible = !collapsed;
        }
        if (this._collapseIcon) {
            this._collapseIcon.icon_name = collapsed ? 'pan-up-symbolic' : 'pan-down-symbolic';
        }
        if (this._calCard) {
            if (collapsed) {
                this._calCard.add_style_class_name('fluent-cal-collapsed');
            } else {
                this._calCard.remove_style_class_name('fluent-cal-collapsed');
            }
        }
        this._updateFlyoutHeights();
    }

    _updateFlyoutHeights() {
        if (!this._notifScrollView || !this._notifEmptyBox || !this._notifCard || !this._calCard) return;
        if (!this.actor || !this.actor.get_stage()) return;

        let usableHeight = 760;
        try {
            let monitor = Main.layoutManager.findMonitorForActor(this.actor) || Main.layoutManager.primaryMonitor;
            if (monitor) {
                let panels = Main.panelManager.getPanelsInMonitor(monitor.index) || [];
                let reservedVertical = 0;
                for (let p of panels) {
                    if (!p.getIsVisible()) continue;
                    if (p.panelPosition === PopupMenu.PanelLoc.top || p.panelPosition === PopupMenu.PanelLoc.bottom) {
                        let ph = (typeof p.get_height === 'function') ? p.get_height() : (p.actor ? p.actor.height : 0);
                        reservedVertical += ph;
                    }
                }
                if (reservedVertical === 0) {
                    reservedVertical = this._panelHeight || 44;
                }
                // 6px top + 6px bottom menu shell padding + 4px safety margin
                usableHeight = Math.max(460, monitor.height - reservedVertical - 16);
            }
        } catch (e) {
            // Use fallback usableHeight
        }

        // Measure Calendar card height so Notifications card fills the rest of the display
        let calHeight = 0;
        try {
            let [, , , natH] = this._calCard.get_preferred_size();
            calHeight = natH || 0;
        } catch (e) {
            calHeight = 0;
        }
        if (calHeight <= 0) {
            let collapsed = !!this.calendar_collapsed;
            let eventsVisible = !!(this._eventsWrapper && this._eventsWrapper.visible);
            calHeight = collapsed ? 96 : (eventsVisible ? 540 : 390);
        }

        // 6px spacing between the two stacked cards (matches the 6px floating panel gap)
        let notifCardHeight = Math.max(180, usableHeight - calHeight - 6);
        // Reserve ~54px for the Notifications header inside the card
        let notifBodyHeight = Math.max(120, notifCardHeight - 54);

        this._notifCard.set_style(`height: ${notifCardHeight}px; min-height: ${notifCardHeight}px; max-height: ${notifCardHeight}px;`);
        this._notifScrollView.set_style(`height: ${notifBodyHeight}px; min-height: ${notifBodyHeight}px; max-height: ${notifBodyHeight}px;`);
        this._notifEmptyBox.set_style(`height: ${notifBodyHeight}px; min-height: ${notifBodyHeight}px;`);

        this._syncNotifScrollPolicy(notifBodyHeight);
    }

    _syncNotifScrollPolicy(maxBodyHeight) {
        if (!this._notifScrollView || !this._notificationbin) return;

        let needsScroll = false;
        if (this.notifications.length > 0) {
            try {
                let [, natH] = this._notificationbin.get_preferred_height(354);
                needsScroll = natH > maxBodyHeight;
            } catch (e) {
                needsScroll = false;
            }
        }

        this._notifScrollView.set_policy(
            St.PolicyType.NEVER,
            needsScroll ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER
        );

        let itemWidth = needsScroll ? 316 : 332;
        for (let notif of this.notifications) {
            if (!notif || notif._destroyed) continue;
            if (notif.actor && notif.actor.get_parent() === this._notificationbin) {
                notif.actor.set_width(itemWidth);
                if (notif._table) notif._table.set_width(itemWidth);
            }
        }
    }

    _onNotificationAdded(_mtray, notification) {
        if (this.ignoreTransientNotifications && notification.isTransient) {
            notification.destroy();
            return;
        }

        if (notification._destroyed) {
            let destroyedIdx = this.notifications.indexOf(notification);
            if (destroyedIdx !== -1) {
                this.notifications.splice(destroyedIdx, 1);
                this._updateNotificationUI();
            }
            return;
        }

        notification.actor.unparent();
        let existingIndex = this.notifications.indexOf(notification);
        if (existingIndex !== -1) {
            notification._inNotificationBin = true;
            global.reparentActor(notification.actor, this._notificationbin);
            notification.actor.add_style_class_name('fluent-notif-wrapper');
            notification.actor.set_width(332);
            if (notification._table) {
                notification._table.add_style_class_name('fluent-notif-table');
                notification._table.set_width(332);
            }
            if (notification._timeLabel) notification._timeLabel.show();
            this._updateNotificationUI();
            return;
        }

        notification._inNotificationBin = true;
        this.notifications.push(notification);
        this._notificationbin.add_actor(notification.actor);
        notification.actor._parent_container = this._notificationbin;
        notification.actor.add_style_class_name('fluent-notif-wrapper');
        notification.actor.set_width(332);
        if (notification._table) {
            notification._table.add_style_class_name('fluent-notif-table');
            notification._table.set_width(332);
        }

        notification.connect('scrolling-changed', (_notif, scrolling) => {
            if (this.menu) this.menu.passEvents = scrolling;
        });
        notification.connect('destroy', () => {
            let idx = this.notifications.indexOf(notification);
            if (idx !== -1) {
                this.notifications.splice(idx, 1);
            }
            this._updateNotificationUI();
        });

        if (notification._timeLabel) {
            notification._timeLabel.show();
        }
        this._updateNotificationTimestamps();
        this._updateNotificationUI();
    }

    _reorderNotifications() {
        if (!this._notificationbin) return;
        let ordered = this.notifications.slice();
        if (this.showNewestFirst) {
            ordered.reverse();
        }

        let currentChildren = new Set(this._notificationbin.get_children());
        this._reorderingNotifications = true;
        try {
            for (let child of currentChildren) {
                this._notificationbin.remove_child(child);
            }
            for (let notif of ordered) {
                if (notif && notif.actor && !notif._destroyed && currentChildren.has(notif.actor)) {
                    this._notificationbin.add_child(notif.actor);
                }
            }
        } finally {
            this._reorderingNotifications = false;
        }
    }

    _updateNotificationTimestamps() {
        let use24h = this.desktop_settings ? this.desktop_settings.get_boolean("clock-use-24h") : false;
        for (let notification of this.notifications) {
            if (notification && notification._timeLabel && notification._timestamp) {
                notification._timeLabel.clutter_text.set_markup(
                    formatNotificationTime(notification._timestamp, use24h)
                );
            }
        }
    }

    _stopCriticalPulse() {
        if (this._criticalPulseId > 0) {
            Mainloop.source_remove(this._criticalPulseId);
            this._criticalPulseId = 0;
        }
        this._criticalPulseOn = false;
        if (this._panelNotifIcon) {
            this._panelNotifIcon.remove_style_class_name('fluent-notif-critical-alt');
        }
    }

    _startCriticalPulse() {
        if (this._criticalPulseId > 0) return;
        this._criticalPulseId = Mainloop.timeout_add_seconds(1, () => {
            if (this._willUnmount) {
                this._criticalPulseId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._criticalPulseOn = !this._criticalPulseOn;
            if (this._panelNotifIcon) {
                if (this._criticalPulseOn) {
                    this._panelNotifIcon.add_style_class_name('fluent-notif-critical-alt');
                } else {
                    this._panelNotifIcon.remove_style_class_name('fluent-notif-critical-alt');
                }
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _updateNotificationUI() {
        try {
            let count = this.notifications.length;
            let dndOn = !this._notificationsEnabled;

            if (count > 0) {
                this._reorderNotifications();
                if (this._notifScrollView) this._notifScrollView.show();
                if (this._notifEmptyBox) this._notifEmptyBox.hide();
                if (this._clearAllButton) this._clearAllButton.show();
            } else {
                if (this._notifScrollView) this._notifScrollView.hide();
                if (this._notifEmptyBox) this._notifEmptyBox.show();
                if (this._clearAllButton) this._clearAllButton.hide();
            }

            // Compute max urgency
            let maxUrgency = -1;
            for (let notif of this.notifications) {
                if (notif.urgency > maxUrgency) {
                    maxUrgency = notif.urgency;
                }
            }
            let isCritical = (count > 0 && maxUrgency === Urgency.CRITICAL);

            // Panel bell / DND icon display (left of clock)
            if (this._notifBadgeBox) {
                this._panelDndIcon.hide();
                this._panelNotifIcon.hide();
                this._panelNotifIcon.remove_style_class_name('fluent-notif-has-unread');
                this._panelNotifIcon.remove_style_class_name('fluent-notif-critical');

                if (dndOn) {
                    this._panelDndIcon.show();
                    this._notifBadgeBox.show();
                    this._stopCriticalPulse();
                } else if (count > 0) {
                    this._panelNotifIcon.show();
                    this._panelNotifIcon.add_style_class_name('fluent-notif-has-unread');
                    if (isCritical) {
                        this._panelNotifIcon.add_style_class_name('fluent-notif-critical');
                        this._startCriticalPulse();
                    } else {
                        this._stopCriticalPulse();
                    }
                    this._notifBadgeBox.show();
                } else if (this.showEmptyNotificationIcon) {
                    this._panelNotifIcon.show();
                    this._notifBadgeBox.show();
                    this._stopCriticalPulse();
                } else {
                    this._notifBadgeBox.hide();
                    this._stopCriticalPulse();
                }
                this._updatePanelNotifIconAccent();
            }

            this._updateFlyoutHeights();
            this._updateTooltip();
            if (this._notificationbin) {
                this._notificationbin.queue_relayout();
            }
        } catch (e) {
            global.logError(e);
        }
    }

    _clearAllNotifications() {
        let count = this.notifications.length;
        if (count > 0) {
            for (let i = count - 1; i >= 0; i--) {
                let notif = this.notifications[i];
                if (notif && notif.actor && notif.actor.get_parent() === this._notificationbin) {
                    this._notificationbin.remove_actor(notif.actor);
                }
                if (notif) {
                    notif.destroy(NotificationDestroyedReason.DISMISSED);
                }
            }
        }
        this.notifications = [];
        this._updateNotificationUI();
    }

    _setKeybinding() {
        if (typeof Main.keybindingManager.addXletHotKey === 'function') {
            Main.keybindingManager.addXletHotKey(this, "fluent-calendar-open", this.keyOpen, Lang.bind(this, this._openMenu));
            Main.keybindingManager.addXletHotKey(this, "fluent-notifications-open", this.keyNotificationsOpen, Lang.bind(this, this._openMenu));
            Main.keybindingManager.addXletHotKey(this, "fluent-notifications-clear", this.keyClear, Lang.bind(this, this._clearAllNotifications));
        } else {
            Main.keybindingManager.addHotKey("fluent-calendar-open-" + this.instance_id, this.keyOpen, Lang.bind(this, this._openMenu));
            Main.keybindingManager.addHotKey("fluent-notifications-open-" + this.instance_id, this.keyNotificationsOpen, Lang.bind(this, this._openMenu));
            Main.keybindingManager.addHotKey("fluent-notifications-clear-" + this.instance_id, this.keyClear, Lang.bind(this, this._clearAllNotifications));
        }
    }

    _clockNotify() {
        this._updateClockAndDate();
    }

    on_applet_clicked() {
        this._openMenu();
    }

    _openMenu() {
        try {
            this._updateNotificationTimestamps();
            this._updateFlyoutHeights();
            this.menu.toggle();
        } catch (e) {
            global.logError(`${UUID}: _openMenu failed: ${e}`);
        }
    }

    _onSettingsChanged() {
        this._updateFormatString();
        this._updateClockAndDate();
        this._labelBin.resetLatch();
        let eventsActive = this.events_manager.is_active();
        if (this._eventsWrapper) {
            this._eventsWrapper.visible = eventsActive;
        }
        this.event_list.actor.visible = eventsActive;
        this.events_manager.select_date(this._calendar.getSelectedDate(), true);
        this._updateFlyoutHeights();
    }

    on_custom_format_button_pressed() {
        Util.spawnCommandLine("xdg-open https://cinnamon-spices.linuxmint.com/strftime.php");
    }

    on_btn_open_notification_settings_clicked() {
        Util.spawnCommandLine("cinnamon-settings notifications");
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
                this.clock.set_format_string(show_seconds ? "%H%n%M%n%S" : "%H%n%M%");
            } else {
                this.clock.set_format_string(show_seconds ? "%l%n%M%n%S" : "%l%n%M%");
            }
        } else {
            let { timeFormat, dateFormat, showDate } = this._getStackedFormats();
            this.clock.set_format_string(showDate ? `${timeFormat}%n${dateFormat}` : timeFormat);
        }
    }

    _initPortalThemeWatcher() {
        try {
            let schemaSource = Gio.SettingsSchemaSource.get_default();
            let portalSchema = schemaSource ? schemaSource.lookup('org.x.apps.portal', true) : null;
            if (portalSchema) {
                this._portalSettings = new Gio.Settings({ schema_id: 'org.x.apps.portal' });
                this._portalColorSchemeId = this._portalSettings.connect(
                    'changed::color-scheme',
                    () => this._onPanelThemeChanged()
                );
                if (portalSchema.has_key('accent-rgb')) {
                    this._portalAccentRgbId = this._portalSettings.connect(
                        'changed::accent-rgb',
                        () => this._refreshAccentColor()
                    );
                }
            }
        } catch (e) {
            this._portalSettings = null;
        }

        try {
            this._portalAccentSubId = Gio.DBus.session.signal_subscribe(
                'org.freedesktop.portal.Desktop',
                'org.freedesktop.portal.Settings',
                'SettingChanged',
                '/org/freedesktop/portal/desktop',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._willUnmount) return;
                    try {
                        let ns = params.get_child_value(0).get_string()[0];
                        let key = params.get_child_value(1).get_string()[0];
                        if (ns === 'org.freedesktop.appearance' && key === 'accent-color') {
                            let parsed = this._unpackPortalAccent(params.get_child_value(2));
                            if (parsed) {
                                this._setAccentRgb(parsed);
                            } else {
                                this._applyThemeAccentFallback();
                            }
                        }
                    } catch (e) {
                        // Ignore malformed portal signals
                    }
                }
            );
        } catch (e) {
            this._portalAccentSubId = 0;
        }
    }

    _unpackPortalAccent(variant) {
        let cur = variant;
        for (let depth = 0; depth < 6 && cur instanceof GLib.Variant; depth++) {
            let type = cur.get_type_string();
            if (type === '(ddd)') {
                let [r, g, b] = cur.deep_unpack();
                if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) {
                    return {
                        r: Math.round(r * 255),
                        g: Math.round(g * 255),
                        b: Math.round(b * 255)
                    };
                }
                return null;
            }
            if (type === 'v' || type.startsWith('(')) {
                cur = cur.get_child_value(0);
            } else {
                return null;
            }
        }
        return null;
    }

    _probeThemeAccentColor() {
        const probeColor = (ctor, pseudoClass, reader, requireSaturation) => {
            let parent = Main.uiGroup || global.stage;
            if (!parent) return null;
            let actor = null;
            try {
                actor = ctor();
                if (pseudoClass) actor.add_style_pseudo_class(pseudoClass);
                actor.hide();
                parent.add_actor(actor);
                actor.ensure_style();
                let color = reader(actor.get_theme_node());
                if (color && color.alpha >= 120 && (!requireSaturation || getColorSaturation(color) >= 0.12)) {
                    return { r: color.red, g: color.green, b: color.blue };
                }
            } catch (e) {
                return null;
            } finally {
                if (actor) {
                    try { actor.destroy(); } catch (e) {}
                }
            }
            return null;
        };

        let probes = [
            () => probeColor(
                () => new St.Entry({ name: 'menu-search-entry', reactive: false }),
                null,
                (node) => {
                    let [found, color] = node.lookup_color('selection-background-color', false);
                    return found ? color : null;
                },
                false
            ),
            () => probeColor(
                () => new St.DrawingArea({ style_class: 'slider', reactive: false }),
                null,
                (node) => {
                    let [found, color] = node.lookup_color('-slider-active-background-color', false);
                    return found ? color : null;
                },
                false
            ),
            () => probeColor(
                () => new St.Widget({ style_class: 'grouped-window-list-badge', reactive: false }),
                null,
                (node) => node.get_background_color(),
                true
            ),
            () => probeColor(
                () => new St.Widget({ style_class: 'calendar-today', reactive: false }),
                null,
                (node) => node.get_background_color(),
                true
            ),
            () => probeColor(
                () => new St.Widget({ style_class: 'sound-button', reactive: false }),
                'active',
                (node) => node.get_background_color(),
                true
            )
        ];

        for (let runProbe of probes) {
            let color = runProbe();
            if (color) return color;
        }
        return null;
    }

    _setAccentRgb(rgb) {
        if (!rgb) return;
        if (this._accentRgb &&
            this._accentRgb.r === rgb.r &&
            this._accentRgb.g === rgb.g &&
            this._accentRgb.b === rgb.b) {
            return;
        }
        this._accentRgb = rgb;
        this._applyAccentTheme();
    }

    _applyThemeAccentFallback() {
        let probed = this._probeThemeAccentColor();
        if (probed) {
            this._setAccentRgb(probed);
        } else if (this._accentRgb !== null) {
            this._accentRgb = null;
            this._applyAccentTheme();
        }
    }

    _refreshAccentColor() {
        if (this._willUnmount) return;
        try {
            Gio.DBus.session.call(
                'org.freedesktop.portal.Desktop',
                '/org/freedesktop/portal/desktop',
                'org.freedesktop.portal.Settings',
                'Read',
                new GLib.Variant('(ss)', ['org.freedesktop.appearance', 'accent-color']),
                new GLib.VariantType('(v)'),
                Gio.DBusCallFlags.NONE,
                2000,
                null,
                (conn, res) => {
                    if (this._willUnmount) return;
                    try {
                        let reply = conn.call_finish(res);
                        let parsed = this._unpackPortalAccent(reply);
                        if (parsed) {
                            this._setAccentRgb(parsed);
                            return;
                        }
                    } catch (e) {
                        // Portal unavailable or accent-color unsupported — fall back to Cinnamon theme
                    }
                    this._applyThemeAccentFallback();
                }
            );
        } catch (e) {
            this._applyThemeAccentFallback();
        }
    }

    _getAccentPalette() {
        if (this._accentRgb) {
            return buildAccentPalette(this._accentRgb.r, this._accentRgb.g, this._accentRgb.b, this._isDarkTheme);
        }
        return this._isDarkTheme
            ? buildAccentPalette(76, 194, 255, true)
            : buildAccentPalette(0, 103, 192, false);
    }

    _updatePanelNotifIconAccent() {
        if (!this._panelNotifIcon || this._panelNotifIcon.is_finalized()) return;
        let hasUnread = this._panelNotifIcon.has_style_class_name('fluent-notif-has-unread');
        let isCritical = this._panelNotifIcon.has_style_class_name('fluent-notif-critical');
        if (hasUnread && !isCritical) {
            let accent = this._getAccentPalette();
            this._panelNotifIcon.set_style(`color: ${accent.iconCss};`);
        } else {
            this._panelNotifIcon.set_style(null);
        }
    }

    _applyAccentTheme() {
        if (this._willUnmount) return;
        let accent = this._getAccentPalette();
        this._updateDndButtonStyle();
        this._updatePanelNotifIconAccent();
        if (this._calendar) {
            this._calendar.setAccent(accent);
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
        this._isDarkTheme = isDark;

        let panelClass = isDark ? 'fluent-panel-dark' : 'fluent-panel-light';
        this.actor.remove_style_class_name('fluent-panel-dark');
        this.actor.remove_style_class_name('fluent-panel-light');
        this.actor.add_style_class_name(panelClass);

        let flyoutClass = isDark ? 'fluent-dark' : 'fluent-light';
        if (this._flyoutStack && !this._flyoutStack.is_finalized()) {
            this._flyoutStack.remove_style_class_name('fluent-dark');
            this._flyoutStack.remove_style_class_name('fluent-light');
            this._flyoutStack.add_style_class_name(flyoutClass);
        }
        if (this.menu && this.menu.actor && !this.menu.actor.is_finalized()) {
            this.menu.setCustomStyleClass(isDark
                ? 'fluent-calendar-menu fluent-shell-dark'
                : 'fluent-calendar-menu fluent-shell-light');
        }
        this._applyAccentTheme();
    }

    _onPanelThemeChanged() {
        this._updatePanelTheme();
        this._refreshAccentColor();
        Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (this._willUnmount) return GLib.SOURCE_REMOVE;
            this._updatePanelTheme();
            this._refreshAccentColor();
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

    _events_manager_ready() {
        let active = this.events_manager.is_active();
        if (this._eventsWrapper) this._eventsWrapper.visible = active;
        this.event_list.actor.visible = active;
        this.events_manager.select_date(this._calendar.getSelectedDate(), true);
        this._updateFlyoutHeights();
    }

    _has_calendars_changed() {
        let active = this.events_manager.is_active();
        if (this._eventsWrapper) this._eventsWrapper.visible = active;
        this.event_list.actor.visible = active;
        this._updateFlyoutHeights();
    }

    _updateTooltip() {
        if (!this.clock) return;
        let dateFormattedTooltip = this.clock.get_clock_for_format(DATE_FORMAT_FULL);
        if (dateFormattedTooltip) {
            dateFormattedTooltip = dateFormattedTooltip.capitalize();
        } else {
            dateFormattedTooltip = '';
        }

        if (this.use_custom_format) {
            dateFormattedTooltip = this.clock.get_clock_for_format(this.custom_tooltip_format);
            if (dateFormattedTooltip === null) {
                global.logError("Fluent Calendar applet: bad tooltip time format string - check your string.");
                dateFormattedTooltip = this.clock.get_clock_for_format("~CLOCK FORMAT ERROR~ %l:%M %p");
            }
        }

        let lines = [dateFormattedTooltip];
        if (!this._notificationsEnabled) {
            lines.push(_("Do Not Disturb is on"));
        } else if (this.notifications.length > 0) {
            lines.push(ngettext("%d notification", "%d notifications", this.notifications.length).format(this.notifications.length));
        }

        this.set_applet_tooltip(lines.join('\n'));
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
            } else if (this._is_entered) {
                label_string = this.clock.get_clock_for_format(this.custom_format);
            }

            if (label_string) {
                this._clockLabel.set_text(label_string);
                this.actor.set_label_actor(this._clockLabel);
                this._labelBin.updateLatch();
            }
        }

        let todaySelected = this._calendar.todaySelected();
        this.go_home_button.reactive = !todaySelected;
        if (todaySelected) {
            this.go_home_button.remove_style_class_name('fluent-cal-date-btn-enabled');
        } else {
            this.go_home_button.add_style_class_name('fluent-cal-date-btn-enabled');
        }

        let headerDate = this.clock.get_clock_for_format(DATE_FORMAT_HEADER);
        if (headerDate) {
            this._dateHeaderLabel.set_text(headerDate.capitalize());
        }

        this._updateTooltip();
        this.events_manager.select_date(this._calendar.getSelectedDate());
    }

    on_applet_added_to_panel() {
        this._onPanelThemeChanged();
        this._onSettingsChanged();

        if (this.clock_notify_id === 0) {
            this.clock_notify_id = this.clock.connect("notify::clock", () => this._clockNotify());
        }

        if (this.theme_set_id === 0) {
            this.theme_set_id = Main.themeManager.connect("theme-set", () => this._onThemeSet());
        }

        if (this.panel_edit_mode_id === 0) {
            this.panel_edit_mode_id = global.settings.connect("changed::panel-edit-mode", () => this._onPanelEditModeChanged());
        }

        if (this._messageTraySignalId === 0) {
            this._messageTraySignalId = Main.messageTray.connect('notify-applet-update', Lang.bind(this, this._onNotificationAdded));
        }

        if (!this._handledNotificationsRegistered) {
            MessageTray.extensionsHandlingNotifications++;
            this._handledNotificationsRegistered = true;
        }

        /* Populates the calendar so our menu allocation is correct for animation */
        this.events_manager.start_events();
        this._resetCalendar();
        this._updateNotificationUI();
    }

    on_applet_removed_from_panel() {
        this._willUnmount = true;
        this._stopCriticalPulse();

        if (typeof Main.keybindingManager.removeXletHotKey === 'function') {
            Main.keybindingManager.removeXletHotKey(this, "fluent-calendar-open");
            Main.keybindingManager.removeXletHotKey(this, "fluent-notifications-open");
            Main.keybindingManager.removeXletHotKey(this, "fluent-notifications-clear");
        } else {
            Main.keybindingManager.removeHotKey("fluent-calendar-open-" + this.instance_id);
            Main.keybindingManager.removeHotKey("fluent-notifications-open-" + this.instance_id);
            Main.keybindingManager.removeHotKey("fluent-notifications-clear-" + this.instance_id);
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
        if (this._messageTraySignalId > 0) {
            Main.messageTray.disconnect(this._messageTraySignalId);
            this._messageTraySignalId = 0;
        }
        if (this._notifSettings && this._notifSettingsId > 0) {
            this._notifSettings.disconnect(this._notifSettingsId);
            this._notifSettingsId = 0;
        }
        if (this._portalSettings && this._portalColorSchemeId > 0) {
            this._portalSettings.disconnect(this._portalColorSchemeId);
            this._portalColorSchemeId = 0;
        }
        if (this._portalSettings && this._portalAccentRgbId > 0) {
            this._portalSettings.disconnect(this._portalAccentRgbId);
            this._portalAccentRgbId = 0;
        }
        if (this._portalAccentSubId > 0) {
            Gio.DBus.session.signal_unsubscribe(this._portalAccentSubId);
            this._portalAccentSubId = 0;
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

        if (this._handledNotificationsRegistered) {
            MessageTray.extensionsHandlingNotifications = Math.max(0, MessageTray.extensionsHandlingNotifications - 1);
            this._handledNotificationsRegistered = false;
            if (MessageTray.extensionsHandlingNotifications === 0) {
                this._clearAllNotifications();
            }
        }
    }

    _installEdgeSnapPositioning() {
        const origCalcPos = this.menu._calculatePosition.bind(this.menu);
        this.menu._calculatePosition = () => {
            let [xPos, yPos] = origCalcPos();
            if (this.orientation === St.Side.BOTTOM || this.orientation === St.Side.TOP) {
                let monitor = Main.layoutManager.findMonitorForActor(this.actor);
                let [minWidth, , natWidth] = this.menu.actor.get_preferred_size();
                let menuWidth = Math.max(minWidth, natWidth);
                if (monitor && menuWidth > 0) {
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
                        xPos = x2 - menuWidth;
                    } else if (this.locationLabel === 'left') {
                        xPos = x1;
                    }
                    xPos = Math.max(x1, Math.min(xPos, x2 - menuWidth));
                }
            }
            return [xPos, yPos];
        };
    }

    _initContextMenu() {
        this.menu = new Applet.AppletPopupMenu(this, this.orientation);
        this._installEdgeSnapPositioning();
        this.menuManager.addMenu(this.menu);
        this.menu.setCustomStyleClass('fluent-calendar-menu');
        if (this.menu.box) {
            this.menu.box.add_style_class_name('fluent-calendar-menu-box');
            this.menu.box.set_style('border-radius: 10px;');
        }

        // Whenever the menu is opened, select today & refresh notification timestamps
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
                let blurActive = !!(this.menu && this.menu.blurCinnamonSignalManager);
                if (this._flyoutStack && !this._flyoutStack.is_finalized()) {
                    if (blurActive) {
                        this._flyoutStack.add_style_class_name('fluent-blur-active');
                    } else {
                        this._flyoutStack.remove_style_class_name('fluent-blur-active');
                    }
                }
                this._resetCalendar();
                this._updateNotificationTimestamps();
                this._updateFlyoutHeights();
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
