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
    lxterminal \
    pcmanfm \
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

COPY --chown=demo:demo index.html /opt/vm-web/index.html
COPY --chown=demo:demo app /opt/vm-web/app
COPY --chown=demo:demo assets /opt/vm-web/assets
COPY --chown=demo:demo docs /opt/vm-web/docs
COPY --chown=demo:demo cloud-vm/server.py /opt/novnc-gateway/server.py
COPY --chown=demo:demo cloud-vm/start-container.sh /opt/novnc-gateway/start-container.sh
RUN chmod +x /opt/novnc-gateway/start-container.sh

USER 1000
WORKDIR /home/demo

# Firefox speed: pre-create the profile + skip first-run setup at image
# build, so the first click in antiX opens near-instantly instead of
# spending seconds creating ~/.mozilla and showing first-run pages.
RUN firefox-esr --headless --screenshot /tmp/ff-warm.png about:blank >/dev/null 2>&1 || true; \
    for p in /home/demo/.mozilla/firefox/*.default*; do \
        if [ -d "$p" ]; then \
            printf '%s\n' \
                'user_pref("browser.shell.checkDefaultBrowser", false);' \
                'user_pref("browser.startup.homepage_override.mstone", "ignore");' \
                'user_pref("browser.startup.page", 0);' \
                'user_pref("browser.sessionstore.resume_from_crash", false);' \
                'user_pref("toolkit.telemetry.enabled", false);' \
                'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);' \
                > "$p/user.js"; \
        fi; \
    done; \
    rm -f /tmp/ff-warm.png

# Pre-generate the FusionOS desktop wallpaper at build so the X11 session
# always has its background — a missing wallpaper plus a late IceWM repaint
# is what leaves the GRAY X root on screen.
RUN convert -size 1366x768 gradient:'#0b1120-#1e293b' \
        -fill '#38bdf8' -stroke none -draw "polygon 683,268 739,324 683,380 627,324" \
        -fill '#0f172a' -draw "polygon 683,292 715,324 683,356 651,324" \
        -fill none -stroke '#38bdf8' -strokewidth 2 -draw "line 480,414 886,414" \
        -stroke none -font DejaVu-Sans-Bold -pointsize 52 -fill '#f8fafc' \
        -gravity center -annotate +0+96 "FusionOS" \
        -font DejaVu-Sans -pointsize 17 -fill '#94a3b8' \
        -annotate +0+152 "Windows + macOS + Linux  ·  real Debian x86_64" \
        /home/demo/fusionos-wallpaper.png >/dev/null 2>&1 || \
    convert -size 1366x768 gradient:'#0b1120-#1e293b' \
        /home/demo/fusionos-wallpaper.png >/dev/null 2>&1 || true

EXPOSE 7860

CMD ["/opt/novnc-gateway/start-container.sh"]
