#!/bin/sh
# Стоит на месте /usr/bin/chromium. Браузер в среде один — тот, что человек видит на «Экране Noos AI»; второй рядом с ним
# доводил среду до потолка памяти, и ядро убивало её вместе с задачей. Настоящий запуск — /usr/local/lib/aiportal/chromium.
case "$*" in --version|--product-version|--help) exec /usr/local/lib/aiportal/chromium "$@" ;; esac
cat >&2 <<'T'
A second Chromium cannot be started here: one is already running, use it over CDP at http://127.0.0.1:9222
  const { chromium } = require('/usr/local/lib/node_modules/@playwright/mcp/node_modules/playwright-core');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });  // page.screenshot(), page.pdf() work
  // when done: await page.close(); await browser.close();  (this only disconnects)
T
exit 1
