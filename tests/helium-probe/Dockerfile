# Isolated compatibility probe, not the deployed VM image.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl xdg-utils fonts-dejavu-core \
    libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcups2 \
    libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 libgtk-3-0 libnspr4 libnss3 \
    libpango-1.0-0 libcairo2 libx11-6 libxcb1 libxcomposite1 libxdamage1 \
    libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
    && rm -rf /var/lib/apt/lists/*
# Pinned upstream official release and checksum from its GitHub release metadata.
RUN curl -fsSL --retry 3 -o /tmp/helium.deb \
    https://github.com/imputnet/helium-linux/releases/download/0.22.5.1/helium-bin_0.22.5.1-1_amd64.deb \
    && echo '26d710bde5cf910eea95a1ae90a05d6eeecf8cf48885e731339735662a3e7c29  /tmp/helium.deb' | sha256sum -c - \
    && apt-get update && apt-get install -y --no-install-recommends /tmp/helium.deb \
    && rm -f /tmp/helium.deb && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 demo
COPY tests/helium-probe/probe.sh /probe.sh
USER demo
WORKDIR /home/demo
CMD ["sh", "/probe.sh"]
