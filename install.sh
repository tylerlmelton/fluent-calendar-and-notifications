#!/usr/bin/env bash
set -euo pipefail

UUID="fluent-calendar-and-notifications@tylerlmelton"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DEST_PARENT="${HOME}/.local/share/cinnamon/applets"
DEST_DIR="${DEST_PARENT}/${UUID}"

MODE="copy"
if [ "${1:-}" = "--symlink" ] || [ "${1:-}" = "--dev" ]; then
    MODE="symlink"
elif [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    echo "Usage: ./install.sh [--symlink]"
    echo ""
    echo "  (default)    Copy applet files into ${DEST_DIR}"
    echo "  --symlink    Symlink this repository into ${DEST_DIR} for live development"
    exit 0
fi

mkdir -p "${DEST_PARENT}"

# Guard against running install.sh when the repo is already cloned directly into DEST_DIR
if [ -e "${DEST_DIR}" ] && [ "$(cd "${DEST_DIR}" && pwd -P)" = "${SRC_DIR}" ]; then
    echo "Applet is already located at ${DEST_DIR} — nothing to copy."
else
    if [ -L "${DEST_DIR}" ] || [ -e "${DEST_DIR}" ]; then
        rm -rf "${DEST_DIR}"
    fi

    if [ "${MODE}" = "symlink" ]; then
        ln -s "${SRC_DIR}" "${DEST_DIR}"
        echo "Installed symlink: ${DEST_DIR} -> ${SRC_DIR}"
    else
        mkdir -p "${DEST_DIR}"
        for item in metadata.json settings-schema.json stylesheet.css applet.js calendar.js eventView.js README.md LICENSE; do
            if [ -e "${SRC_DIR}/${item}" ]; then
                cp -a "${SRC_DIR}/${item}" "${DEST_DIR}/"
            fi
        done
        echo "Installed applet files to: ${DEST_DIR}"
    fi
fi

echo ""
echo "Next steps:"
echo "  1. Open System Settings -> Applets -> Manage"
echo "  2. Find 'Fluent Calendar & Notifications' and click '+' to add it to your panel"
echo "  3. (Recommended) Remove the built-in Calendar and Notifications applets to avoid duplicates"
echo "  4. Press Alt+F2, type 'r', and hit Enter to reload Cinnamon on X11 if needed"
