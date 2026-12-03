# Isolated compatibility probe, not the deployed VM image.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl xdg-utils fonts-dejavu-core xz-utils \
    libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcups2 \
    libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 libgtk-3-0 libnspr4 libnss3 \
    libpango-1.0-0 libcairo2 libx11-6 libxcb1 libxcomposite1 libxdamage1 \
    libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && rm -rf /var/lib/apt/lists/*
# Pinned official portable release: the .deb depends on newer Debian libraries.
RUN curl -fsSL --retry 3 -o /tmp/helium.tar.xz \
    https://github.com/imputnet/helium-linux/releases/download/0.22.5.1/helium-0.22.5.1-x86_64_linux.tar.xz \
    && echo '2d5ba1e03c4da061de9adf2b714b967ab55b7b017b37cd93080fdb97c0038886  /tmp/helium.tar.xz' | sha256sum -c - \
    && mkdir -p /opt/helium && tar -xJf /tmp/helium.tar.xz -C /opt/helium --strip-components=1 \
    && rm /tmp/helium.tar.xz && ln -s /opt/helium/helium-wrapper /usr/local/bin/helium \
    && useradd -m -u 1000 demo
COPY probe.sh /probe.sh
USER demo
WORKDIR /home/demo
CMD ["sh", "/probe.sh"]
