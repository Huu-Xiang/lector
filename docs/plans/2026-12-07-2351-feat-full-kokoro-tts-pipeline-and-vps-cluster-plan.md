---
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
title: "Full-Library & Discover Kokoro TTS Pipeline (48kbps Colab L4 Delta + 2h Multi-VPS Auto-Converter)"
type: feat
date: 2026-12-07
status: active
---

# Full-Library & Discover Kokoro TTS Pipeline

## Goal Capsule

- **Objective**: Convert 100% of Readfox's built-in books (EN 200, FR 150, ES 60) and Discover articles (`en`, `fr`, `es`, `zh`) into cached neural MP3 audio on `oracle-a1`, using (1) a 48 kbps mono Colab L4 delta batch script to clear the ~1.9M-sentence backlog once, and (2) an automated 2-hour multi-VPS converter fleet with strict CPU/RAM guardrails (`oracle-a1` <= 60% CPU, other eligible VPSs <= 35% CPU) to keep all new articles and books converted continuously.
- **In Scope**:
  - Delta manifest generator (`scripts/tts-delta-manifest.py`) that scans all built-in library books (`languages/{en,fr,es,zh}/content/library`) + live Discover `reading_feed` articles, diffs against existing `/srv/tts-cache` on `oracle-a1`, and outputs missing `(voice, sha256, text)` manifests (skipping already-cached Kokoro MP3s).
  - Upgraded Colab L4 batch notebook (`scripts/readfox-kokoro-colab-delta.ipynb`) encoding new MP3s at **48 kbps mono** (`-b:a 48k -ac 1`) to fit all 410 books + Discover articles inside `oracle-a1`'s free 200 GB boot volume ($0 storage cost), with Google Drive checkpointing and restricted SSH tar streaming to `oracle-a1`.
  - Automated 2-hour distributed TTS converter (`scripts/tts-fleet-worker.py` + `scripts/tts-fleet-install.sh`):
    - **Routing**: `zh` (and `ko`) → Edge Neural; `en`, `fr`, `es` → Kokoro-82M (`48 kbps mono`).
    - **Hardware Guardrails**: Hard systemd `CPUQuota` (`oracle-a1`: 60% of host CPU; other VPS nodes: 35% of host CPU), `Nice=15`, `IOSchedulingClass=idle`, load-average backoff, and automatic **>= 1.5 GB available RAM gate** before enabling Kokoro (1 GB VPS nodes automatically handle Edge-only `zh` work and never run Kokoro to prevent OOM).
    - **Sharding & Idempotency**: Deterministic shard claiming (`--shard-index / --shard-total`) and cache-presence check against `oracle-a1` so multiple VPSs never duplicate work.
    - **Unit tests**: Full Python unittest coverage for manifest diffing, routing (`zh`→Edge, `en`/`fr`/`es`→Kokoro), RAM-gate fallback, and shard partitioning.
- **Out of Scope**:
  - Re-encoding existing 64 kbps Kokoro MP3s already cached on `oracle-a1`.
  - Converting Korean (`ko`, 16 books already 100% cached via Edge Neural; Kokoro-82M does not support Korean).
  - Background pre-warming of private user-uploaded books (kept on-demand 0.5s Edge + cache).

## Summary

分两阶段实现全库书本（英 200 / 法 150 / 西 60 / 中 23）与 Discover 滚动文章的 100% 神经语音覆盖：第一阶段提供增量清单生成器和 48 kbps 单声道 Colab L4 脚本，只补跑 Oracle 上缺失的句子并流式回传；第二阶段提供每 2 小时自动巡检的多 VPS 温和转换脚本与一键部署工具（中文走 Edge、英/法/西走 Kokoro，Oracle 硬限 60% CPU、其他可用内存 ≥ 1.5 GB 的 VPS 硬限 35% CPU，1 GB 小鸡自动降级只跑 Edge 防 OOM）。
