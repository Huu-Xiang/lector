# Modal Kokoro TTS

Create a Modal secret and deploy the service:

```sh
modal secret create readfox-tts-secret TTS_API_KEY=...
modal deploy scripts/tts/modal_kokoro.py
```

Set `VIP_TTS_URL` to the deployed service's base URL and `VIP_TTS_API_KEY`
to the same secret value in Readfox. The service accepts OpenAI-compatible
`POST /v1/audio/speech` requests with `response_format: "mp3"` and a voice such
as `en:male`, `en:female`, `es:male`, or `zh:female`.

The Modal voice map currently uses the same voice for `fr:male` and
`fr:female`; unsupported voice names fall back to an English voice.
