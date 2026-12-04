ARG BUILD_OS=idris2-wasm-build-os:20261203
FROM ${BUILD_OS} AS sdk-node
COPY emsdk.tar.gz /tmp/emsdk.tar.gz
RUN mkdir -p /opt/node && tar --no-same-owner -xzf /tmp/emsdk.tar.gz \
    --strip-components=3 -C /opt/node emsdk/node/22.16.0_64bit

FROM ${BUILD_OS}
COPY --from=sdk-node /opt/node /opt/node
ENV PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers \
    DEBIAN_FRONTEND=noninteractive
COPY sources.tar.gz emsdk.tar.gz manifest.json sdk-files.json /opt/inputs/
COPY project.tar.gz /tmp/project.tar.gz
RUN mkdir /project && tar --no-same-owner -xzf /tmp/project.tar.gz -C /project \
    && rm /tmp/project.tar.gz
WORKDIR /project
RUN npm ci --ignore-scripts --no-audit --no-fund \
    && npx playwright install --with-deps chromium \
    && rm -rf /project/node_modules
RUN dpkg-query -W -f='${Package}\t${Version}\n' > /opt/system-packages.txt \
    && node --version > /opt/node-version.txt \
    && npm --version > /opt/npm-version.txt
ENTRYPOINT ["/bin/bash", "/project/offline/run.sh"]
