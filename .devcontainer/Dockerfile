FROM mcr.microsoft.com/devcontainers/base:bookworm

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    tigervnc-standalone-server \
    tigervnc-common \
    icewm \
    tint2 \
    xdotool \
    python3-gi \
    gir1.2-gtk-3.0 \
    lxterminal \
    pcmanfm \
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

COPY codespace-entrypoint.sh /usr/local/share/codespace-entrypoint.sh
RUN chmod +x /usr/local/share/codespace-entrypoint.sh

ENTRYPOINT ["/usr/local/share/codespace-entrypoint.sh"]
CMD ["sleep", "infinity"]
