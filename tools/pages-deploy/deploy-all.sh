#!/bin/bash
# 一键部署：v11 库组件落地页 + 手写版 + 换皮肤版 + 三个 React 页面（带动效）
set -e
T=/opt/qqbot/tools
mkdir -p $T/landing $T/landing-hand $T/mantine-landing $T/mantine-docs $T/dashboard

cp -f /tmp/dep/landing-index.html      $T/landing/index.html
cp -f /tmp/dep/landing-basecoat.html   $T/landing-basecoat.html
cp -f /tmp/dep/landing-hand.html       $T/landing-hand/index.html

rm -rf $T/mantine-landing/assets $T/mantine-landing/index.html
cp -f /tmp/dep/mantine-landing/index.html $T/mantine-landing/index.html
cp -rf /tmp/dep/mantine-landing/assets $T/mantine-landing/assets

rm -rf $T/mantine-docs/assets $T/mantine-docs/index.html
cp -f /tmp/dep/mantine-docs/index.html $T/mantine-docs/index.html
cp -rf /tmp/dep/mantine-docs/assets $T/mantine-docs/assets

rm -rf $T/dashboard/assets $T/dashboard/index.html
cp -f /tmp/dep/dashboard/index.html $T/dashboard/index.html
cp -rf /tmp/dep/dashboard/assets $T/dashboard/assets

cd $T
/usr/local/bin/node --check showcase.mjs && echo SYNTAX_OK
systemctl restart qqbot-showcase.service
sleep 3
systemctl is-active qqbot-showcase.service
for u in /landing/ /landing/hand/ /landing/basecoat/ /dash/ /mantine/ /mantine-docs/; do
  printf "%s -> " "$u"
  curl -s -o /dev/null -w '%{http_code}
' "http://127.0.0.1:8080$u"
done
