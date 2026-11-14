# 构建 Vite 前端产物。
FROM oven/bun:1.3.13 AS web-build

WORKDIR /app/web
COPY web/package.json web/bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --cache-dir=/root/.bun/install/cache
COPY VERSION /app/VERSION
COPY CHANGELOG.md /app/CHANGELOG.md
COPY web ./
RUN bun run build

FROM python:3.13-slim AS backend
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_LINK_MODE=copy CANVAS_DATA_DIR=/app/data/backend
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git libpq5 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir uv
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./backend/
RUN uv sync --project backend --frozen --no-dev --no-install-project
COPY backend ./backend
COPY VERSION ./VERSION
COPY --from=web-build /app/web/dist ./web/dist
EXPOSE 3001
CMD ["uv", "run", "--project", "backend", "--no-sync", "uvicorn", "main:app", "--app-dir", "backend", "--host", "0.0.0.0", "--port", "3001", "--proxy-headers"]

FROM nginx:1.27-alpine AS app

COPY --from=web-build /app/web/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 3000
