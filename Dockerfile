FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build && npm prune --omit=dev
RUN mkdir -p /data
ENV DATA_DIR=/data PORT=8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
