FROM node:22-alpine
WORKDIR /app
COPY server.mjs LICENSE-icons ./
COPY public ./public
ENV NODE_ENV=production BIND_HOST=0.0.0.0 PORT=3440
USER node
EXPOSE 3440
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD ["node", "-e", "fetch('http://127.0.0.1:3440/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
