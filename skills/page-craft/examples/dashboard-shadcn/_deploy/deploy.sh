#!/bin/bash
set -e
mkdir -p /opt/qqbot/tools
rm -rf /opt/qqbot/tools/dashboard
cp -r /tmp/dash-dist /opt/qqbot/tools/dashboard
cd /opt/qqbot/tools
cp -f showcase.mjs showcase.mjs.bak.pre-dash-$(date +%Y%m%d-%H%M%S)
python3 /tmp/dash/patch.py
/usr/local/bin/node --check showcase.mjs && echo SYNTAX_OK
systemctl restart qqbot-showcase.service
sleep 3
systemctl is-active qqbot-showcase.service
echo '--- probes ---'
curl -s -o /dev/null -w 'dash:%{http_code}\n' http://127.0.0.1:8080/dash/
ASSET=$(ls /opt/qqbot/tools/dashboard/assets | grep -m1 '\.js$')
curl -s -o /dev/null -w "asset:%{http_code}\n" "http://127.0.0.1:8080/dash/assets/$ASSET"
