FROM node:24-bookworm-slim
WORKDIR /srv/aegisnet
ENV NODE_ENV=production AEGIS_PUBLIC=1 HOST=0.0.0.0
COPY --chown=node:node backend/ ./backend/
COPY --chown=node:node web/ ./web/
COPY --chown=node:node data/ ./data/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "backend/server.js"]
