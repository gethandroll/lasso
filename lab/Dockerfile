# What a row's commands run in. It holds no credential: the model is called from
# outside it, and GitHub's token is added to requests after they leave.
FROM node:24-trixie-slim

# One toolchain for every row: Node with pnpm, Python with uv, a C toolchain for
# native modules, and Chromium with Playwright. Bump the pins here.
# libnss-myhostname resolves every *.localhost name to loopback for glibc, so
# Node reaches a dev server on such a host as Chromium does (some serve on
# app.localhost and its subdomains). Its package adds it to the hosts
# line of /etc/nsswitch.conf; the grep fails the build if it did not.
# IPv4 sorts first, so a server told to listen on localhost takes 127.0.0.1:
# with no IPv6 address but loopback's, glibc leaves ::1 out of a client's
# lookup, and a server on ::1 alone was refused.
# pi-env is Pi's remote-environment daemon: Pi's own read, write, edit and bash
# tools reach this container through it. Keep its version with the pi packages
# in package.json.
ARG PI_ENV_VERSION=1.8.0
ARG PNPM_VERSION=12.26.0
ARG PLAYWRIGHT_VERSION=1.65.2
ARG UV_VERSION=0.13.13

# A repository that pins another Playwright version downloads its own browser,
# and needs cdn.playwright.dev in the row's hosts.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN apt-get update \
	&& apt-get install --yes --no-install-recommends \
		ca-certificates curl git ripgrep jq zip unzip procps build-essential python3 python3-venv python3-yaml \
		libnss-myhostname tini \
	&& grep -Eq '^hosts:.*myhostname' /etc/nsswitch.conf \
	&& echo 'precedence ::ffff:0:0/96 100' >> /etc/gai.conf \
	&& npm install --global pnpm@${PNPM_VERSION} playwright@${PLAYWRIGHT_VERSION} \
	&& playwright install --with-deps chromium \
	&& rm -rf /var/lib/apt/lists/* /root/.npm \
	&& curl -fsSL https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-$(uname -m)-unknown-linux-gnu.tar.gz \
		| tar -xz --strip-components=1 -C /usr/local/bin \
	&& cd /tmp && npm pack @earendil-works/pi-env@${PI_ENV_VERSION} \
	&& tar -xzf earendil-works-pi-env-${PI_ENV_VERSION}.tgz \
	&& case "$(uname -m)" in aarch64) arch=arm64 ;; *) arch=x64 ;; esac \
	&& install -m 0755 package/bin/pi-env-linux-$arch/pi-env /usr/local/bin/pi-env \
	&& rm -rf /tmp/package /tmp/*.tgz \
	&& git config --system user.name "swarm row" \
	&& git config --system user.email "swarm-row@lasso.invalid" \
	&& git config --system --add safe.directory '*'

# The way out of a container with no network, which a machine of your own runs in
# place of the command below. Cloudflare's containers do not use it.
COPY relay/relay.mjs /usr/local/lib/swarm-lab/relay.mjs

# tini is PID 1 so that the processes a row's commands leave behind are reaped.
# Under a bare `sleep` they stayed zombies, and Vite, finding the zombie of the
# server a test run had stopped, refused to start that server again.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
