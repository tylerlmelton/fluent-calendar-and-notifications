# Fluent Calendar (`fluent-calendar@tylerlmelton`)

A Windows 11 Fluent-styled calendar and stacked taskbar clock applet for the **Cinnamon** desktop environment, forked from Cinnamon's built-in `calendar@cinnamon.org`.

## Features

- **Windows 11 Stacked Panel Clock:** Right-aligned two-line clock (time over date) with width latching to prevent horizontal panel jitter as digits change.
- **Fluent Taskbar Highlight:** Rounded panel tile with smooth dark and light hover, pressed, and menu-open highlight states that automatically follow your active Cinnamon/portal theme and match **Eleven Menu**, **Fluent Window List**, and **Fluent Tray & Controls**.
- **Floating Edge-Snapped Calendar Flyout:** `6px` floating gap and `10px` rounded corners snapped cleanly to the screen edge on horizontal panels, keeping your active theme's opaque popup styling.
- **Date & Time Settings Integration:** Respects Cinnamon's **Date & Time** settings live—including **Use 24h clock**, **Display the date** (toggles the second line on/off), **Display seconds**, and **First day of week**.
- **Flexible Formatting:** Choose from built-in stacked date formats (`M/D/YYYY`, `D/M/YYYY`, `MM/DD/YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`, or locale short date), toggle lowercase/uppercase `am`/`pm`, or switch to a custom `strftime` format.
- **Full Calendar & Events Support:** Retains Cinnamon's month/year navigation, week numbers, Evolution Data Server / calendar events list, and configurable global hotkey (default `Super+C`).
- **Panel Orientation Support:** Works on top, bottom, left, and right panels (automatically adapting to vertical layout on side panels).

## Requirements

- **Cinnamon 6.x** (tested on Linux Mint / Cinnamon 6.8; includes compatibility fallbacks for older Cinnamon 6.x releases)

## Installation

### Option 1: Clone and run `install.sh`

```bash
git clone https://github.com/tylerlmelton/fluent-calendar.git
cd fluent-calendar
chmod +x install.sh
./install.sh
```

For live development (symlinks the repo into `~/.local/share/cinnamon/applets/`):

```bash
./install.sh --symlink
```

### Option 2: Clone directly into Cinnamon's applets directory

```bash
git clone https://github.com/tylerlmelton/fluent-calendar.git ~/.local/share/cinnamon/applets/fluent-calendar@tylerlmelton
```

Then:

1. Open **System Settings → Applets → Manage**.
2. Search for **Fluent Calendar** and click **+** to add it to your panel.
3. *(Optional)* Remove the built-in **Calendar** applet from your panel to avoid duplicates.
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
  dbus-send --session --dest=org.Cinnamon --type=method_call /org/Cinnamon org.Cinnamon.ReloadXlet string:fluent-calendar@tylerlmelton string:APPLET
  ```

## Credits & License

Derived from the Cinnamon desktop's built-in `calendar@cinnamon.org` applet by the Linux Mint / Cinnamon team.

Licensed under the **GNU General Public License v3.0** — see [LICENSE](LICENSE) for details.
