# Stand-in for Norish's MCP server, whose source is not published: same shape (npm at build time, two stages).
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /src
COPY package.json http.js ./
RUN npm install --omit=dev

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
WORKDIR /app
COPY --from=build /src ./
USER node
EXPOSE 3001
HEALTHCHECK --interval=1m --start-period=1m --start-interval=2s CMD wget -qO- http://127.0.0.1:3001/healthz >/dev/null || exit 1
CMD ["node", "http.js"]
