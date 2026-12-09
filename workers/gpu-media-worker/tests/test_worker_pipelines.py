from __future__ import annotations

import asyncio
import hashlib
import json
import math
from typing import Any, Dict, List

import httpx
import numpy as np

from app.pipelines.audio_music_pipeline import (
    master_acx_loudness,
    measure_audio_db,
    separate_stems_single_pass,
)
from app.pipelines.translate_stt_pipeline import (
    SttUnavailableError,
    redact_pii_transcript_and_audio,
    restretch_sentence_audio,
    transcribe_audio_stt,
)
from app.pipelines.tts_vc_pipeline import (
    pcm_to_wav_bytes,
    synthesize_expressive_tts_with_alignment,
    wav_bytes_to_pcm,
)
from app.worker import GpuWorkerClient, build_c2pa_manifest, poll_loop, sign_worker_request


def test_single_stem_vocal_subtraction_exact_math() -> None:
    sr = 24000
    t = np.linspace(0, 0.5, sr // 2, endpoint=False, dtype=np.float32)
    bgm = 0.25 * np.sin(2.0 * math.pi * 110.0 * t)
    vocals = 0.35 * np.sin(2.0 * math.pi * 440.0 * t)
    mix = bgm + vocals

    stems = separate_stems_single_pass(mix, vocals_estimate=vocals, sample_rate=sr)
    max_err = float(np.max(np.abs(stems["accompaniment"] - bgm)))
    assert max_err < 1e-6, f"Expected exact accompaniment = mix - vocals, got error {max_err}"


def test_acx_audiobook_loudness_compliance() -> None:
    # Start with quiet, spiky speech audio outside ACX range
    tts = synthesize_expressive_tts_with_alignment(
        "[excited] Chapter One: The Sovereign Multimodal Mesh awakens across every studio node!"
    )
    pcm, sr = wav_bytes_to_pcm(tts["wav_bytes"])
    quiet_wav = pcm_to_wav_bytes(pcm * 0.08, sr)

    mastered_wav = master_acx_loudness(quiet_wav)
    mastered_pcm, _ = wav_bytes_to_pcm(mastered_wav)
    metrics = measure_audio_db(mastered_pcm)

    assert -23.0 <= metrics["rms_db"] <= -18.0, f"RMS {metrics['rms_db']:.2f} dB outside ACX [-23, -18] dB"
    assert metrics["peak_db"] <= -3.0 + 1e-3, f"Peak {metrics['peak_db']:.2f} dB exceeded ACX -3.0 dB ceiling"


def test_pii_redaction_masks_transcript_and_bleeps_audio_span() -> None:
    transcript = "Contact founder@nexaspeech.com or SSN 123-45-6789 today."
    tts = synthesize_expressive_tts_with_alignment(transcript)

    # First mute mode to verify audio samples in PII span drop to 0.0
    muted = redact_pii_transcript_and_audio(
        transcript=transcript,
        word_timestamps=tts["word_timestamps"],
        wav_bytes=tts["wav_bytes"],
        mode="mute",
    )
    assert "[REDACTED:EMAIL]" in muted["redacted_transcript"]
    assert "[REDACTED:SSN]" in muted["redacted_transcript"]
    assert "founder@nexaspeech.com" not in muted["redacted_transcript"]
    assert len(muted["entities"]) == 2

    muted_pcm, sr = wav_bytes_to_pcm(muted["redacted_wav_bytes"])
    email_wt = next(w for w in tts["word_timestamps"] if "founder@" in w["word"])
    s_idx = int((email_wt["start_ms"] / 1000.0) * sr)
    e_idx = int((email_wt["end_ms"] / 1000.0) * sr)
    assert float(np.max(np.abs(muted_pcm[s_idx:e_idx]))) == 0.0

    # Bleep mode injects 1kHz tone
    bleeped = redact_pii_transcript_and_audio(
        transcript=transcript,
        word_timestamps=tts["word_timestamps"],
        wav_bytes=tts["wav_bytes"],
        mode="bleep",
    )
    bleep_pcm, _ = wav_bytes_to_pcm(bleeped["redacted_wav_bytes"])
    assert float(np.max(np.abs(bleep_pcm[s_idx:e_idx]))) > 0.2


def test_restretch_sentence_duration_alignment_and_c2pa_manifest() -> None:
    tts = synthesize_expressive_tts_with_alignment("Bonjour tout le monde, bienvenue!")
    warped = restretch_sentence_audio(tts["wav_bytes"], target_duration_ms=1200)
    pcm, sr = wav_bytes_to_pcm(warped)
    actual_ms = (pcm.shape[0] / float(sr)) * 1000.0
    assert abs(actual_ms - 1200.0) <= 5.0

    manifest = build_c2pa_manifest(warped, "cosyvoice_2", "video_translate", "gpu-worker-test")
    assert manifest["asset_sha256"] == hashlib.sha256(warped).hexdigest()
    assert manifest["assertions"][0]["label"] == "c2pa.actions"
    # SECURITY (round 2, C2PA honesty): worker manifests are unsigned and
    # labelled as such — they never claim a signature.
    assert manifest["signed"] is False
    assert manifest["signature_status"] == "unsigned"
    assert manifest["signature"] is None


def test_hmac_lease_claim_r2_upload_and_scene_checkpoint_flow() -> None:
    secret = "worker_hmac_unit_test_secret_32chars_min"
    worker_id = "gpu-test-01"
    recorded_r2_uploads: Dict[str, bytes] = {}
    recorded_checkpoints: List[Dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "r2.nexaspeech.example":
            recorded_r2_uploads[str(request.url)] = request.content
            return httpx.Response(200, headers={"ETag": '"etag-scene-0"'})

        # Verify HMAC signature on Control API worker routes (nonce-signed
        # canonical, Phase 2 replay protection)
        sig = request.headers.get("X-Nexa-Worker-Sig", "")
        ts = int(request.headers.get("X-Nexa-Worker-Ts", "0"))
        nonce = request.headers.get("X-Nexa-Worker-Nonce", "")
        assert len(nonce) == 32, "Worker requests must carry a 32-hex-char nonce"
        expected = sign_worker_request(
            worker_id, secret, ts, request.method, request.url.path, request.content, nonce=nonce
        )
        assert sig == expected, "Worker HMAC-SHA256 signature mismatch"

        if request.url.path == "/api/worker/leases/claim":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "data": {
                        "leases": [
                            {
                                "job_id": "job_test_001",
                                "modality": "avatar_video",
                                "resolution": "720p",
                                "scenes": [
                                    {
                                        "scene_idx": 0,
                                        "status": "queued",
                                        "text": "Hello from open-source GPU worker!",
                                        "avatar_engine": "musetalk_oss",
                                        "r2_key": "renders/job_test_001/scene_0.mp4",
                                        "presigned_put_url": "https://r2.nexaspeech.example/renders/job_test_001/scene_0.mp4",
                                    }
                                ],
                            }
                        ]
                    },
                },
            )

        if request.url.path == "/api/worker/leases/job_test_001/checkpoint":
            body = json.loads(request.content.decode("utf-8"))
            recorded_checkpoints.append(body)
            return httpx.Response(200, json={"ok": True, "data": {"checkpointed": True}})

        return httpx.Response(404)

    async def run_flow() -> None:
        transport = httpx.MockTransport(handler)
        client = GpuWorkerClient(
            control_api_url="https://api.nexaspeech.example",
            worker_id=worker_id,
            hmac_secret=secret,
            transport=transport,
        )
        leases = await client.claim_leases()
        assert len(leases) == 1
        acks = await client.execute_leased_job(leases[0])
        assert len(acks) == 1

    asyncio.run(run_flow())
    assert len(recorded_r2_uploads) == 1
    mp4_bytes = next(iter(recorded_r2_uploads.values()))
    assert len(mp4_bytes) > 512
    assert len(recorded_checkpoints) == 1
    assert recorded_checkpoints[0]["c2pa_manifest"]["asset_sha256"] == hashlib.sha256(mp4_bytes).hexdigest()


# ---------------------------------------------------------------------------
# Phase 2 (overnight backend): run loop, honest failure, STT degradation
# ---------------------------------------------------------------------------


def _verified_handler(secret: str, worker_id: str, routes: Dict[str, Any]):
    """MockTransport handler that verifies the nonce-signed HMAC on every
    Control API call and dispatches to per-path route functions."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "r2.nexaspeech.example":
            return httpx.Response(200, headers={"ETag": '"etag-mock"'})
        sig = request.headers.get("X-Nexa-Worker-Sig", "")
        ts = int(request.headers.get("X-Nexa-Worker-Ts", "0"))
        nonce = request.headers.get("X-Nexa-Worker-Nonce", "")
        assert len(nonce) == 32, "Worker requests must carry a 32-hex-char nonce"
        expected = sign_worker_request(
            worker_id, secret, ts, request.method, request.url.path, request.content, nonce=nonce
        )
        assert sig == expected, "Worker HMAC-SHA256 signature mismatch"
        fn = routes.get(request.url.path)
        if fn is None:
            return httpx.Response(404)
        return fn(request)

    return handler


def _avatar_lease(job_id: str = "job_loop_001", modality: str = "avatar_video") -> Dict[str, Any]:
    return {
        "job_id": job_id,
        "modality": modality,
        "resolution": "720p",
        "lease_ttl_ms": 300000,
        "scenes": [
            {
                "scene_idx": 0,
                "status": "queued",
                "text": "Run loop test scene.",
                "avatar_engine": "musetalk_oss",
                "r2_key": f"renders/{job_id}/scene_0.mp4",
                "presigned_put_url": f"https://r2.nexaspeech.example/renders/{job_id}/scene_0.mp4",
            }
        ],
    }


def test_run_loop_claim_execute_checkpoint_complete_and_heartbeat() -> None:
    secret = "worker_hmac_unit_test_secret_32chars_min"
    worker_id = "gpu-loop-01"
    calls: Dict[str, int] = {"claim": 0, "checkpoint": 0, "complete": 0, "fail": 0, "heartbeat": 0}

    def claim_fn(request: httpx.Request) -> httpx.Response:
        calls["claim"] += 1
        if calls["claim"] > 1:
            return httpx.Response(200, json={"ok": True, "data": {"leases": []}})
        return httpx.Response(200, json={"ok": True, "data": {"leases": [_avatar_lease()]}})

    def checkpoint_fn(request: httpx.Request) -> httpx.Response:
        calls["checkpoint"] += 1
        return httpx.Response(200, json={"ok": True, "data": {"checkpointed": True}})

    def complete_fn(request: httpx.Request) -> httpx.Response:
        calls["complete"] += 1
        return httpx.Response(200, json={"ok": True, "data": {"jobStatus": "completed"}})

    def worker_heartbeat_fn(request: httpx.Request) -> httpx.Response:
        calls["heartbeat"] += 1
        return httpx.Response(200, json={"ok": True, "data": {"worker_id": worker_id}})

    routes = {
        "/api/worker/leases/claim": claim_fn,
        "/api/worker/leases/job_loop_001/checkpoint": checkpoint_fn,
        "/api/worker/leases/job_loop_001/complete": complete_fn,
        "/api/worker/heartbeat": worker_heartbeat_fn,
        "/api/worker/leases/job_loop_001/heartbeat": lambda r: httpx.Response(
            200, json={"ok": True, "data": {"lease_expires_at": "2099-01-01T00:00:00.000Z"}}
        ),
    }

    async def run_once() -> None:
        transport = httpx.MockTransport(_verified_handler(secret, worker_id, routes))
        client = GpuWorkerClient(
            control_api_url="https://api.nexaspeech.example",
            worker_id=worker_id,
            hmac_secret=secret,
            transport=transport,
        )
        await poll_loop(client, once=True)

    asyncio.run(run_once())
    assert calls["claim"] == 1
    assert calls["checkpoint"] == 1
    assert calls["complete"] == 1
    assert calls["fail"] == 0
    assert calls["heartbeat"] >= 1, "worker registry heartbeat must fire at loop start"


def test_run_loop_scene_failure_reports_fail_and_never_completes() -> None:
    secret = "worker_hmac_unit_test_secret_32chars_min"
    worker_id = "gpu-loop-02"
    calls: Dict[str, int] = {"claim": 0, "complete": 0, "fail": 0}
    fail_bodies: List[Dict[str, Any]] = []

    def claim_fn(request: httpx.Request) -> httpx.Response:
        calls["claim"] += 1
        # video_translate has no real execution path: the worker must fail
        # honestly instead of producing a wrong-modality WAV.
        return httpx.Response(
            200, json={"ok": True, "data": {"leases": [_avatar_lease("job_loop_002", "video_translate")]}}
        )

    def fail_fn(request: httpx.Request) -> httpx.Response:
        calls["fail"] += 1
        fail_bodies.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"ok": True, "data": {"jobStatus": "partial_failed"}})

    def complete_fn(request: httpx.Request) -> httpx.Response:
        calls["complete"] += 1
        return httpx.Response(200, json={"ok": True, "data": {"jobStatus": "completed"}})

    routes = {
        "/api/worker/leases/claim": claim_fn,
        "/api/worker/leases/job_loop_002/fail": fail_fn,
        "/api/worker/leases/job_loop_002/complete": complete_fn,
        "/api/worker/heartbeat": lambda r: httpx.Response(200, json={"ok": True, "data": {}}),
        "/api/worker/leases/job_loop_002/heartbeat": lambda r: httpx.Response(
            200, json={"ok": True, "data": {"lease_expires_at": "2099-01-01T00:00:00.000Z"}}
        ),
    }

    async def run_once() -> None:
        transport = httpx.MockTransport(_verified_handler(secret, worker_id, routes))
        client = GpuWorkerClient(
            control_api_url="https://api.nexaspeech.example",
            worker_id=worker_id,
            hmac_secret=secret,
            transport=transport,
        )
        await poll_loop(client, once=True)

    asyncio.run(run_once())
    assert calls["fail"] == 1
    assert calls["complete"] == 0, "a failed job must never be completed"
    assert "WORKER_MODALITY_UNSUPPORTED" in fail_bodies[0]["error_message"]


def test_stt_fails_honestly_when_faster_whisper_absent() -> None:
    # faster-whisper is NOT installed in the test env: transcribe_audio_stt
    # must raise SttUnavailableError, never fabricate a transcript.
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        pass
    else:
        # If the model runtime is present this honesty test cannot run.
        return
    pcm = np.zeros(2400, dtype=np.float32)
    wav = pcm_to_wav_bytes(pcm, 24000)
    try:
        transcribe_audio_stt(wav)
    except SttUnavailableError as exc:
        assert "faster-whisper" in str(exc)
    else:
        raise AssertionError("transcribe_audio_stt must fail honestly without faster-whisper")
