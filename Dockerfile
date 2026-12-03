# Hack-Tools 前端：从上游 LasCC/HackTools 拉源码构建（webpack），产物给下面的 Go embed 用
# 想固定版本：docker build --build-arg HKT_REF=0.5.0 .
FROM node:20-bookworm-slim AS hktdist

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates tar \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY scripts ./scripts
COPY hktdist.version ./
# 默认跟上游最新版本；离线想用仓库里已有的 web/hktdist 时加 --build-arg HKT_SKIP=1
ARG HKT_REF=
ARG HKT_SKIP=0
COPY web/hktdist ./web/hktdist
RUN if [ "$HKT_SKIP" = "1" ]; then \
      echo "跳过 Hack-Tools 重新构建，使用仓库内已有的 web/hktdist"; \
    else \
      chmod +x scripts/hktdist.sh && ./scripts/hktdist.sh --force ${HKT_REF:+--ref=$HKT_REF}; \
    fi

# 构建阶段：使用 vendor 依赖，构建过程无需联网
FROM golang:latest AS builder

WORKDIR /app
COPY go.mod go.sum ./
COPY vendor ./vendor
COPY main.go ./
COPY desktop.go ./
COPY internal ./internal
COPY web ./web
COPY --from=hktdist /src/web/hktdist ./web/hktdist
COPY payloads ./payloads
COPY README.md ./
COPY README.zh-CN.md ./
RUN CGO_ENABLED=0 GOFLAGS=-mod=vendor go build -o remote-connect-manager .

# 运行阶段
FROM debian:bookworm-slim

WORKDIR /app

COPY --from=builder /app/remote-connect-manager /app/remote-connect-manager
COPY --from=builder /app/web /app/web
COPY --from=builder /app/payloads /app/payloads
COPY start.sh /app/start.sh
RUN chmod +x /app/start.sh /app/remote-connect-manager \
    && mkdir -p /app/data/screenshots /app/data/keys

EXPOSE 8080

CMD ["/app/start.sh"]
