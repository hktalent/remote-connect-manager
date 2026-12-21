# 直接用仓库里已有的 Hack-Tools 产物 web/hktdist，镜像构建阶段不再拉上游重建。
# 需要更新时先在本地跑一次 ./up.sh --hkt（或 ./scripts/hktdist.sh），再构建镜像；
# 本机没有 node 时可以用容器跑一次：
#   docker run --rm -v "$PWD":/src -w /src node:20-bookworm-slim \
#     bash -c "chmod +x scripts/hktdist.sh && ./scripts/hktdist.sh --force"
# 拉不动 Docker Hub 时可改 --build-arg DOCKER_CLI_IMAGE=<你的镜像加速地址>/docker:27-cli
ARG DOCKER_CLI_IMAGE=docker:27-cli

FROM golang:latest AS builder

WORKDIR /app
COPY go.mod go.sum ./
COPY vendor ./vendor
COPY main.go ./
COPY desktop.go ./
COPY internal ./internal
COPY web ./web
COPY scripts ./scripts
COPY payloads ./payloads
COPY README.md ./
COPY README.zh-CN.md ./
COPY img ./img
# 产物缺失时直接失败并给出修复命令，而不是打出一个抽屉是空白的镜像
RUN if [ ! -f web/hktdist/index.html ]; then \
      echo "web/hktdist 缺失：先执行 ./up.sh --hkt（需要 node/npm），或恢复 git 里的产物" >&2; \
      exit 1; \
    fi \
    && if [ ! -f web/tools/cyberchef/index.html ] || [ ! -f web/tools/payload/lib.js ]; then \
      echo "web/tools 缺失：先执行 ./scripts/toolsets.sh（或 ./up.sh --tools）生成工具箱产物" >&2; \
      exit 1; \
    fi \
    && CGO_ENABLED=0 GOFLAGS=-mod=vendor go build -o remote-connect-manager .

# docker CLI（只有客户端，不含 dockerd）：云隧道回连的「外部执行」模式用它 docker exec
# 借用宿主机容器里的 gh / cloudflared。直接从官方镜像取静态二进制，构建期不访问 download.docker.com。
FROM ${DOCKER_CLI_IMAGE} AS dockercli

# 运行阶段
FROM debian:bookworm-slim

WORKDIR /app

COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
RUN docker --version

COPY --from=builder /app/remote-connect-manager /app/remote-connect-manager
COPY --from=builder /app/web /app/web
COPY --from=builder /app/payloads /app/payloads
COPY start.sh /app/start.sh
RUN chmod +x /app/start.sh /app/remote-connect-manager \
    && mkdir -p /app/data/screenshots /app/data/keys

EXPOSE 8080

CMD ["/app/start.sh"]
