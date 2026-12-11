FROM node:22-alpine
WORKDIR /app
COPY server.mjs package.json ./
ENV NODE_ENV=production MCP_PORT=8000
EXPOSE 8000
USER node
CMD ["node", "server.mjs"]
