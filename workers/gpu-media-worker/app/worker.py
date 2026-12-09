from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import json
import os
import random
import signal
import time
import uuid
from typing import Any, Callable, Dict, List, Optional

import httpx

from .pipelines.audio_music_pipeline import master_acx_loudness, separate_stems_single_pass, synthesize_music_plan
from .pipelines.avatar_pipeline import render_avatar_scene
from .pipelines.translate_stt_pipeline import (
    SttUnavailableError,
    redact_pii_transcript_and_audio,
    restretch_sentence_audio,
    transcribe_audio_stt,
)
from .pipelines.tts_vc_pipeline import synthesize_expressive_tts_with_alignment


class SceneFailedError(RuntimeError):
    """A scene could not render; carries the scene index for /fail reporting."""

    def __init__(self, scene_idx: int, message: str) -> None:
        super().__init__(message)
        self.scene_idx = scene_idx
        self.message = message


class JobFailedError(RuntimeError):
    """A leased job failed (already reported via /fail); stop processing it."""


def sign_worker_request(
    worker_id: str,
    hmac_secret: str,
    timestamp_sec: int,
    method: str,
    path: str,
    body_bytes: bytes,
    nonce: Optional[str] = None,
) -> str:
    """Computes HMAC-SHA256 outbound worker authentication header matching Control API.

    The nonce is signed into the canonical string (Phase 2 replay
    protection); when omitted an empty nonce is signed for backward
    compatibility with older test fixtures — production callers always
    pass a fresh nonce via `_signed_headers`.
    """
    body_sha256 = hashlib.sha256(body_bytes).hexdigest()
    canonical = f"{worker_id}\n{timestamp_sec}\n{nonce or ''}\n{method.upper()}\n{path}\n{body_sha256}".encode("utf-8")
    return hmac.new(hmac_secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()


def build_c2pa_manifest(
    asset_bytes: bytes,
    model_id: str,
    modality: str,
    worker_id: str,
) -> Dict[str, Any]:
    """Builds an IPTC-compliant C2PA v2 provenance manifest bound to SHA-256 of rendered media.

    SECURITY (round 2, C2PA honesty): this manifest is UNSIGNED — it carries
    a content hash only, no cryptographic signature. It is labelled as such
    (`signed: false`, `signature_status: 'unsigned'`) everywhere it appears,
    and never claims `"alg": "Ed25519"`. Use `sign_c2pa_manifest()` to produce
    a signed claim once a C2PA signing certificate is configured (see
    `services/control-api/src/utils/c2pa.js` for the server-side structure);
    until then, consumers must treat these manifests as unverified.
    """
    digest = hashlib.sha256(asset_bytes).hexdigest()
    return {
        "claim_generator": "NexaSpeech-OSS-GPU-Worker/1.0.0",
        "spec_version": "2.1",
        "asset_sha256": digest,
        "signed": False,
        "signature_status": "unsigned",
        "signature": None,
        "verification_note": "Content hash only — no cryptographic signature. Unsigned until a C2PA signing certificate is configured.",
        "worker_id": worker_id,
        "modality": modality,
        "assertions": [
            {
                "label": "c2pa.actions",
                "data": {
                    "actions": [
                        {
                            "action": "c2pa.created",
                            "digitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
                            "softwareAgent": f"NexaSpeech Mesh ({model_id})",
                        }
                    ]
                },
            }
        ],
    }


class GpuWorkerClient:
    """Outbound-only lease worker communicating with Hostinger/VPS Control API & R2."""

    def __init__(
        self,
        control_api_url: str,
        worker_id: str,
        hmac_secret: str,
        capabilities: Optional[List[str]] = None,
        transport: Optional[httpx.AsyncBaseTransport] = None,
    ) -> None:
        self.control_api_url = control_api_url.rstrip("/")
        self.worker_id = worker_id
        self.hmac_secret = hmac_secret
        self.capabilities = capabilities or [
            "avatar_video",
            "tts",
            "voice_clone",
            "video_translate",
            "stt",
            "music_sfx",
        ]
        self._transport = transport

    def _signed_headers(self, method: str, path: str, body_bytes: bytes) -> Dict[str, str]:
        ts = int(time.time())
        nonce = os.urandom(16).hex()
        sig = sign_worker_request(self.worker_id, self.hmac_secret, ts, method, path, body_bytes, nonce=nonce)
        return {
            "Content-Type": "application/json",
            "X-Nexa-Worker-Id": self.worker_id,
            "X-Nexa-Worker-Ts": str(ts),
            "X-Nexa-Worker-Nonce": nonce,
            "X-Nexa-Worker-Sig": sig,
        }

    async def claim_leases(self, batch_size: int = 2) -> List[Dict[str, Any]]:
        path = "/api/worker/leases/claim"
        payload = {"worker_id": self.worker_id, "capabilities": self.capabilities, "limit": batch_size}
        body = json.dumps(payload).encode("utf-8")
        async with httpx.AsyncClient(transport=self._transport, timeout=30.0) as client:
            resp = await client.post(
                f"{self.control_api_url}{path}",
                content=body,
                headers=self._signed_headers("POST", path, body),
            )
            resp.raise_for_status()
            data = resp.json()
            return data.get("data", {}).get("leases", [])

    async def download_r2_presigned(self, get_url: str) -> bytes:
        async with httpx.AsyncClient(transport=self._transport, timeout=120.0) as client:
            resp = await client.get(get_url)
            resp.raise_for_status()
            return resp.content

    async def upload_r2_presigned(self, put_url: str, media_bytes: bytes, content_type: str) -> str:
        async with httpx.AsyncClient(transport=self._transport, timeout=120.0) as client:
            resp = await client.put(put_url, content=media_bytes, headers={"Content-Type": content_type})
            resp.raise_for_status()
            return resp.headers.get("ETag", hashlib.md5(media_bytes).hexdigest())

    async def report_scene_checkpoint(
        self,
        job_id: str,
        scene_idx: int,
        r2_key: str,
        content_hash: str,
        c2pa_manifest: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        path = f"/api/worker/leases/{job_id}/checkpoint"
        payload = {
            "scene_idx": scene_idx,
            "r2_key": r2_key,
            "content_hash": content_hash,
            "c2pa_manifest": c2pa_manifest,
        }
        body = json.dumps(payload).encode("utf-8")
        async with httpx.AsyncClient(transport=self._transport, timeout=30.0) as client:
            resp = await client.post(
                f"{self.control_api_url}{path}",
                content=body,
                headers=self._signed_headers("POST", path, body),
            )
            resp.raise_for_status()
            return resp.json()

    async def heartbeat_lease(self, job_id: str) -> Dict[str, Any]:
        """Extends the lease by the server's cost-scaled TTL (call every TTL/3)."""
        path = f"/api/worker/leases/{job_id}/heartbeat"
        body = json.dumps({}).encode("utf-8")
        async with httpx.AsyncClient(transport=self._transport, timeout=15.0) as client:
            resp = await client.post(
                f"{self.control_api_url}{path}",
                content=body,
                headers=self._signed_headers("POST", path, body),
            )
            resp.raise_for_status()
            return resp.json()

    async def report_failure(self, job_id: str, scene_idx: int, error_message: str) -> Dict[str, Any]:
        path = f"/api/worker/leases/{job_id}/fail"
        payload = {"scene_idx": scene_idx, "error_message": error_message[:480]}
        body = json.dumps(payload).encode("utf-8")
        async with httpx.AsyncClient(transport=self._transport, timeout=30.0) as client:
            resp = await client.post(
                f"{self.control_api_url}{path}",
                content=body,
                headers=self._signed_headers("POST", path, body),
            )
            resp.raise_for_status()
            return resp.json()

    async def complete_job(
        self,
        job_id: str,
        output_r2_key: Optional[str] = None,
        c2pa_manifest: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        path = f"/api/worker/leases/{job_id}/complete"
        payload: Dict[str, Any] = {}
        if output_r2_key:
            payload["output_r2_key"] = output_r2_key
        if c2pa_manifest:
            payload["c2pa_manifest"] = c2pa_manifest
        body = json.dumps(payload).encode("utf-8")
        async with httpx.AsyncClient(transport=self._transport, timeout=30.0) as client:
            resp = await client.post(
                f"{self.control_api_url}{path}",
                content=body,
                headers=self._signed_headers("POST", path, body),
            )
            resp.raise_for_status()
            return resp.json()

    async def worker_heartbeat(self) -> Dict[str, Any]:
        """Registers liveness (capabilities + last_seen_at) on the server."""
        path = "/api/worker/heartbeat"
        payload = {"capabilities": self.capabilities}
        body = json.dumps(payload).encode("utf-8")
        async with httpx.AsyncClient(transport=self._transport, timeout=15.0) as client:
            resp = await client.post(
                f"{self.control_api_url}{path}",
                content=body,
                headers=self._signed_headers("POST", path, body),
            )
            resp.raise_for_status()
            return resp.json()

    async def execute_leased_job(
        self,
        lease: Dict[str, Any],
        on_progress: Optional[Callable[[int, str], None]] = None,
    ) -> List[Dict[str, Any]]:
        """Executes each unrendered scene in a leased job, uploading to R2 and checkpointing.

        Per-scene try/except: a failing scene reports /fail once (which
        refunds unrendered holds exactly once server-side) and stops the
        job — it never silently produces a wrong-modality output.
        Modalities without a real execution path (video_translate dubbing,
        voice_clone training) fail honestly with WORKER_MODALITY_UNSUPPORTED
        instead of returning a loudness-mastered TTS WAV as "video".
        """
        job_id = lease["job_id"]
        modality = lease.get("modality", "avatar_video")
        scenes = lease.get("scenes", [])
        results: List[Dict[str, Any]] = []

        for scene in scenes:
            if scene.get("status") == "completed":
                continue
            scene_idx = int(scene["scene_idx"])
            try:
                ack = await self._execute_scene(lease, scene)
            except SceneFailedError as exc:
                await self.report_failure(job_id, exc.scene_idx, exc.message)
                raise JobFailedError(f"job {job_id} failed at scene {exc.scene_idx}: {exc.message}") from exc
            if on_progress:
                on_progress(scene_idx, scene.get("r2_key", ""))
            results.append(ack)

        return results

    async def _execute_scene(self, lease: Dict[str, Any], scene: Dict[str, Any]) -> Dict[str, Any]:
        job_id = lease["job_id"]
        modality = lease.get("modality", "avatar_video")
        scene_idx = int(scene["scene_idx"])
        text = scene.get("text", "NexaSpeech Sovereign Scene")
        engine = scene.get("avatar_engine", "musetalk_oss")

        # STT: download the source audio, transcribe with Faster-Whisper
        # when installed; the transcript JSON is the scene output.
        if modality == "stt":
            source_url = scene.get("source_get_url") or scene.get("presigned_get_url")
            if not source_url:
                raise SceneFailedError(scene_idx, "STT scene has no source audio URL (source_r2_key missing)")
            try:
                audio_bytes = await self.download_r2_presigned(source_url)
            except Exception as exc:
                raise SceneFailedError(scene_idx, f"STT source download failed: {exc}") from exc
            try:
                result = transcribe_audio_stt(audio_bytes)
            except SttUnavailableError as exc:
                raise SceneFailedError(scene_idx, f"STT_MODEL_UNAVAILABLE: {exc}") from exc
            transcript_bytes = json.dumps(result, indent=2).encode("utf-8")
            c2pa = build_c2pa_manifest(transcript_bytes, "faster-whisper", modality, self.worker_id)
            if scene.get("presigned_put_url"):
                await self.upload_r2_presigned(scene["presigned_put_url"], transcript_bytes, "application/json")
            r2_key = scene.get("r2_key") or f"renders/{job_id}/scene_{scene_idx}.mp4"
            content_hash = hashlib.sha256(transcript_bytes).hexdigest()
            return await self.report_scene_checkpoint(job_id, scene_idx, r2_key, content_hash, c2pa)

        if modality in ("video_translate", "voice_clone"):
            raise SceneFailedError(
                scene_idx,
                f"WORKER_MODALITY_UNSUPPORTED: modality '{modality}' has no real execution path on this worker yet",
            )

        tts = synthesize_expressive_tts_with_alignment(text=text, voice_id=scene.get("voice_id", "aria"))
        if modality == "avatar_video":
            rendered_bytes = render_avatar_scene(
                audio_wav_bytes=tts["wav_bytes"],
                avatar_engine=engine,
                resolution=lease.get("resolution", "1080p"),
            )
            content_type = "video/mp4"
        elif modality == "music_sfx":
            rendered_bytes = synthesize_music_plan(scene.get("composition_plan", {"sections": []}))
            content_type = "audio/wav"
        else:
            # tts and other audio modalities: ACX-mastered speech audio.
            rendered_bytes = master_acx_loudness(tts["wav_bytes"])
            content_type = "audio/wav"

        c2pa = build_c2pa_manifest(rendered_bytes, engine, modality, self.worker_id)
        if scene.get("presigned_put_url"):
            await self.upload_r2_presigned(scene["presigned_put_url"], rendered_bytes, content_type)

        r2_key = scene.get("r2_key") or f"renders/{job_id}/scene_{scene_idx}.bin"
        content_hash = scene.get("content_hash") or hashlib.sha256(rendered_bytes).hexdigest()
        return await self.report_scene_checkpoint(job_id, scene_idx, r2_key, content_hash, c2pa)


async def _heartbeat_loop(
    client: GpuWorkerClient,
    job_id: str,
    interval_sec: float,
    stop: asyncio.Event,
) -> None:
    """Renews one lease until the job finishes or the worker stops."""
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval_sec)
            return  # stop was set
        except asyncio.TimeoutError:
            pass
        try:
            await client.heartbeat_lease(job_id)
        except Exception as exc:  # noqa: BLE001 - heartbeat must never kill a render
            print(f"[nexaspeech-gpu-worker] lease heartbeat failed for {job_id}: {exc}", flush=True)


async def _worker_heartbeat_loop(
    client: GpuWorkerClient,
    stop: asyncio.Event,
    interval_sec: float = 30.0,
) -> None:
    while not stop.is_set():
        try:
            await client.worker_heartbeat()
        except Exception as exc:  # noqa: BLE001 - liveness must never kill the loop
            print(f"[nexaspeech-gpu-worker] worker heartbeat failed: {exc}", flush=True)
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval_sec)
            return
        except asyncio.TimeoutError:
            continue


def _touch_alive_file() -> None:
    """Docker HEALTHCHECK target: proves the loop is still iterating."""
    try:
        path = os.environ.get("NEXA_WORKER_ALIVE_FILE", "/tmp/nexaspeech-worker-alive")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(str(int(time.time())))
    except OSError:
        pass


async def process_lease(
    client: GpuWorkerClient,
    lease: Dict[str, Any],
    stop: asyncio.Event,
) -> None:
    """Runs one leased job to completion (or honest failure)."""
    job_id = lease["job_id"]
    ttl_ms = int(lease.get("lease_ttl_ms") or 300_000)
    heartbeat_task = asyncio.create_task(
        _heartbeat_loop(client, job_id, max(10.0, ttl_ms / 3000.0), stop)
    )
    try:
        await client.execute_leased_job(lease)
    except JobFailedError as exc:
        print(f"[nexaspeech-gpu-worker] {exc}", flush=True)
        return
    except Exception as exc:  # noqa: BLE001 - any unexpected error fails the job, never hangs it
        try:
            await client.report_failure(job_id, 0, f"Worker crashed mid-job: {exc}"[:480])
        except Exception:
            pass
        print(f"[nexaspeech-gpu-worker] job {job_id} crashed: {exc}", flush=True)
        return
    finally:
        heartbeat_task.cancel()
        try:
            await heartbeat_task
        except asyncio.CancelledError:
            pass
    # All scenes checkpointed: the job is `composing` server-side; complete
    # it with the last scene's key (no real compositor exists yet — the
    # multi-scene composite is a documented P2 gap, see CONTRACT.md).
    scenes = lease.get("scenes", [])
    last_key = scenes[-1].get("r2_key") if scenes else None
    try:
        await client.complete_job(job_id, output_r2_key=last_key)
        print(f"[nexaspeech-gpu-worker] job {job_id} completed", flush=True)
    except Exception as exc:  # noqa: BLE001 - completion failure is logged, loop continues
        print(f"[nexaspeech-gpu-worker] job {job_id} complete call failed: {exc}", flush=True)


async def poll_loop(
    client: GpuWorkerClient,
    *,
    once: bool = False,
    batch_size: int = 2,
    stop: Optional[asyncio.Event] = None,
) -> None:
    """Claim → execute → checkpoint/complete/fail loop with backoff.

    - Empty claims: jittered 2–5 s sleep (no busy spin).
    - API 5xx / transport errors: exponential backoff (max 60 s) + circuit
      pause; the loop never exits on a transient failure.
    - SIGTERM/SIGINT: stop claiming, drain the current job, then exit.
    """
    stop = stop or asyncio.Event()
    backoff_sec = 2.0
    registry_task = asyncio.create_task(_worker_heartbeat_loop(client, stop))
    try:
        while not stop.is_set():
            _touch_alive_file()
            try:
                leases = await client.claim_leases(batch_size=batch_size)
            except httpx.HTTPStatusError as exc:
                print(f"[nexaspeech-gpu-worker] claim HTTP {exc.response.status_code}; backing off", flush=True)
                await _sleep_or_stop(stop, backoff_sec)
                backoff_sec = min(60.0, backoff_sec * 2)
                if once:
                    return
                continue
            except Exception as exc:  # noqa: BLE001 - transport errors must not kill the worker
                print(f"[nexaspeech-gpu-worker] claim failed: {exc}; backing off", flush=True)
                await _sleep_or_stop(stop, backoff_sec)
                backoff_sec = min(60.0, backoff_sec * 2)
                if once:
                    return
                continue

            backoff_sec = 2.0
            if not leases:
                if once:
                    return
                await _sleep_or_stop(stop, 2.0 + random.uniform(0, 3.0))
                continue

            for lease in leases:
                if stop.is_set():
                    break
                await process_lease(client, lease, stop)
            if once:
                return
    finally:
        registry_task.cancel()
        try:
            await registry_task
        except asyncio.CancelledError:
            pass


async def _sleep_or_stop(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), timeout=seconds)
    except asyncio.TimeoutError:
        pass


def main() -> None:
    parser = argparse.ArgumentParser(description="NexaSpeech GPU media worker")
    parser.add_argument("--once", action="store_true", help="Claim and process one batch, then exit (tests/CI)")
    parser.add_argument("--api-url", default=os.environ.get("NEXA_CONTROL_API_URL", "http://127.0.0.1:3001"))
    parser.add_argument("--worker-id", default=os.environ.get("NEXA_WORKER_ID", "gpu-node-01"))
    parser.add_argument("--batch-size", type=int, default=int(os.environ.get("NEXA_WORKER_BATCH_SIZE", "2")))
    args = parser.parse_args()

    secret = os.environ.get("NEXA_WORKER_HMAC_SECRET", "")
    if not secret:
        print("[nexaspeech-gpu-worker] WARNING: NEXA_WORKER_HMAC_SECRET is unset; worker auth will fail", flush=True)
    print(
        f"[nexaspeech-gpu-worker] initialized worker={args.worker_id} upstream={args.api_url} once={args.once}",
        flush=True,
    )

    client = GpuWorkerClient(
        control_api_url=args.api_url,
        worker_id=args.worker_id,
        hmac_secret=secret,
    )

    stop = asyncio.Event()
    loop = asyncio.new_event_loop()

    def _request_stop(*_args: Any) -> None:
        print("[nexaspeech-gpu-worker] shutdown requested; draining current job…", flush=True)
        loop.call_soon_threadsafe(stop.set)

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, _request_stop)
        except (ValueError, OSError):
            pass  # not the main thread (tests)

    try:
        loop.run_until_complete(
            poll_loop(client, once=args.once, batch_size=args.batch_size, stop=stop)
        )
    finally:
        loop.close()
    print("[nexaspeech-gpu-worker] stopped", flush=True)


if __name__ == "__main__":
    main()
