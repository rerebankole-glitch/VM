# Build a pinned GitHub theme in a disposable stage; retain its GPL license.
FROM debian:bookworm-slim AS fluent-theme
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN git init -q /tmp/fluent && cd /tmp/fluent \
    && git -c credential.helper= fetch -q --depth 1 https://github.com/vinceliuice/Fluent-gtk-theme.git 7a49a464b0188c340101c52965c18190b1c694cf \
    && git checkout -q --detach FETCH_HEAD \
    && bash ./install.sh --dest /tmp/themes --color dark --size standard \
    && test -s /tmp/themes/Fluent-Dark/gtk-3.0/gtk.css \
    && test -s /tmp/themes/Fluent-Dark/gtk-2.0/gtkrc \
    && test -s /tmp/themes/Fluent-Dark/COPYING

FROM mcr.microsoft.com/devcontainers/base:bookworm

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    tigervnc-standalone-server \
    tigervnc-common \
    icewm \
    tint2 \
    xdotool \
    python3-gi \
    gir1.2-gtk-3.0 \
    librsvg2-common \
    lxterminal \
    pcmanfm \
    lxappearance \
    obconf \
    gtk2-engines-murrine \
    gtk2-engines-pixbuf \
    fonts-inter \
    firefox-esr \
    dillo \
    htop \
    procps \
    python3-aiohttp \
    dbus-x11 \
    x11-xserver-utils \
    xwallpaper \
    imagemagick \
    fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

COPY --from=fluent-theme /tmp/themes/Fluent-Dark /usr/share/themes/Fluent-Dark

COPY codespace-entrypoint.sh /usr/local/share/codespace-entrypoint.sh
RUN chmod +x /usr/local/share/codespace-entrypoint.sh

ENTRYPOINT ["/usr/local/share/codespace-entrypoint.sh"]
CMD ["sleep", "infinity"]
