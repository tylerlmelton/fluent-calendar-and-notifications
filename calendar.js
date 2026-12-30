// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-

const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Lang = imports.lang;
const St = imports.gi.St;
const Signals = imports.signals;
const Pango = imports.gi.Pango;
const Gettext_gtk30 = imports.gettext.domain('gtk30');
const Cinnamon = imports.gi.Cinnamon;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;

const MSECS_IN_DAY = 24 * 60 * 60 * 1000;
const WEEKDATE_HEADER_WIDTH_DIGITS = 3;
const SHOW_WEEKDATE_KEY = 'show-week-numbers';
const FIRST_WEEKDAY_KEY = 'first-day-of-week';
const DESKTOP_SCHEMA = 'org.cinnamon.desktop.interface';

// in org.cinnamon.desktop.interface
const CLOCK_FORMAT_KEY        = 'clock-format';

function _sameDay(dateA, dateB) {
    return (dateA.getDate() == dateB.getDate() &&
            dateA.getMonth() == dateB.getMonth() &&
            dateA.getYear() == dateB.getYear());
}

function _today(date) {
    let today = new Date();
    return (date.getDate() == today.getDate() &&
            date.getMonth() == today.getMonth() &&
            date.getYear() == today.getYear());
}

function _sameYear(dateA, dateB) {
    return (dateA.getYear() == dateB.getYear());
}

/* TODO: maybe needs config - right now we assume that Saturday and
 * Sunday are non-work days (not true in e.g. Israel, it's Sunday and
 * Monday there)
 */
function _isWorkDay(date) {
    return date.getDay() != 0 && date.getDay() != 6;
}

function _getBeginningOfDay(date) {
    let ret = new Date(date.getTime());
    ret.setHours(0);
    ret.setMinutes(0);
    ret.setSeconds(0);
    ret.setMilliseconds(0);
    return ret;
}

function _getEndOfDay(date) {
    let ret = new Date(date.getTime());
    ret.setHours(23);
    ret.setMinutes(59);
    ret.setSeconds(59);
    ret.setMilliseconds(999);
    return ret;
}

function _formatEventTime(event, clockFormat) {
    let ret;
    if (event.allDay) {
        /* Translators: Shown in calendar event list for all day events
         * Keep it short, best if you can use less then 10 characters
         */
        ret = C_("event list time", "All Day");
    } else {
        switch (clockFormat) {
        case '24h':
            /* Translators: Shown in calendar event list, if 24h format */
            ret = event.date.toLocaleFormat(C_("event list time", "%H:%M"));
            break;

        default:
            /* explicit fall-through */
        case '12h':
            /* Translators: Shown in calendar event list, if 12h format */
            ret = event.date.toLocaleFormat(C_("event list time", "%l:%M %p"));
            break;
        }
    }
    return ret;
}

function _getDigitWidth(actor){
    let context = actor.get_pango_context();
    let themeNode = actor.get_theme_node();
    let font = themeNode.get_font();
    let metrics = context.get_metrics(font, context.get_language());
    let width = metrics.get_approximate_digit_width();
    return width;
}

function _getCalendarDayAbbreviation(dayNumber) {

    // This returns an array of abbreviated day names, starting with Sunday.
    // We use 2014/03/02 (months are zero-based in JS) because it was a Sunday

    let abbreviations = [
        new Date(2014, 2, 2).toLocaleFormat('%a'),
        new Date(2014, 2, 3).toLocaleFormat('%a'),
        new Date(2014, 2, 4).toLocaleFormat('%a'),
        new Date(2014, 2, 5).toLocaleFormat('%a'),
        new Date(2014, 2, 6).toLocaleFormat('%a'),
        new Date(2014, 2, 7).toLocaleFormat('%a'),
        new Date(2014, 2, 8).toLocaleFormat('%a')
    ];

    return abbreviations[dayNumber];
}

// Abstraction for an appointment/event in a calendar

class CalendarEvent {
    constructor(date, end, summary, allDay) {
        this.date = date;
        this.end = end;
        this.summary = summary;
        this.allDay = allDay;
    }
}

function _datesEqual(a, b) {
    if (a < b)
        return false;
    else if (a > b)
        return false;
    return true;
}

function _dateIntervalsOverlap(a0, a1, b0, b1)
{
    if (a1 <= b0)
        return false;
    else if (b1 <= a0)
        return false;
    else
        return true;
}

var Calendar = class Calendar {
    constructor(settings, events_manager) {
        this.events_manager = events_manager;
        this._weekStart = Cinnamon.util_get_week_start();
        this._weekdate = NaN;
        this._digitWidth = NaN;
        this.settings = settings;

        this._update_id = 0;
        this._set_date_idle_id = 0;
        this._accent = null;
        this._dayButtons = [];

        this.settings.bindWithObject(this, "show-week-numbers", "show_week_numbers", this._onSettingsChange);
        this.desktop_settings = new Gio.Settings({ schema_id: DESKTOP_SCHEMA });
        this.desktop_settings.connect("changed::" + FIRST_WEEKDAY_KEY, Lang.bind(this, this._onSettingsChange));

        this.events_enabled = false;
        this.events_manager.connect("events-updated", this._events_updated.bind(this));
        this.events_manager.connect("events-manager-ready", this._update_events_enabled.bind(this));
        this.events_manager.connect("has-calendars-changed", this._update_events_enabled.bind(this));

        // Find the ordering for month/year in the calendar heading

        let var_name = 'calendar:MY';
        switch (Gettext_gtk30.gettext(var_name)) {
        case 'calendar:MY':
            this._headerMonthFirst = true;
            break;
        case 'calendar:YM':
            this._headerMonthFirst = false;
            break;
        default:
            log('Translation of "calendar:MY" in GTK+ is not correct');
            this._headerMonthFirst = true;
            break;
        }

        // Start off with the current date
        this._selectedDate = new Date();

        this.actor = new St.BoxLayout({ vertical: true,
                                        style_class: 'fluent-calendar-container',
                                        reactive: true });

        this._table = new St.Table({ homogeneous: false,
                                     style_class: 'calendar',
                                     reactive: true });

        this.actor.connect('scroll-event',
                           Lang.bind(this, this._onScroll));

        this._buildHeader();
    }

    _events_updated(events_manager) {
        this._queue_update();
    }

    _cancel_update() {
        if (this._update_id > 0) {
            Mainloop.source_remove(this._update_id);
            this._update_id = 0;
        }
    }

    _queue_update() {
        this._cancel_update();

        this._update_id = Mainloop.idle_add(Lang.bind(this, this._idle_do_update));
    }

    _idle_do_update() {
        this._update_id = 0;
        this._update();

        return GLib.SOURCE_REMOVE;
    }

    _queue_set_date_idle(date) {
        this.setDate(date, false);
        this._set_date_idle_id = 0;

        return GLib.SOURCE_REMOVE;
     }

    queue_set_date(date) {
        if (this._set_date_idle_id > 0) {
            return;
        }

        this._set_date_idle_id = Mainloop.timeout_add(25, this._queue_set_date_idle.bind(this, date));
    }

    _update_events_enabled(em) {
        this.events_enabled = this.events_manager.is_active();
        this._queue_update();
    }

    _onSettingsChange(object, key, old_val, new_val) {
        if (key == FIRST_WEEKDAY_KEY) this._weekStart = Cinnamon.util_get_week_start();
        this._buildHeader();
        this._update(false);
    }

    // Sets the calendar to show a specific date
    setDate(date, forceReload) {
        if (!_sameDay(date, this._selectedDate)) {
            this._selectedDate = date;
            this.emit('selected-date-changed', this._selectedDate);
            this._update(forceReload);
        } else {
            if (forceReload)
                this._update(forceReload);
        }
    }

    getSelectedDate() {
        return this._selectedDate;
    }

    todaySelected() {
        let today = new Date();

        return this._selectedDate.getDate() == today.getDate() &&
               this._selectedDate.getMonth() == today.getMonth() &&
               this._selectedDate.getYear() == today.getYear();
    }

    setAccent(accent) {
        this._accent = accent || null;
        this._applyAccentToDayButtons();
    }

    _applyDayButtonAccent(button) {
        if (!button || button.is_finalized()) return;
        if (!this._accent) {
            button.set_style(null);
            return;
        }
        if (button._fluentIsToday) {
            let bg = button.hover ? this._accent.hoverCss : this._accent.css;
            button.set_style(`background-color: ${bg}; border-color: ${bg}; color: ${this._accent.fg}; font-weight: 700;`);
        } else if (button._fluentIsSelected) {
            let bg = button.hover ? this._accent.selectedHoverBg : this._accent.selectedBg;
            button.set_style(`border-color: ${this._accent.css}; background-color: ${bg};`);
        } else {
            button.set_style(null);
        }
    }

    _applyAccentToDayButtons() {
        if (!this._dayButtons) return;
        for (let button of this._dayButtons) {
            this._applyDayButtonAccent(button);
        }
    }

    _buildHeader() {
        let offsetCols = this.show_week_numbers ? 1 : 0;
        this._dayButtons = [];
        this.actor.destroy_all_children();
        this._table = new St.Table({ homogeneous: false,
                                     style_class: 'calendar',
                                     reactive: true });
        this._table.connect('style-changed', Lang.bind(this, this._onStyleChange));

        // Windows 11 style month/year header: "December 2026" on left, up/down arrows on right
        this._topBar = new St.BoxLayout({
            style_class: 'fluent-cal-nav-row'
        });

        this._monthYearLabel = new St.Label({
            style_class: 'fluent-cal-month-year',
            y_align: Clutter.ActorAlign.CENTER
        });
        this._topBar.add(this._monthYearLabel, {
            expand: true,
            x_fill: true,
            x_align: St.Align.START,
            y_align: St.Align.MIDDLE
        });

        let navButtons = new St.BoxLayout({
            style_class: 'fluent-cal-nav-buttons',
            y_align: Clutter.ActorAlign.CENTER
        });

        let prevBtn = new St.Button({
            style_class: 'fluent-cal-nav-btn',
            can_focus: true,
            child: new St.Icon({
                icon_name: 'pan-up-symbolic',
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 14
            })
        });
        prevBtn.connect('clicked', () => this._onPrevMonthButtonClicked());
        prevBtn.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === 3) {
                this._onPrevYearButtonClicked();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        let nextBtn = new St.Button({
            style_class: 'fluent-cal-nav-btn',
            can_focus: true,
            child: new St.Icon({
                icon_name: 'pan-down-symbolic',
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 14
            })
        });
        nextBtn.connect('clicked', () => this._onNextMonthButtonClicked());
        nextBtn.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === 3) {
                this._onNextYearButtonClicked();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        navButtons.add_actor(prevBtn);
        navButtons.add_actor(nextBtn);
        this._topBar.add(navButtons, {
            expand: false,
            x_align: St.Align.END,
            y_align: St.Align.MIDDLE
        });

        this.actor.add(this._topBar, { x_fill: true, expand: false });
        this.actor.add(this._table, { x_fill: true, expand: true });

        // Add weekday labels...
        let iter = new Date(this._selectedDate);
        iter.setSeconds(0); // Leap second protection. Hah!
        iter.setHours(12);
        for (let i = 0; i < 7; i++) {
            let styleClass = 'calendar-day-base calendar-day-heading fluent-cal-day-heading';
            if (_isWorkDay(iter))
                styleClass += ' calendar-work-day';
            else
                styleClass += ' calendar-nonwork-day';

            let customDayAbbrev = _getCalendarDayAbbreviation(iter.getDay());
            if (customDayAbbrev.length === 3 && /^[A-Za-z]{3}$/.test(customDayAbbrev)) {
                customDayAbbrev = customDayAbbrev.slice(0, 2);
            }
            let label = new St.Label({ style_class: styleClass, text: customDayAbbrev });
            this._table.add(label,
                            { row: 0,
                              col: offsetCols + (7 + iter.getDay() - this._weekStart) % 7,
                              x_fill: false, x_align: St.Align.MIDDLE });
            iter.setTime(iter.getTime() + MSECS_IN_DAY);
        }

        // All the children after this are days, and get removed when we update the calendar
        this._firstDayIndex = this._table.get_n_children();
    }

    _onStyleChange(actor, event) {
        // width of a digit in pango units
        this._digitWidth = _getDigitWidth(this._table) / Pango.SCALE;
        this._setWeekdateHeaderWidth();
    }

    _setWeekdateHeaderWidth() {
        if (!isNaN(this._digitWidth) && this.show_week_numbers && this._weekdateHeader) {
            this._weekdateHeader.set_width (this._digitWidth * WEEKDATE_HEADER_WIDTH_DIGITS);
        }
    }

    _onScroll (actor, event) {
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP:
        case Clutter.ScrollDirection.LEFT:
            this._onPrevMonthButtonClicked();
            break;
        case Clutter.ScrollDirection.DOWN:
        case Clutter.ScrollDirection.RIGHT:
            this._onNextMonthButtonClicked();
            break;
        }
    }

    _applyDateBrowseAction(yearChange, monthChange) {
        let oldDate = this._selectedDate;
        let newMonth = oldDate.getMonth() + monthChange;

        if (newMonth> 11) {
            yearChange = yearChange + 1;
            newMonth = 0;
        } else if (newMonth < 0) {
            yearChange = yearChange - 1;
            newMonth = 11;
        }
        let newYear = oldDate.getFullYear() + yearChange;

        let newDayOfMonth = oldDate.getDate();
        let daysInMonth = 32 - new Date(newYear, newMonth, 32).getDate();
        if (newDayOfMonth > daysInMonth) {
            newDayOfMonth = daysInMonth;
        }

        let newDate = new Date();
        newDate.setFullYear(newYear, newMonth, newDayOfMonth);
        this.queue_set_date(newDate);
    }

    _onPrevYearButtonClicked() {
        this._applyDateBrowseAction(-1, 0);
    }

    _onNextYearButtonClicked() {
        this._applyDateBrowseAction(+1, 0);
    }

    _onPrevMonthButtonClicked() {
        this._applyDateBrowseAction(0, -1);
    }

    _onNextMonthButtonClicked() {
        this._applyDateBrowseAction(0, +1);
    }

    _update(forceReload) {
        let now = new Date();

        let monthStr = this._selectedDate.toLocaleFormat('%OB').capitalize();
        let yearStr = this._selectedDate.toLocaleFormat('%Y');
        this._monthYearLabel.text = this._headerMonthFirst
            ? `${monthStr} ${yearStr}`
            : `${yearStr} ${monthStr}`;

        // Remove everything but the weekday labels
        this._dayButtons = [];
        let children = this._table.get_children();
        for (let i = this._firstDayIndex; i < children.length; i++)
            this._table.remove_actor(children[i]);

        // Start at the beginning of the week before the start of the month
        let beginDate = new Date(this._selectedDate);
        beginDate.setDate(1);
        beginDate.setSeconds(0);
        beginDate.setHours(12);
        let daysToWeekStart = (7 + beginDate.getDay() - this._weekStart) % 7;
        beginDate.setTime(beginDate.getTime() - daysToWeekStart * MSECS_IN_DAY);

        let iter = new Date(beginDate);
        let row = 1;

        while (true) {
            let group = new Cinnamon.Stack();

            let button = new St.Button(
                {
                    label: iter.getDate().toString(),
                }
            );

            group.add_actor(button);

            let dot_box = new Cinnamon.GenericContainer(
                {
                    style_class: "calendar-day-event-dot-box",
                }
            );
            dot_box.connect('allocate', this._allocate_dot_box.bind(this));
            group.add_actor(dot_box);

            let iterStr = iter.toUTCString();
            button.connect('clicked', Lang.bind(this, function(b) {
                let newlySelectedDate = new Date(iterStr);
                this.setDate(newlySelectedDate, false);
            }));

            let styleClass = 'calendar-day-base calendar-day fluent-cal-day';
            if (_isWorkDay(iter))
                styleClass += ' calendar-work-day';
            else
                styleClass += ' calendar-nonwork-day';

            // Hack used in lieu of border-collapse - see cinnamon.css
            if (row == 1)
                styleClass = 'calendar-day-top ' + styleClass;
            if (iter.getDay() == this._weekStart)
                styleClass = 'calendar-day-left ' + styleClass;

            let isToday = _today(iter);
            let isSelected = _sameDay(this._selectedDate, iter);

            if (isToday)
                styleClass += ' calendar-today';
            else if (iter.getMonth() != this._selectedDate.getMonth())
                styleClass += ' calendar-other-month-day';
            else
                styleClass += ' calendar-not-today';

            if (isSelected) {
                button.add_style_pseudo_class('selected');
            }

            button.style_class = styleClass;
            button._fluentIsToday = isToday;
            button._fluentIsSelected = isSelected;
            this._dayButtons.push(button);
            if (isToday || isSelected) {
                button.connect('notify::hover', () => this._applyDayButtonAccent(button));
            }
            this._applyDayButtonAccent(button);

            let offsetCols = this.show_week_numbers ? 1 : 0;
            this._table.add(group,
                            { row: row, col: offsetCols + (7 + iter.getDay() - this._weekStart) % 7 });

            if (this.show_week_numbers && iter.getDay() == 4) {
                let label = new St.Label({ text: iter.toLocaleFormat('%V'),
                                           style_class: 'calendar-day-base calendar-week-number'});
                this._table.add(label,
                                { row: row, col: 0, y_align: St.Align.MIDDLE });
            }

            let color_set = this.events_manager.get_colors_for_date(iter);

            if (this.events_enabled && color_set !== null) {
                let node = dot_box.get_theme_node();
                let dot_box_width = node.get_width();
                let dot_width = dot_box_width / color_set.length;

                for (let i = 0; i < color_set.length; i++) {
                    let color = color_set[i];
                    let dot = new St.Bin(
                        {
                            style_class: "calendar-day-event-dot",
                            style: `background-color: ${color};`,
                            x_align: Clutter.ActorAlign.CENTER
                        }
                    );

                    dot_box.add_actor(dot);
                }
            }

            iter.setTime(iter.getTime() + MSECS_IN_DAY);
            if (iter.getDay() == this._weekStart) {
                row++;
                // We always stop after placing 6 rows, even if month fits in 4
                // to prevent issues with jumping controls, see #226
                if (row > 6) {
                    break;
                }
            }
        }
    }

    _allocate_dot_box (actor, box, flags) {
        let children = actor.get_children();

        if (children.length == 0) {
            return;
        }

        let a_dot = children[0];

        let box_width = box.x2 - box.x1;
        let box_height = box.y2 - box.y1;
        let [mw, nw] = a_dot.get_preferred_width(-1);
        let [mh, nh] = a_dot.get_preferred_height(-1);

        let max_children_per_row = Math.trunc(box_width / nw);

        let [found, max_rows] = actor.get_theme_node().lookup_double("max-rows", false);

        if (found) {
            max_rows = Math.trunc(max_rows);
        } else {
            max_rows = 2;
        }

        let n_rows = Math.min(max_rows, Math.ceil(children.length / max_children_per_row));

        let dots_left = children.length;
        let i = 0;
        for (let dot_row = 0; dot_row < n_rows; dot_row++, dots_left -= max_children_per_row) {
            let dots_this_row = Math.min(dots_left, max_children_per_row);
            let total_child_width = nw * dots_this_row;

            let start_x = Math.floor((box_width - total_child_width) / 2);

            let cbox = new Clutter.ActorBox();
            cbox.x1 = start_x;
            cbox.y1 = dot_row * nh;
            cbox.x2 = cbox.x1 + nw;
            cbox.y2 = cbox.y1 + nh;

            while (i < ((dot_row * max_children_per_row) + dots_this_row)) {
                if (flags !== undefined) {
                    children[i].allocate(cbox, flags);
                } else {
                    children[i].allocate(cbox);
                }

                cbox.x1 += nw;
                cbox.x2 += nw;

                i++;
            }
        }
    }
}

Signals.addSignalMethods(Calendar.prototype);


