# Fluent Calendar & Notifications (`fluent-calendar-and-notifications@tylerlmelton`)

[![Download Latest Release](https://img.shields.io/github/v/release/tylerlmelton/fluent-calendar-and-notifications?label=Download&style=for-the-badge&logo=github&color=0078D4)](https://github.com/tylerlmelton/fluent-calendar-and-notifications/releases/latest)

A Windows 11 Fluent-styled combined **Notification Center** and **collapsible Calendar** applet with a stacked taskbar clock for the **Cinnamon** desktop environment, combining Cinnamon's built-in `calendar@cinnamon.org` and `notifications@cinnamon.org`.

## Screenshots

| Expanded Calendar & Notifications | Collapsed Calendar |
| :---: | :---: |
| ![Expanded Calendar and Notifications](screenshots/Screenshot%20from%202026-12-26%2012-59-37.png) | ![Collapsed Calendar](screenshots/Screenshot%20from%202026-12-26%2012-59-46.png) |

## Features

- **Windows 11 Stacked Flyout:** Two floating rounded Fluent 2 cards snapped to the screen edge—**Notifications** on top and a **collapsible Calendar** on the bottom—matching **Eleven Menu**, **Fluent Window List**, and **Fluent Tray & Controls** in both Dark and Light themes.
- **Built-in Notification Center:** Captures Cinnamon notifications natively via `Main.messageTray` with newest-first ordering, live relative timestamps, **Clear all**, and a **Do Not Disturb** toggle synced with Cinnamon's `org.cinnamon.desktop.notifications` (`display-notifications`) setting.
- **Collapsible Calendar Card:** Click the chevron button in the calendar header to collapse the calendar grid and automatically expand the Notifications card into the freed vertical space, just like Windows 11.
- **Windows 11 Stacked Panel Clock & Notification Badge:** Right-aligned two-line clock (time over date) with width latching plus a compact unread count badge, critical pulse indicator, or Do Not Disturb icon next to the clock.
- **Date & Time Settings Integration:** Respects Cinnamon's **Date & Time** settings live—including **Use 24h clock**, **Display the date** (toggles the second line on/off), **Display seconds**, and **First day of week**.
- **Flexible Formatting:** Choose from built-in stacked date formats (`M/D/YYYY`, `D/M/YYYY`, `MM/DD/YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`, or locale short date), toggle lowercase/uppercase `am`/`pm`, or switch to a custom `strftime` format.
- **Full Calendar & Events Support:** Retains month/year navigation (left-click arrows or scroll for months, right-click arrows for years), week numbers, Evolution Data Server / calendar events list, and configurable global hotkeys (default `Super+C` / `Super+N` to open, `Shift+Super+C` to clear notifications).
- **Panel Orientation Support:** Works on top, bottom, left, and right panels (automatically adapting to vertical layout on side panels).

## Requirements

- **Cinnamon 6.x** (tested on Linux Mint / Cinnamon 6.8; includes compatibility fallbacks for older Cinnamon 6.x releases)

## Installation

### Option 1: Clone and run `install.sh`

```bash
git clone https://github.com/tylerlmelton/fluent-calendar-and-notifications.git
cd fluent-calendar-and-notifications
chmod +x install.sh
./install.sh
```

For live development (symlinks the repo into `~/.local/share/cinnamon/applets/`):

```bash
./install.sh --symlink
```

### Option 2: Clone directly into Cinnamon's applets directory

```bash
git clone https://github.com/tylerlmelton/fluent-calendar-and-notifications.git ~/.local/share/cinnamon/applets/fluent-calendar-and-notifications@tylerlmelton
```

Then:

1. Open **System Settings → Applets → Manage**.
2. Search for **Fluent Calendar & Notifications** and click **+** to add it to your panel.
3. *(Recommended)* Remove the built-in **Calendar** and **Notifications** applets from your panel so this applet handles both cleanly without duplicates.
4. Reload Cinnamon on X11 if needed (`Alt+F2` → type `r` → `Enter`).

## Configuration

Right-click the clock on the panel → **Configure...** to adjust:

- **Show calendar events** & **Show week numbers**
- **Panel date format** (`M/D/YYYY`, `D/M/YYYY`, `MM/DD/YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`, or locale short date)
- **Use lowercase am/pm** (for 12-hour clocks)
- **Use a custom date format** (with custom panel and tooltip `strftime` strings)
- **Keyboard shortcut** to open the calendar (default `Super+C`)

System clock options (**Use 24h clock**, **Display the date**, **Display seconds**, **First day of week**) are controlled via **Date and Time Settings** at the bottom of the calendar popup.

## Debugging

- Open Looking Glass: `Super+L` (or `Alt+F2` → `lg`) → **Log** tab
- Watch session errors: `tail -f ~/.xsession-errors`
- Reload applet via D-Bus:
  ```bash
  dbus-send --session --dest=org.Cinnamon --type=method_call /org/Cinnamon org.Cinnamon.ReloadXlet string:fluent-calendar-and-notifications@tylerlmelton string:APPLET
  ```

## Credits & License

Derived from the Cinnamon desktop's built-in `calendar@cinnamon.org` applet by the Linux Mint / Cinnamon team.

Licensed under the **GNU General Public License v3.0** — see [LICENSE](LICENSE) for details.
