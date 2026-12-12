FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 make g++ ca-certificates git && rm -rf /var/lib/apt/lists/*
LABEL io.kamakura.storage-contract="1" io.kamakura.readiness="1" io.kamakura.backends="sqlite"
WORKDIR /app
# Optional Discord self voice runtime. OFF by default; binary extension only.
ARG DISCORD_VOICE_BUILD=false
COPY voice/install.sh /tmp/install-discord-voice.sh
RUN if [ "$DISCORD_VOICE_BUILD" = true ]; then \
      apt-get update && apt-get install -y --no-install-recommends python3-venv git libopus0 && \
      sh /tmp/install-discord-voice.sh /app/voice-venv && \
      chown -R node:node /app/voice-venv && \
      rm -rf /var/lib/apt/lists/*; \
    elif [ "$DISCORD_VOICE_BUILD" != false ]; then exit 1; fi
RUN chown node:node /app
USER node
COPY --chown=node:node package*.json .npmrc ./
RUN npm ci
COPY --chown=node:node tsconfig.json persona.md identity.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node static ./static
COPY --chown=node:node voice ./voice
RUN npm run build && npm prune --omit=dev && mkdir -p /app/data /app/auth
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=6 CMD ["node", "-e", "const f=require('node:fs'),m=JSON.parse(f.readFileSync('/tmp/kamakura-ready','utf8'));if(f.readFileSync('/proc/'+m.pid+'/stat','utf8').split(') ')[1].split(' ')[19]!==m.start)process.exit(1)"]
CMD ["node", "dist/index.js"]
