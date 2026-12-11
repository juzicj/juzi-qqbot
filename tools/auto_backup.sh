#!/bin/bash
# 大肥鱼自动备份（2026-12-11 扩容）
#   state     每天一份，保留 7 份  —— 记忆/情绪/好感度等运行态
#   workspace 每天一份，保留 3 份  —— 人设 AGENTS.md + 她的全部作品
# 由 cron 每天 04:00 调用（避开 03:10 nightWork）
set -e
DST=/opt/qqbot/backup/state-daily
KEEP=7
KEEP_W=3
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p "$DST"

tar -czf "$DST/state-$STAMP.tar.gz"     -C /opt/qqbot state      2>/dev/null
tar -czf "$DST/workspace-$STAMP.tar.gz" -C /opt/qqbot workspace  2>/dev/null

# 先校验新归档能列目录，坏了立刻报警并且不删旧档
for f in "$DST/state-$STAMP.tar.gz" "$DST/workspace-$STAMP.tar.gz"; do
  if ! tar -tzf "$f" >/dev/null 2>&1; then
    echo "[$(date +%F\ %T)] FAIL 归档损坏：$f"
    exit 1
  fi
done

ls -1t "$DST"/state-*.tar.gz     2>/dev/null | tail -n +$((KEEP+1))   | xargs -r rm -f
ls -1t "$DST"/workspace-*.tar.gz 2>/dev/null | tail -n +$((KEEP_W+1)) | xargs -r rm -f

S=$(du -h "$DST/state-$STAMP.tar.gz" | cut -f1)
W=$(du -h "$DST/workspace-$STAMP.tar.gz" | cut -f1)
echo "[$(date +%F\ %T)] backup OK $STAMP | state=$S workspace=$W"
