set -eu

commit=540be9dd85a55de85a0855c60cbfeefb35552bab
here=$(dirname "$0")
curl -fsSL "https://github.com/career-ops-hq/career-ops/archive/$commit.tar.gz" -o /tmp/career-ops.tar.gz
printf '%s\n' 'eb509f6ee3bb1612404fad60c1ee15b102431b4584ae9740d1155c45bb59b544  /tmp/career-ops.tar.gz' | sha256sum -c -
mkdir /opt/career-ops
tar -xzf /tmp/career-ops.tar.gz -C /opt/career-ops --strip-components=1 --no-same-owner
rm /tmp/career-ops.tar.gz
test "$(node -p "require('/opt/career-ops/package.json').version")" = 2.0.0
install -m 444 "$here/career-ops-lock.json" /opt/career-ops/package-lock.json
cd /opt/career-ops
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright node node_modules/playwright/cli.js install --with-deps --only-shell chromium
rm -rf /root/.npm /root/.cache /var/lib/apt/lists/*
chown -R root:root /opt/career-ops /opt/ms-playwright
chmod -R a+rX,go-w /opt/career-ops /opt/ms-playwright
