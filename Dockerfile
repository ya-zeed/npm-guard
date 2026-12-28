FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY public ./public
RUN mkdir -p /data /projects && chown node:node /data
ENV NODE_ENV=production PROJECTS_ROOT=/projects DATA_DIR=/data
USER node
EXPOSE 7070
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO- http://127.0.0.1:7070/health || exit 1
CMD ["node", "src/server.js"]
