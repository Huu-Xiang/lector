"""Readfox Serverless Kokoro-82M TTS on Modal (NVIDIA T4 GPU, scale-to-zero $0 idle).

OpenAI-compatible POST /v1/audio/speech endpoint supporting:
- Readfox's `lang:gender` voice syntax (e.g. `en:female`, `en:male`, `es:male`, `fr:female`, `zh:female`)
- Raw Kokoro voice IDs (e.g. `af_heart`, `am_michael`, `bf_emma`, `bm_george`, `em_alex`, `ef_dora`)
- 48 kbps mono MP3 output via ffmpeg
- Bearer token auth via Modal Secret `readfox-tts-secret` (env var `TTS_API_KEY`)
"""

import os
import subprocess
import tempfile
from typing import Optional

import modal

APP_NAME = "readfox-kokoro-tts"
MODEL_DIR = "/models"
MODEL_PATH = f"{MODEL_DIR}/kokoro-v1.0.onnx"
VOICES_PATH = f"{MODEL_DIR}/voices-v1.0.bin"

VOICE_MAP: dict[str, tuple[str, str]] = {
    "en:female": ("af_heart", "en-us"),
    "en:male": ("am_michael", "en-us"),
    "en-us:female": ("af_heart", "en-us"),
    "en-us:male": ("am_michael", "en-us"),
    "en-gb:female": ("bf_emma", "en-gb"),
    "en-gb:male": ("bm_george", "en-gb"),
    "fr:female": ("ff_siwis", "fr-fr"),
    "fr:male": ("ff_siwis", "fr-fr"),
    "es:female": ("ef_dora", "es"),
    "es:male": ("em_alex", "es"),
    "zh:female": ("zf_xiaobei", "cmn"),
    "zh:male": ("zm_yunjian", "cmn"),
    "ja:female": ("jf_alpha", "ja"),
    "ja:male": ("jm_kumo", "ja"),
    "alloy": ("af_heart", "en-us"),
    "echo": ("am_michael", "en-us"),
    "nova": ("af_bella", "en-us"),
    "onyx": ("bm_george", "en-gb"),
}

PREFIX_LANG: dict[str, str] = {
    "a": "en-us",
    "b": "en-gb",
    "f": "fr-fr",
    "e": "es",
    "z": "cmn",
    "j": "ja",
    "i": "it",
    "p": "pt-br",
}

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "espeak-ng", "curl")
    .pip_install(
        "kokoro-onnx>=0.4.7",
        "onnxruntime-gpu==1.22.0",
        "nvidia-cuda-runtime-cu12",
        "nvidia-cuda-nvrtc-cu12",
        "nvidia-cudnn-cu12",
        "nvidia-cublas-cu12",
        "nvidia-cufft-cu12",
        "nvidia-curand-cu12",
        "nvidia-cusolver-cu12",
        "nvidia-cusparse-cu12",
        "soundfile>=0.12.1",
        "fastapi[standard]>=0.115.0",
    )
    .run_commands(
        "pip uninstall -y onnxruntime && pip install --force-reinstall --no-deps onnxruntime-gpu==1.22.0",
        "python3 -c 'import glob, pathlib; dirs = sorted(glob.glob(\"/usr/local/lib/python3.11/site-packages/nvidia/*/lib\")); pathlib.Path(\"/etc/ld.so.conf.d/nvidia-pip.conf\").write_text(\"\\n\".join(dirs) + \"\\n\")' && ldconfig",
        "ldd /usr/local/lib/python3.11/site-packages/onnxruntime/capi/libonnxruntime_providers_cuda.so | grep 'not found' || echo 'ALL_CUDA_LIBS_FOUND'",
        f"mkdir -p {MODEL_DIR}",
        f"curl -fsSL -o {MODEL_PATH} https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
        f"curl -fsSL -o {VOICES_PATH} https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
    )
)

app = modal.App(APP_NAME, image=image)


def resolve_voice(raw_voice: str) -> tuple[str, str]:
    key = (raw_voice or "en:female").strip().lower()
    if key in VOICE_MAP:
        return VOICE_MAP[key]
    if "_" in key and key[0] in PREFIX_LANG:
        return (key, PREFIX_LANG[key[0]])
    return ("af_heart", "en-us")


@app.cls(
    gpu="T4",
    scaledown_window=60,
    secrets=[modal.Secret.from_name("readfox-tts-secret")],
)
@modal.concurrent(max_inputs=8)
class KokoroTTS:
    @modal.enter()
    def load_model(self):
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        if hasattr(ort, "preload_dlls"):
            ort.preload_dlls()
        providers = ort.get_available_providers()
        use_providers = (
            ["CUDAExecutionProvider", "CPUExecutionProvider"]
            if "CUDAExecutionProvider" in providers
            else ["CPUExecutionProvider"]
        )
        session = ort.InferenceSession(MODEL_PATH, providers=use_providers)
        self.kokoro = Kokoro.from_session(session, VOICES_PATH)
        self.active_providers = session.get_providers()
        # Warm up 1 tiny inference so first user request is instant
        self.kokoro.create("Hello.", voice="af_heart", speed=1.0, lang="en-us")

    @modal.asgi_app()
    def web_app(self):
        from fastapi import FastAPI, Header, HTTPException, Request
        from fastapi.responses import Response
        import soundfile as sf

        api = FastAPI(title="Readfox Kokoro TTS")

        @api.get("/health")
        def health():
            return {"ok": True, "providers": self.active_providers}

        @api.post("/v1/audio/speech")
        async def speech(
            request: Request,
            authorization: Optional[str] = Header(default=None),
        ):
            expected = os.environ.get("TTS_API_KEY", "").strip()
            if expected:
                token = (authorization or "").removeprefix("Bearer ").strip()
                if token != expected:
                    raise HTTPException(status_code=401, detail="Unauthorized")

            body = await request.json()
            text = str(body.get("input") or "").strip()
            if not text:
                raise HTTPException(status_code=400, detail="Empty input")
            if len(text.encode("utf-8")) > 20_000:
                raise HTTPException(status_code=413, detail="Input too large")

            voice_id, lang = resolve_voice(str(body.get("voice") or "en:female"))
            speed = max(0.5, min(2.0, float(body.get("speed") or 1.0)))

            import time
            t0 = time.perf_counter()
            samples, sr = self.kokoro.create(text, voice=voice_id, speed=speed, lang=lang)
            gen_sec = time.perf_counter() - t0

            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as wav_f:
                wav_path = wav_f.name
            mp3_path = wav_path + ".mp3"
            try:
                sf.write(wav_path, samples, sr)
                subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-loglevel",
                        "error",
                        "-i",
                        wav_path,
                        "-ac",
                        "1",
                        "-b:a",
                        "48k",
                        mp3_path,
                    ],
                    check=True,
                )
                with open(mp3_path, "rb") as f:
                    audio_bytes = f.read()
            finally:
                for p in (wav_path, mp3_path):
                    if os.path.exists(p):
                        os.remove(p)

            return Response(
                content=audio_bytes,
                media_type="audio/mpeg",
                headers={"X-TTS-Gen-Seconds": f"{gen_sec:.3f}"},
            )

        return api
