# 直接用仓库里已有的 Hack-Tools 产物 web/hktdist，镜像构建阶段不再拉上游重建。
# 需要更新时先在本地跑一次 ./up.sh --hkt（或 ./scripts/hktdist.sh），再构建镜像；
# 本机没有 node 时可以用容器跑一次：
#   docker run --rm -v "$PWD":/src -w /src node:20-bookworm-slim \
#     bash -c "chmod +x scripts/hktdist.sh && ./scripts/hktdist.sh --force"
FROM golang:latest AS builder

WORKDIR /app
COPY go.mod go.sum ./
COPY vendor ./vendor
COPY main.go ./
COPY desktop.go ./
COPY internal ./internal
COPY web ./web
COPY payloads ./payloads
COPY README.md ./
COPY README.zh-CN.md ./
COPY img ./img
# 产物缺失时直接失败并给出修复命令，而不是打出一个抽屉是空白的镜像
RUN if [ ! -f web/hktdist/index.html ]; then \
      echo "web/hktdist 缺失：先执行 ./up.sh --hkt（需要 node/npm），或恢复 git 里的产物" >&2; \
      exit 1; \
    fi \
    && CGO_ENABLED=0 GOFLAGS=-mod=vendor go build -o remote-connect-manager .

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
