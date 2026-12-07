"""Bounded fleet converter. Run --help for inputs and deployment options.

KOKORO_URL is the Oracle gateway /v1/audio/speech URL (or its base URL),
accepting canonical voices such as en:female.
Auxiliary CPU nodes need KOKORO_MODEL and KOKORO_VOICES local file paths.
Only public reading_feed rows and built-in books are scanned with --source-root.
Use --existing-paths from Oracle when initializing another node; per-node receipt
journals prevent uploads repeating on later runs. Keep shard assignments stable.
Use separate homogeneous shard pools: --languages en,fr,es on Kokoro nodes and
--languages zh,ko on Edge nodes. An edge-only node cannot own a Kokoro shard.
"""

import argparse
import asyncio
from contextlib import contextmanager
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import wave

try:
    from .manifest_builder import (KOKORO_VOICES, EDGE_VOICES, validate_entry, build_manifests)
except ImportError:
    from manifest_builder import (KOKORO_VOICES, EDGE_VOICES, validate_entry, build_manifests)

MIN_KOKORO_MIB = 1536


def available_memory_mib(meminfo='/proc/meminfo'):
    try:
        for line in Path(meminfo).read_text().splitlines():
            if line.startswith('MemAvailable:'):
                return int(line.split()[1]) / 1024
    except (OSError, ValueError):
        pass
    # Unknown available memory fails closed, including on macOS.
    return 0


def effective_mode(mode, available=None):
    memory = available_memory_mib() if available is None else available
    return 'edge-only' if memory < MIN_KOKORO_MIB else mode


def route(lang):
    if lang in ('zh', 'ko'):
        return 'edge'
    if lang in ('en', 'fr', 'es'):
        return 'kokoro'
    raise ValueError(f'Unsupported language: {lang}')


def in_shard(key, index, total):
    if total < 1 or not 0 <= index < total:
        raise ValueError('Require 0 <= shard-index < shard-total')
    return int(key[:8], 16) % total == index


def load_ratio():
    try:
        return os.getloadavg()[0] / max(1, os.cpu_count() or 1)
    except (AttributeError, OSError):
        return 0


def wait_for_capacity(deadline, maximum):
    while time.monotonic() < deadline:
        if load_ratio() <= maximum:
            return True
        time.sleep(min(15, max(0, deadline - time.monotonic())))
    return False


def iter_manifest(path):
    opener = gzip.open if str(path).endswith('.gz') else open
    with opener(path, 'rt', encoding='utf-8') as handle:
        for number, line in enumerate(handle, 1):
            if line.strip():
                try:
                    yield validate_entry(json.loads(line))
                except (KeyError, ValueError, TypeError) as exc:
                    raise ValueError(f'{path}:{number}: invalid manifest: {exc}') from exc


def encode_mp3(source, output):
    subprocess.run(['ffmpeg', '-nostdin', '-y', '-loglevel', 'error', '-i', str(source),
                    '-codec:a', 'libmp3lame', '-b:a', '48k', '-ac', '1', str(output)],
                   stdin=subprocess.DEVNULL, check=True, timeout=180)
    if not output.is_file() or not output.stat().st_size:
        raise RuntimeError('ffmpeg produced no audio')


class Synthesizer:
    def __init__(self, kokoro_url=None):
        self.url = kokoro_url
        self.kokoro = None

    def synthesize(self, entry, output):
        lang, voice, text = entry['lang'], entry['voice'], entry['text']
        with tempfile.TemporaryDirectory() as work:
            work = Path(work)
            source = work / 'source.wav'
            if route(lang) == 'edge':
                import edge_tts
                source = work / 'source.mp3'
                asyncio.run(edge_tts.Communicate(text, EDGE_VOICES[voice]).save(str(source)))
            elif effective_mode('all') == 'edge-only':
                raise MemoryError('Available RAM fell below 1536 MiB; Kokoro refused')
            elif self.url:
                source = work / 'source.mp3'
                url = self.url.rstrip('/')
                if not url.endswith('/audio/speech'):
                    url += '/audio/speech' if url.endswith('/v1') else '/v1/audio/speech'
                payload = dict(model='kokoro', voice=voice, input=text, speed=1.0, response_format='mp3')
                request = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
                with urllib.request.urlopen(request, timeout=120) as response, source.open('wb') as handle:
                    shutil.copyfileobj(response, handle)
            else:
                if self.kokoro is None:
                    from kokoro_onnx import Kokoro
                    import onnxruntime as ort
                    options = ort.SessionOptions()
                    options.intra_op_num_threads = 1
                    options.inter_op_num_threads = 1
                    session = ort.InferenceSession(os.environ['KOKORO_MODEL'], sess_options=options,
                                                   providers=['CPUExecutionProvider'])
                    self.kokoro = Kokoro.from_session(session, os.environ['KOKORO_VOICES'])
                model_voice, model_lang = KOKORO_VOICES[voice]
                samples, rate = self.kokoro.create(text, voice=model_voice, speed=1.0, lang=model_lang)
                import numpy as np
                if rate != 24000 or len(samples) == 0 or not np.isfinite(samples).all():
                    raise ValueError('Invalid Kokoro waveform')
                pcm = (np.clip(samples, -1, 1) * 32767).astype('<i2')
                with wave.open(str(source), 'wb') as handle:
                    handle.setnchannels(1)
                    handle.setsampwidth(2)
                    handle.setframerate(rate)
                    handle.writeframes(pcm.tobytes())
            encode_mp3(source, output)


def upload_tar(archive, ssh_key, ssh_target, retries=3):
    command = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=yes',
               '-i', str(ssh_key), ssh_target, 'upload-tar']
    for attempt in range(retries):
        try:
            with archive.open('rb') as handle:
                result = subprocess.run(command, stdin=handle, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        timeout=300, check=True)
            if 'OK_UPLOADED' not in result.stdout.decode().splitlines():
                raise RuntimeError('Upload lacked OK_UPLOADED acknowledgement')
            return
        except (subprocess.SubprocessError, OSError, RuntimeError):
            if attempt + 1 == retries:
                raise
            time.sleep(2 ** attempt)


def publish_batch(entries, work, args):
    if args.local_cache_dir:
        for entry in entries:
            destination = args.local_cache_dir / entry['rel_path']
            destination.parent.mkdir(parents=True, exist_ok=True)
            # Copy on the destination filesystem before the atomic rename.
            fd, temp = tempfile.mkstemp(prefix='.tts-', dir=destination.parent)
            try:
                with os.fdopen(fd, 'wb') as handle, (work / entry['rel_path']).open('rb') as source:
                    shutil.copyfileobj(source, handle)
                    handle.flush()
                    os.fsync(handle.fileno())
                os.chmod(temp, 0o644)
                os.replace(temp, destination)
            finally:
                Path(temp).unlink(missing_ok=True)
    else:
        archive = work / 'batch.tar'
        with tarfile.open(archive, 'w') as tar:
            for entry in entries:
                tar.add(work / entry['rel_path'], arcname=entry['rel_path'], recursive=False)
        upload_tar(archive, args.ssh_key, args.ssh_target)


def cached(path):
    return path.is_file() and path.stat().st_size > 0


@contextmanager
def run_lock(state_dir):
    import fcntl
    state_dir.mkdir(parents=True, exist_ok=True)
    with (state_dir / 'worker.lock').open('a') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def run(args):
    mode = effective_mode(args.mode)
    maximum = args.max_load_ratio if args.max_load_ratio is not None else (1.2 if args.role == 'oracle' else 0.85)
    stats = dict(mode=mode, selected=0, completed=0, skipped=0, errors=0)
    receipts = args.state_dir / 'uploaded.txt'
    existing = set(receipts.read_text().splitlines()) if receipts.exists() else set()
    if args.existing_paths:
        existing.update(line.strip().removeprefix('./') for line in args.existing_paths.read_text().splitlines())
    if args.source_root:
        if args.dry_run:
            raise ValueError('--dry-run requires prebuilt --manifest inputs, not --source-root')
        directory = args.state_dir / 'manifests'
        build_manifests(args.source_root, directory, args.existing_paths, args.feed_db, args.feed_json)
        args.manifest.extend(directory / f'delta-{lang}.jsonl.gz' for lang in ('en', 'fr', 'es', 'zh'))
    if not args.manifest:
        raise ValueError('Specify --manifest or --source-root')
    deadline = time.monotonic() + args.duration_seconds
    synth = Synthesizer(args.kokoro_url)
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        batch = []

        def flush():
            if not batch:
                return
            publish_batch(batch, work, args)
            if not args.local_cache_dir:
                with receipts.open('a') as journal:
                    for entry in batch:
                        journal.write(entry['rel_path'] + '\n')
                    journal.flush()
                    os.fsync(journal.fileno())
            stats['completed'] += len(batch)
            for entry in batch:
                (work / entry['rel_path']).unlink()
            batch.clear()

        for manifest in args.manifest:
            for entry in iter_manifest(manifest):
                if not args.dry_run and time.monotonic() >= deadline:
                    break
                rel = entry['rel_path']
                if (entry['lang'] not in args.languages
                        or not in_shard(entry['key'], args.shard_index, args.shard_total)
                        or rel in existing
                        or (args.local_cache_dir and cached(args.local_cache_dir / rel))
                        or (mode == 'edge-only' and route(entry['lang']) != 'edge')):
                    stats['skipped'] += 1
                    continue
                stats['selected'] += 1
                if args.dry_run:
                    existing.add(rel)
                    continue
                if not wait_for_capacity(deadline, maximum):
                    break
                if effective_mode(mode) == 'edge-only':
                    mode = stats['mode'] = 'edge-only'
                    synth.kokoro = None
                    if route(entry['lang']) != 'edge':
                        stats['skipped'] += 1
                        continue
                target = work / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                try:
                    synth.synthesize(entry, target)
                except Exception as exc:
                    stats['errors'] += 1
                    print(f"Failed {entry['key']}: {type(exc).__name__}: {exc}", file=sys.stderr)
                    continue
                existing.add(rel)
                batch.append(entry)
                if len(batch) >= args.batch_size:
                    flush()
        flush()
    print(json.dumps(stats))
    return 1 if stats['errors'] else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=Path, action='append', default=[])
    parser.add_argument('--source-root', type=Path)
    feed = parser.add_mutually_exclusive_group()
    feed.add_argument('--feed-db', type=Path)
    feed.add_argument('--feed-json', type=Path)
    parser.add_argument('--existing-paths', type=Path)
    parser.add_argument('--state-dir', type=Path, default=Path('/var/lib/readfox-tts-fleet'))
    parser.add_argument('--local-cache-dir', type=Path)
    parser.add_argument('--ssh-key', type=Path, default=os.environ.get('TTS_SSH_KEY'))
    parser.add_argument('--ssh-target', default='ttsupload@129.153.165.228')
    parser.add_argument('--kokoro-url', default=os.environ.get('KOKORO_URL'))
    parser.add_argument('--role', choices=['oracle', 'aux'], default='aux')
    parser.add_argument('--languages', type=lambda value: value.split(','), default=['en', 'fr', 'es', 'zh', 'ko'])
    parser.add_argument('--mode', choices=['all', 'edge-only'], default='all')
    parser.add_argument('--shard-index', type=int, default=0)
    parser.add_argument('--shard-total', type=int, default=1)
    parser.add_argument('--max-load-ratio', type=float)
    parser.add_argument('--duration-seconds', type=float, default=7200)
    parser.add_argument('--batch-size', type=int, default=100)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    if not args.languages or any(lang not in ('en', 'fr', 'es', 'zh', 'ko') for lang in args.languages):
        parser.error('Unsupported --languages list')
    in_shard('00000000', args.shard_index, args.shard_total)
    if args.batch_size < 1 or args.duration_seconds <= 0 or (args.max_load_ratio is not None and args.max_load_ratio <= 0):
        parser.error('Batch size, duration and load ratio must be positive')
    if not args.dry_run and not args.local_cache_dir and not args.ssh_key:
        parser.error('Remote uploads require --ssh-key or TTS_SSH_KEY')
    if args.dry_run:
        return run(args)
    with run_lock(args.state_dir):
        return run(args)


if __name__ == '__main__':
    sys.exit(main())
