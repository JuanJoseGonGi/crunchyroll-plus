# Camoufox-based Subdivx bridge. Camoufox is a modified Firefox, so the image
# needs the same X11/GTK libraries the scraper sidecar uses.
FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgtk-3-0 \
    libasound2 \
    libx11-xcb1 \
    libdbus-glib-1-2 \
    libxt6 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libpango-1.0-0 \
    libcairo2 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libgbm1 \
    libxkbcommon0 \
    xvfb \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && python -m camoufox fetch

COPY bridge.py subdivx.py ./

ENV SUBDIVX_HOST=0.0.0.0
ENV SUBDIVX_PORT=8787
EXPOSE 8787

CMD ["python", "bridge.py"]
