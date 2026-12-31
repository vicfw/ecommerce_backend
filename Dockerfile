FROM oven/bun:1

WORKDIR /app

COPY package.json bun.lockb ./
RUN bun install --frozen-lockfile

COPY drizzle ./drizzle
COPY src ./src
COPY tsconfig.json ./tsconfig.json

EXPOSE 9000

CMD ["bun", "run", "src/server.ts"]
