# Multi-stage build: compile TypeScript, then ship only the runtime.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER app
EXPOSE 3000
# MODEL_API_KEY must be injected at runtime, e.g.:
#   docker run -e MODEL_API_KEY=LLM_... -p 3000:3000 meta-muse-mcp-server
CMD ["node", "dist/index.js"]
