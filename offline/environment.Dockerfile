FROM ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install --yes --no-install-recommends \
    build-essential git python3 curl ca-certificates patch libgmp-dev zlib1g-dev \
    tar gzip xz-utils iproute2 \
    && rm -rf /var/lib/apt/lists/*
