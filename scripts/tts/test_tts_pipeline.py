import argparse
from contextlib import closing, redirect_stdout
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import shutil
import wave
import subprocess
import sys
import types
import tarfile
import tempfile
import unittest
from unittest.mock import patch, Mock

from scripts.tts import manifest_builder as mb
from scripts.tts import fleet_worker as fw

HERE = Path(__file__).resolve().parent


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def entry(self, lang='en', gender='female', text='Hello world.'):
        return mb.cache_entry(f'{lang}:{gender}', lang, text)

    def manifest(self, entries):
        path = self.root / 'manifest.jsonl.gz'
        with gzip.open(path, 'wt', encoding='utf-8') as handle:
            for entry in entries:
                handle.write(json.dumps(entry, ensure_ascii=False) + '\n')
        return path

    def args(self, entries, **overrides):
        values = dict(manifest=[self.manifest(entries)], state_dir=self.root / 'state',
                      local_cache_dir=self.root / 'cache', existing_paths=None,
                      source_root=None, feed_db=None, feed_json=None, mode='all',
                      role='aux', languages=['en', 'fr', 'es', 'zh', 'ko'], max_load_ratio=None, duration_seconds=10,
                      batch_size=2, kokoro_url=None, ssh_key=self.root / 'key',
                      ssh_target='ttsupload@129.153.165.228', shard_index=0,
                      shard_total=1, dry_run=False)
        values.update(overrides)
        values['state_dir'].mkdir(exist_ok=True)
        return argparse.Namespace(**values)

    def test_cache_parity_all_voices(self):
        for voice in mb.KOKORO_VOICES | mb.EDGE_VOICES:
            lang = voice.split(':')[0]
            text = 'Été 中文.  Exact spacing!'
            entry = mb.cache_entry(voice, lang, text)
            key = hashlib.sha256((voice + '|1.00|' + text).encode('utf-8')).hexdigest()
            self.assertEqual(entry['key'], key)
            self.assertEqual(entry['rel_path'], f"{voice.replace(':', '_')}/{key[:2]}/{key}.mp3")
            self.assertEqual(mb.validate_entry(entry), entry)
        self.assertNotEqual(self.entry()['key'], self.entry(gender='male')['key'])
        self.assertNotEqual(self.entry()['key'], self.entry(text='Hello world. ')['key'])

    def test_invalid_entries_rejected(self):
        for changes in ({'rel_path': '../../escape.mp3'}, {'key': '0' * 64},
                        {'lang': 'fr'}, {'voice': 'en:other'}, {'text': ''}, {'text': 'x' * 1001}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                mb.validate_entry(self.entry() | changes)

    def test_extract_markdown_and_headings(self):
        markdown = '# 1. The Book\r\n## The Book\r\n\r\n![alt](img.png)\n\n> **Hello** [world](https://a). _Good_ day!\n\n---\n\n- snake_case and `code`.\n\n# Next ###\n\n***'
        self.assertEqual(mb.extract_sentences(markdown, 'en'),
                         ['1. The Book', 'Hello world.', 'Good day!', 'snake_case and code.', 'Next'])
        self.assertEqual(mb.extract_sentences('# Book\n## 1. The Book', 'en'), ['1. The Book'])
        self.assertEqual(mb.extract_sentences('# Same\ntext\n# Same', 'en'), ['Same', 'text', 'Same'])

    def test_sentence_boundary_parity(self):
        self.assertEqual(mb.extract_sentences('M. Dupont est là. Vraiment?', 'fr'), ['M.', 'Dupont est là.', 'Vraiment?'])
        self.assertEqual(mb.extract_sentences('Hola.Sigue! Sí. ¿Bien?', 'es'), ['Hola.Sigue!', 'Sí.', '¿Bien?'])
        self.assertEqual(mb.extract_sentences('「你好。」她说。真的！？我不信。', 'zh'), ['「你好。」', '她说。', '真的！？', '我不信。'])
        self.assertEqual(mb.extract_sentences('中文．后文？“好！”余文', 'zh'), ['中文．', '后文？', '“好！”', '余文'])
        self.assertEqual(mb.extract_sentences('😀\n\n!!!\n\n' + '*' * 1200, 'en'), [])
        self.assertEqual(mb.extract_sentences('', 'en'), [])
        stats = dict(oversized=0)
        self.assertEqual(mb.extract_sentences('a' * 1001 + '. End.', 'en', stats), ['End.'])
        self.assertEqual(stats['oversized'], 1)
        self.assertEqual(mb.extract_sentences('a' * 1000, 'en'), ['a' * 1000])

    def test_delta_global_dedup_and_both_genders(self):
        library = self.root / 'languages/en/content/library/book'
        library.mkdir(parents=True)
        (library / 'one.md').write_text('Hello world. Hello world. New text.')
        (library / 'two.md').write_text('Hello world.')
        (library / 'manifest.json').write_text('ignore me')
        feed = self.root / 'feed.json'
        feed.write_text(json.dumps([dict(language='en', text='Hello world.'), dict(language='zh', text='你好。'), dict(language='de', text='ignored')]))
        existing = self.root / 'existing.txt'
        existing.write_text('./' + self.entry()['rel_path'] + '\n')
        stats = mb.build_manifests(self.root, self.root / 'out', existing, feed_json=feed)
        entries = list(fw.iter_manifest(self.root / 'out/delta-en.jsonl.gz'))
        self.assertEqual(stats['en'], dict(sources=3, sentences=5, unique=4, existing=1, missing=3, oversized=0))
        self.assertEqual(len(entries), 3)
        self.assertEqual(len({(e['voice'], e['key']) for e in entries}), 3)
        self.assertEqual(stats['zh']['missing'], 2)
        self.assertEqual(stats['fr']['missing'], 0)
        self.assertEqual(json.loads((self.root / 'out/summary.json').read_text()), stats)
        self.assertEqual(mb.build_manifests(self.root, self.root / 'out', existing, feed_json=feed), stats)

    def test_feed_sqlite_readonly_and_no_create(self):
        db_path = self.root / 'feed.db'
        with closing(sqlite3.connect(db_path)) as db:
            db.execute('CREATE TABLE reading_feed (id TEXT, language TEXT, text TEXT)')
            db.execute('INSERT INTO reading_feed VALUES (?, ?, ?)', ('1', 'fr', 'Bonjour!'))
            db.commit()
        self.assertEqual(list(mb.iter_sources(self.root, feed_db=db_path)), [('fr', 'Bonjour!')])
        missing = self.root / 'missing.db'
        with self.assertRaises(sqlite3.OperationalError):
            list(mb.iter_sources(self.root, feed_db=missing))
        self.assertFalse(missing.exists())

    def test_voice_mapping_and_routing(self):
        self.assertEqual(mb.KOKORO_VOICES, {'en:female': ('af_heart', 'en-us'), 'en:male': ('am_michael', 'en-us'), 'fr:female': ('ff_siwis', 'fr-fr'), 'fr:male': ('ff_siwis', 'fr-fr'), 'es:female': ('ef_dora', 'es'), 'es:male': ('em_alex', 'es')})
        self.assertEqual(mb.EDGE_VOICES, {'zh:female': 'zh-CN-XiaoxiaoNeural', 'zh:male': 'zh-CN-YunxiNeural', 'ko:female': 'ko-KR-SunHiNeural', 'ko:male': 'ko-KR-InJoonNeural'})
        for lang in ('zh', 'ko'):
            self.assertEqual(fw.route(lang), 'edge')
        for lang in ('en', 'fr', 'es'):
            self.assertEqual(fw.route(lang), 'kokoro')
        with self.assertRaises(ValueError):
            fw.route('de')

    def test_gateway_http_uses_canonical_voice(self):
        entry = self.entry('fr')
        response = Mock()
        response.__enter__ = Mock(return_value=io.BytesIO(b'wav'))
        response.__exit__ = Mock(return_value=False)
        with patch.object(fw, 'available_memory_mib', return_value=4096), patch.object(fw.urllib.request, 'urlopen', return_value=response) as request, patch.object(fw, 'encode_mp3'):
            fw.Synthesizer('http://127.0.0.1:8880').synthesize(entry, self.root / 'out.mp3')
        call = request.call_args.args[0]
        self.assertEqual(call.full_url, 'http://127.0.0.1:8880/v1/audio/speech')
        payload = json.loads(call.data)
        self.assertEqual(payload['voice'], 'fr:female')
        self.assertEqual(payload['input'], entry['text'])
        self.assertEqual(payload['speed'], 1.0)

    def test_memory_gate_boundaries_and_safe_fallback(self):
        info = self.root / 'meminfo'
        for kib, mode in ((1536 * 1024 - 1, 'edge-only'), (1536 * 1024, 'all'), (2048 * 1024, 'all')):
            info.write_text(f'MemTotal: 99999999 kB\nMemAvailable: {kib} kB\n')
            self.assertEqual(fw.effective_mode('all', fw.available_memory_mib(info)), mode)
        self.assertEqual(fw.effective_mode('edge-only', 4096), 'edge-only')
        info.write_text('MemAvailable: invalid kB\n')
        self.assertEqual(fw.available_memory_mib(info), 0)
        self.assertEqual(fw.available_memory_mib(self.root / 'absent'), 0)
        info.write_text('MemFree: 999999999 kB\n')
        self.assertEqual(fw.available_memory_mib(info), 0)

    def test_shards_disjoint_complete(self):
        keys = [hashlib.sha256(str(i).encode()).hexdigest() for i in range(500)]
        partitions = [{key for key in keys if fw.in_shard(key, index, 7)} for index in range(7)]
        self.assertEqual(set.union(*partitions), set(keys))
        self.assertEqual(sum(map(len, partitions)), len(keys))
        for index, total in ((0, 0), (-1, 3), (3, 3)):
            with self.assertRaises(ValueError):
                fw.in_shard(keys[0], index, total)

    def test_load_backoff_and_deadline(self):
        with patch.object(fw, 'load_ratio', side_effect=[1, 0.5]), patch.object(fw.time, 'sleep') as sleep:
            self.assertTrue(fw.wait_for_capacity(fw.time.monotonic() + 30, 0.85))
            sleep.assert_called_once()
        self.assertFalse(fw.wait_for_capacity(fw.time.monotonic() - 1, 0.85))
        with patch.object(fw.os, 'getloadavg', return_value=(2.4, 0, 0)), patch.object(fw.os, 'cpu_count', return_value=2):
            self.assertEqual(fw.load_ratio(), 1.2)

    def test_ffmpeg_flags_and_closed_stdin(self):
        out = self.root / 'out.mp3'
        def execute(command, **kwargs):
            out.write_bytes(b'mp3')
            self.assertIn('-nostdin', command)
            self.assertEqual(command[command.index('-b:a') + 1], '48k')
            self.assertEqual(command[command.index('-ac') + 1], '1')
            self.assertIs(kwargs['stdin'], subprocess.DEVNULL)
            self.assertTrue(kwargs['check'])
        with patch.object(fw.subprocess, 'run', side_effect=execute):
            fw.encode_mp3(self.root / 'input.wav', out)
        out.unlink()
        with patch.object(fw.subprocess, 'run'), self.assertRaises(RuntimeError):
            fw.encode_mp3(self.root / 'input.wav', out)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'ffmpeg/ffprobe unavailable')
    def test_real_mp3_is_48kbps_mono(self):
        source, target = self.root / 'audio.wav', self.root / 'audio.mp3'
        with wave.open(str(source), 'wb') as audio:
            audio.setnchannels(2)
            audio.setsampwidth(2)
            audio.setframerate(24000)
            audio.writeframes(b'\0' * 24000 * 2 * 2)
        fw.encode_mp3(source, target)
        probe = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(target)], stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True)
        stream = json.loads(probe.stdout)['streams'][0]
        self.assertEqual(stream['codec_name'], 'mp3')
        self.assertEqual(stream['channels'], 1)
        self.assertEqual(int(stream['bit_rate']), 48000)

    def test_upload_retry_and_strict_ack(self):
        archive = self.root / 'batch.tar'
        archive.write_bytes(b'tar')
        success = Mock(stdout=b'OK_UPLOADED\n')
        with patch.object(fw.subprocess, 'run', side_effect=[subprocess.TimeoutExpired('ssh', 1), success]) as run, patch.object(fw.time, 'sleep'):
            fw.upload_tar(archive, 'key', 'target')
            self.assertEqual(run.call_count, 2)
            self.assertEqual(run.call_args.args[0][-1], 'upload-tar')
        with patch.object(fw.subprocess, 'run', return_value=Mock(stdout=b'NOT_OK_UPLOADED\n')), patch.object(fw.time, 'sleep'), self.assertRaises(RuntimeError):
            fw.upload_tar(archive, 'key', 'target')

    def fake_synthesize(self, entry, target):
        target.write_bytes(b'encoded-mp3')

    def test_worker_local_atomic_idempotency(self):
        entry = self.entry()
        args = self.args([entry, entry, self.entry('zh', text='你好。')])
        with patch.object(fw, 'available_memory_mib', return_value=4096), patch.object(fw, 'wait_for_capacity', return_value=True), patch.object(fw.Synthesizer, 'synthesize', side_effect=self.fake_synthesize) as synth, redirect_stdout(io.StringIO()):
            self.assertEqual(fw.run(args), 0)
            self.assertEqual(synth.call_count, 2)
            self.assertEqual((args.local_cache_dir / entry['rel_path']).read_bytes(), b'encoded-mp3')
            self.assertEqual(fw.run(args), 0)
            self.assertEqual(synth.call_count, 2)
        self.assertFalse(list(args.local_cache_dir.rglob('.tts-*')))

    def test_ram_gate_dry_run_does_not_load_models_or_network(self):
        args = self.args([self.entry(), self.entry('zh', text='你好。'), self.entry('ko', text='안녕하세요.')], dry_run=True)
        with patch.object(fw, 'available_memory_mib', return_value=1024), patch.object(fw.Synthesizer, 'synthesize') as synth, patch.object(fw.subprocess, 'run') as network, redirect_stdout(io.StringIO()) as output:
            self.assertEqual(fw.run(args), 0)
            self.assertEqual(json.loads(output.getvalue())['selected'], 2)
            synth.assert_not_called()
            network.assert_not_called()
        with patch.object(fw, 'available_memory_mib', return_value=1024), self.assertRaises(MemoryError):
            fw.Synthesizer().synthesize(self.entry(), self.root / 'out.mp3')

    def test_failed_synthesis_never_checkpointed(self):
        args = self.args([self.entry()])
        with patch.object(fw, 'available_memory_mib', return_value=4096), patch.object(fw, 'wait_for_capacity', return_value=True), patch.object(fw.Synthesizer, 'synthesize', side_effect=RuntimeError('failed')), patch.object(sys, 'stderr', io.StringIO()), redirect_stdout(io.StringIO()):
            self.assertEqual(fw.run(args), 1)
        self.assertFalse((args.state_dir / 'uploaded.txt').exists())
        self.assertFalse((args.local_cache_dir / self.entry()['rel_path']).exists())

    def test_remote_receipt_only_after_ack(self):
        entry = self.entry()
        args = self.args([entry], local_cache_dir=None)
        with patch.object(fw, 'available_memory_mib', return_value=4096), patch.object(fw, 'wait_for_capacity', return_value=True), patch.object(fw.Synthesizer, 'synthesize', side_effect=self.fake_synthesize), patch.object(fw, 'upload_tar', side_effect=RuntimeError('no ack')), redirect_stdout(io.StringIO()), self.assertRaises(RuntimeError):
            fw.run(args)
        self.assertFalse((args.state_dir / 'uploaded.txt').exists())
        def upload(archive, *_):
            with tarfile.open(archive) as tar:
                self.assertEqual(tar.getnames(), [entry['rel_path']])
        with patch.object(fw, 'available_memory_mib', return_value=4096), patch.object(fw, 'wait_for_capacity', return_value=True), patch.object(fw.Synthesizer, 'synthesize', side_effect=self.fake_synthesize) as synth, patch.object(fw, 'upload_tar', side_effect=upload), redirect_stdout(io.StringIO()):
            self.assertEqual(fw.run(args), 0)
            self.assertEqual((args.state_dir / 'uploaded.txt').read_text(), entry['rel_path'] + '\n')
            self.assertEqual(fw.run(args), 0)
            self.assertEqual(synth.call_count, 1)

    def test_ram_drop_and_language_pool(self):
        entries = [self.entry(), self.entry('zh', text='你好。')]
        args = self.args(entries)
        with patch.object(fw, 'available_memory_mib', side_effect=[4096, 1024, 1024]), patch.object(fw, 'wait_for_capacity', return_value=True), patch.object(fw.Synthesizer, 'synthesize', side_effect=self.fake_synthesize) as synth, redirect_stdout(io.StringIO()):
            self.assertEqual(fw.run(args), 0)
            self.assertEqual(synth.call_count, 1)
            self.assertEqual(synth.call_args.args[0]['lang'], 'zh')
        args = self.args(entries, dry_run=True, languages=['en', 'fr', 'es'])
        with patch.object(fw, 'available_memory_mib', return_value=4096), redirect_stdout(io.StringIO()) as output:
            fw.run(args)
        self.assertEqual(json.loads(output.getvalue())['selected'], 1)

    def test_local_publish_failure_preserves_existing_audio(self):
        entry = self.entry()
        args = self.args([entry])
        work = self.root / 'work'
        source = work / entry['rel_path']
        source.parent.mkdir(parents=True)
        source.write_bytes(b'new')
        destination = args.local_cache_dir / entry['rel_path']
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b'old')
        with patch.object(fw.shutil, 'copyfileobj', side_effect=OSError('disk full')), self.assertRaises(OSError):
            fw.publish_batch([entry], work, args)
        self.assertEqual(destination.read_bytes(), b'old')
        self.assertFalse(list(destination.parent.glob('.tts-*')))

    def test_edge_and_cpu_synthesizer_routes(self):
        edge = types.ModuleType('edge_tts')
        async def save(path):
            Path(path).write_bytes(b'edge-mp3')
        edge.Communicate = Mock(return_value=types.SimpleNamespace(save=save))
        with patch.dict(sys.modules, {'edge_tts': edge}), patch.object(fw, 'encode_mp3'):
            fw.Synthesizer().synthesize(self.entry('ko', 'male', '안녕하세요.'), self.root / 'out.mp3')
        edge.Communicate.assert_called_once_with('안녕하세요.', 'ko-KR-InJoonNeural')
        kokoro = types.ModuleType('kokoro_onnx')
        model = Mock()
        model.create.return_value = ([0.1], 24000)
        kokoro.Kokoro = Mock()
        kokoro.Kokoro.from_session.return_value = model
        ort = types.ModuleType('onnxruntime')
        ort.SessionOptions = Mock()
        ort.InferenceSession = Mock()
        numpy = types.ModuleType('numpy')
        numpy.isfinite = Mock(return_value=Mock(all=Mock(return_value=False)))
        env = {'KOKORO_MODEL': 'model.onnx', 'KOKORO_VOICES': 'voices.bin'}
        with patch.dict(sys.modules, {'kokoro_onnx': kokoro, 'onnxruntime': ort, 'numpy': numpy}), patch.dict(os.environ, env), patch.object(fw, 'available_memory_mib', return_value=4096), patch.object(fw, 'encode_mp3') as encode, self.assertRaises(ValueError):
            fw.Synthesizer().synthesize(self.entry('es', 'male'), self.root / 'out.mp3')
        model.create.assert_called_once_with('Hello world.', voice='em_alex', speed=1.0, lang='es')
        self.assertEqual(ort.InferenceSession.call_args.kwargs['providers'], ['CPUExecutionProvider'])
        encode.assert_not_called()

    def test_embedded_notebook_runner_checkpoints_and_retries(self):
        notebook = json.loads((HERE / 'readfox-kokoro-colab-delta.ipynb').read_text())
        import ast
        tree = ast.parse(''.join(notebook['cells'][-1]['source']))
        code = next(node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str) and 'def chunk_id' in node.value)
        module = types.ModuleType('notebook_runner')
        exec(compile(code, '<runner>', 'exec'), module.__dict__)
        entry = self.entry()
        self.assertEqual(module.validate(entry), entry)
        with self.assertRaises(ValueError):
            module.validate(entry | {'rel_path': '../escape.mp3'})
        batches = list(module.chunks(self.manifest([entry] * 2001)))
        self.assertEqual(list(map(len, batches)), [2000, 1])
        self.assertNotEqual(module.chunk_id([entry]), module.chunk_id([self.entry(text='Changed.')]))
        manifest = self.manifest([entry])
        checkpoint = self.root / 'done_chunks.txt'
        pool = Mock()
        def synthesize_tasks(function, tasks, **kwargs):
            paths = []
            for item, root, model_dir in tasks:
                output = Path(root) / item['rel_path']
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(b'mp3')
                paths.append(item['rel_path'])
            return paths
        pool.map.side_effect = synthesize_tasks
        executor = Mock()
        executor.__enter__ = Mock(return_value=pool)
        executor.__exit__ = Mock(return_value=False)
        config = dict(drive_dir=str(self.root), manifests=[str(manifest)], model_dir='', ssh=['ssh'])
        with patch.object(module.concurrent.futures, 'ProcessPoolExecutor', return_value=executor), patch.object(module, 'upload') as upload, redirect_stdout(io.StringIO()):
            module.main(config)
            self.assertEqual(checkpoint.read_text().splitlines(), [module.chunk_id([entry])])
            module.main(config)
            self.assertEqual(pool.map.call_count, 1)
            self.assertEqual(upload.call_count, 1)
        archive = self.root / 'archive.tar'
        archive.write_bytes(b'tar')
        success = Mock(returncode=0, stdout=b'OK_UPLOADED\n')
        with patch.object(module.subprocess, 'run', side_effect=[subprocess.TimeoutExpired('ssh', 1), success]) as run, patch.object(module.time, 'sleep'):
            module.upload(archive, ['ssh'])
            self.assertEqual(run.call_count, 2)
        with patch.object(module.subprocess, 'run', return_value=Mock(returncode=0, stdout=b'NOT_OK_UPLOADED\n')), patch.object(module.time, 'sleep'), self.assertRaises(RuntimeError):
            module.upload(archive, ['ssh'])

    def test_notebook_contract(self):
        notebook = json.loads((HERE / 'readfox-kokoro-colab-delta.ipynb').read_text())
        self.assertEqual(notebook['nbformat'], 4)
        cells = [cell for cell in notebook['cells'] if cell['cell_type'] == 'code']
        self.assertEqual(len(cells), 4)
        source = '\n'.join(''.join(cell['source']) for cell in cells)
        for cell in cells:
            compile(''.join(cell['source']), '<cell>', 'exec')
        for required in ('onnxruntime-gpu', 'uninstall', 'CUDAExecutionProvider', 'L4', 'kokoro-v1.0.onnx', 'voices-v1.0.bin', 'colab_ttsupload_ed25519', '0o600', 'get-manifest-delta-', 'upload-tar', 'OK_UPLOADED', 'done_chunks.txt', '-nostdin', 'DEVNULL', '48k', '2000'):
            self.assertIn(required, source)
        self.assertNotIn('BEGIN OPENSSH PRIVATE KEY', source)
        self.assertNotIn('BEGIN RSA PRIVATE KEY', source)
        import ast
        tree = ast.parse(''.join(cells[3]['source']))
        strings = [node.value for node in ast.walk(tree) if isinstance(node, ast.Constant) and isinstance(node.value, str) and 'def ' in node.value]
        self.assertTrue(strings)
        for code in strings:
            compile(code, '<spawn module>', 'exec')
        self.assertRegex(source, r'workers.{0,10}6|processes.{0,10}6|WORKERS.{0,10}6')

    def test_installer_cpuquota_math_and_validation(self):
        mockbin = self.root / 'bin'
        mockbin.mkdir()
        nproc = mockbin / 'nproc'
        for cores, role, pct, expected in ((2, 'oracle', 60, 120), (2, 'aux', 35, 70), (1, 'aux', 35, 35)):
            nproc.write_text(f'#!/bin/sh\necho {cores}\n')
            nproc.chmod(0o755)
            result = subprocess.run(['bash', str(HERE / 'install-fleet-node.sh'), '--role', role, '--cpu-pct', str(pct), '--print-only'], env=os.environ | {'PATH': f'{mockbin}:' + os.environ['PATH']}, text=True, capture_output=True, check=True)
            for required in (f'CPUQuota={expected}%', 'Nice=15', 'IOSchedulingClass=idle', 'MemoryHigh=', 'OnBootSec=10min', 'OnUnitActiveSec=2h', 'RandomizedDelaySec=180', '--shard-index 0 --shard-total 1'):
                self.assertIn(required, result.stdout)
        for options in (['--role', 'bad'], ['--cpu-pct', '101'], ['--shard-index', '2', '--shard-total', '2'], ['--interval', '2h\nInjected=1']):
            result = subprocess.run(['bash', str(HERE / 'install-fleet-node.sh'), '--print-only'] + options, capture_output=True)
            self.assertNotEqual(result.returncode, 0)


if __name__ == '__main__':
    unittest.main()
