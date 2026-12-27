PREFIX ?= /usr
DESTDIR ?=

DATADIR := $(PREFIX)/share
UUID := fluent-calendar-and-notifications@tylerlmelton
APPLET_DIR := $(DATADIR)/cinnamon/applets/$(UUID)

.PHONY: all install uninstall clean

all:
	@true

install:
	install -d "$(DESTDIR)$(APPLET_DIR)"
	install -m 0644 \
		metadata.json \
		settings-schema.json \
		stylesheet.css \
		applet.js \
		calendar.js \
		eventView.js \
		README.md \
		LICENSE \
		"$(DESTDIR)$(APPLET_DIR)/"

uninstall:
	rm -rf "$(DESTDIR)$(APPLET_DIR)"

clean:
	@true
