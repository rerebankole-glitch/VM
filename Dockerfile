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

FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:1 \
    HOME=/home/demo \
    VM_HOME=/home/demo \
    VM_WEB_ROOT=/opt/vm-web \
    USER=demo \
    PORT=7860 \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    SAVE_VAULT_URL=https://bmgmuykcjhppxauzxefs.supabase.co/functions/v1/novnc-save-vault

RUN apt-get update && apt-get install -y --no-install-recommends \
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
    dillo \
    firefox-esr \
    htop \
    procps \
    curl \
    wget \
    git \
    nano \
    python3 \
    python3-aiohttp \
    ca-certificates \
    dbus-x11 \
    x11-xserver-utils \
    libgl1-mesa-dri \
    libglx-mesa0 \
    libgl1 \
    mesa-utils \
    imagemagick \
    xwallpaper \
    fonts-dejavu-core \
    sudo \
    tar \
    gzip \
    unzip \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 -s /bin/bash demo \
    && echo "demo:demo" | chpasswd \
    && echo "demo ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/demo \
    && chmod 0440 /etc/sudoers.d/demo \
    && mkdir -p /opt/novnc-gateway /opt/vm-web /home/demo/Desktop /home/demo/Workspace \
    && chown -R demo:demo /home/demo /opt/novnc-gateway /opt/vm-web

COPY --from=fluent-theme /tmp/themes/Fluent-Dark /usr/share/themes/Fluent-Dark

COPY --chown=demo:demo index.html /opt/vm-web/index.html
COPY --chown=demo:demo app /opt/vm-web/app
COPY --chown=demo:demo assets /opt/vm-web/assets
COPY --chown=demo:demo docs /opt/vm-web/docs
# Unlocked defaults apply even when a saved home directory is restored.
# Existing Firefox user preferences continue to take precedence.
COPY cloud-vm/firefox/policies.json /usr/lib/firefox-esr/distribution/policies.json
COPY --chown=demo:demo cloud-vm/server.py /opt/novnc-gateway/server.py
COPY --chown=demo:demo cloud-vm/start-container.sh /opt/novnc-gateway/start-container.sh
COPY --chown=demo:demo cloud-vm/fusion-wallpaper.png /opt/novnc-gateway/fusion-wallpaper.png
RUN chmod +x /opt/novnc-gateway/start-container.sh

USER 1000
WORKDIR /home/demo

# Seed Firefox's initial profile at build time. This does not launch a browser
# on the live service or overwrite user choices on each startup.
RUN firefox-esr --headless --screenshot /tmp/ff-warm.png about:blank >/dev/null 2>&1 || true; \
    rm -f /tmp/ff-warm.png

EXPOSE 7860

CMD ["/opt/novnc-gateway/start-container.sh"]
