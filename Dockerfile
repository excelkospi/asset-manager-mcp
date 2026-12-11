FROM node:22-alpine
# 서버는 외부 패키지 없이 node 하나로 돈다. 이미지에 딸려 오는 npm·yarn·corepack(과 그 안의 패키지)은 쓰지 않으므로 지우고, 기본 패키지는 최신 보안 패치로 올린다.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn* \
 && apk upgrade --no-cache
WORKDIR /app
COPY server.mjs package.json ./
ENV NODE_ENV=production MCP_PORT=8000
EXPOSE 8000
USER node
CMD ["node", "server.mjs"]
