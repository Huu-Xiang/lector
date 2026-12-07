#!/usr/bin/env bash
# Install from a checkout; paths and private keys stay in /etc/readfox-tts-fleet.env.
set -euo pipefail
ROLE=aux
CPU_PCT=
SHARD_INDEX=0
SHARD_TOTAL=1
INTERVAL=2h
PRINT_ONLY=0
SOURCE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
while (($#)); do
  case "$1" in
    --role) ROLE="${2:?}"; shift 2 ;;
    --cpu-pct) CPU_PCT="${2:?}"; shift 2 ;;
    --shard-index) SHARD_INDEX="${2:?}"; shift 2 ;;
    --shard-total) SHARD_TOTAL="${2:?}"; shift 2 ;;
    --interval) INTERVAL="${2:?}"; shift 2 ;;
    --print-only) PRINT_ONLY=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ "$ROLE" == oracle || "$ROLE" == aux ]] || { echo 'Invalid role' >&2; exit 2; }
if [[ -z "$CPU_PCT" ]]; then
  if [[ "$ROLE" == oracle ]]; then CPU_PCT=60; else CPU_PCT=35; fi
fi
for value in "$CPU_PCT" "$SHARD_INDEX" "$SHARD_TOTAL"; do
  [[ "$value" =~ ^(0|[1-9][0-9]*)$ && ${#value} -le 6 ]] || { echo 'Invalid numeric option' >&2; exit 2; }
done
((CPU_PCT >= 1 && CPU_PCT <= 100 && SHARD_TOTAL > 0 && SHARD_INDEX < SHARD_TOTAL)) || { echo 'Invalid quota or shard' >&2; exit 2; }
[[ "$INTERVAL" =~ ^[1-9][0-9]*(s|min|h|d)$ ]] || { echo 'Use an interval such as 2h or 30min' >&2; exit 2; }
CORES=$(nproc)
CPU_QUOTA=$((CORES * CPU_PCT))
if [[ -r /proc/meminfo ]]; then
  MEM_KB=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
elif ((PRINT_ONLY)); then
  MEM_KB=1048576
else
  echo 'Linux /proc/meminfo required' >&2; exit 2
fi
if [[ "$ROLE" == oracle ]]; then
  MEMORY_HIGH=$((MEM_KB / 1024 * 60 / 100))
else
  MEMORY_HIGH=$((MEM_KB / 1024 * 70 / 100))
fi
MEMORY_MAX=$((MEM_KB / 1024 * 80 / 100))
render_service() {
  cat <<EOF
[Unit]
Description=Readfox public TTS cache fleet
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/readfox-tts-fleet.env
ExecStart=/opt/readfox-tts-fleet/venv/bin/python /opt/readfox-tts-fleet/fleet_worker.py --source-root "\${SOURCE_ROOT}" --state-dir /var/lib/readfox-tts-fleet --role $ROLE --shard-index $SHARD_INDEX --shard-total $SHARD_TOTAL \$FLEET_ARGS
Nice=15
IOSchedulingClass=idle
CPUQuota=${CPU_QUOTA}%
MemoryHigh=${MEMORY_HIGH}M
MemoryMax=${MEMORY_MAX}M
TimeoutStartSec=7500
UMask=0022
EOF
}
render_timer() {
  cat <<EOF
[Unit]
Description=Refresh Readfox public TTS audio

[Timer]
OnBootSec=10min
OnUnitActiveSec=$INTERVAL
RandomizedDelaySec=180
Unit=readfox-tts-fleet.service

[Install]
WantedBy=timers.target
EOF
}
if ((PRINT_ONLY)); then
  render_service
  render_timer
  exit 0
fi
((EUID == 0)) || { echo 'Run as root, or use --print-only' >&2; exit 2; }
command -v apt-get >/dev/null || { echo 'This installer requires Debian/Ubuntu apt-get' >&2; exit 2; }
apt-get update
apt-get install -y python3-venv python3-pip ffmpeg espeak-ng openssh-client
install -d /opt/readfox-tts-fleet /var/lib/readfox-tts-fleet
python3 -m venv /opt/readfox-tts-fleet/venv
/opt/readfox-tts-fleet/venv/bin/pip install 'edge-tts>=7,<8' 'kokoro-onnx>=0.4,<0.5' 'onnxruntime>=1.20,<2'
install -m 644 "$SOURCE_ROOT/scripts/tts/manifest_builder.py" "$SOURCE_ROOT/scripts/tts/fleet_worker.py" /opt/readfox-tts-fleet/
if [[ ! -e /etc/readfox-tts-fleet.env ]]; then
  umask 077
  if [[ "$ROLE" == oracle ]]; then
    FLEET_ARGS='--local-cache-dir /srv/tts-cache'
  else
    FLEET_ARGS='--ssh-key /etc/readfox-ttsupload_ed25519'
  fi
  cat > /etc/readfox-tts-fleet.env <<EOF
SOURCE_ROOT="$SOURCE_ROOT"
FLEET_ARGS="$FLEET_ARGS"
# Add --feed-db /path/to/lector.db or --feed-json /path/to/feed.json to FLEET_ARGS.
# Use separate shard pools: add --languages en,fr,es on Kokoro nodes; --languages zh,ko on Edge nodes.
# Auxiliary nodes need a verified SSH known_hosts entry and an upload key.
# KOKORO_URL=http://127.0.0.1:<gateway-port>/v1/audio/speech
KOKORO_MODEL=/opt/readfox-tts-fleet/kokoro-v1.0.onnx
KOKORO_VOICES=/opt/readfox-tts-fleet/voices-v1.0.bin
EOF
  chmod 600 /etc/readfox-tts-fleet.env
fi
if ((MEM_KB >= 1572864)); then
  /opt/readfox-tts-fleet/venv/bin/python - <<'PYMODEL'
from pathlib import Path
import urllib.request
base = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/'
for name in ('kokoro-v1.0.onnx', 'voices-v1.0.bin'):
    target = Path('/opt/readfox-tts-fleet') / name
    if not target.is_file() or not target.stat().st_size:
        partial = target.with_suffix(target.suffix + '.part')
        urllib.request.urlretrieve(base + name, partial)
        if not partial.stat().st_size:
            raise RuntimeError('Empty model download')
        partial.replace(target)
PYMODEL
fi
render_service > /etc/systemd/system/readfox-tts-fleet.service
render_timer > /etc/systemd/system/readfox-tts-fleet.timer
systemctl daemon-reload
systemctl enable --now readfox-tts-fleet.timer
printf '%s\n' 'Installed. Configure /etc/readfox-tts-fleet.env, SSH trust and model files before the first run (10 min).'
