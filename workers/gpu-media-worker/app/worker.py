from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from typing import Any, Callable, Dict, List, Optional

import httpx

from .pipelines.audio_music_pipeline import master_acx_loudness, separate_stems_single_pass, synthesize_music_plan
from .pipelines.avatar_pipeline import render_avatar_scene
from .pipelines.translate_stt_pipeline import redact_pii_transcript_and_audio, restretch_sentence_audio
from .pipelines.tts_vc_pipeline import synthesize_expressive_tts_with_alignment


def sign_worker_request(
    worker_id: str,
    hmac_secret: str,
    timestamp_sec: int,
    method: str,
    path: str,
    body_bytes: bytes,
) -> str:
    """Computes HMAC-SHA256 outbound worker authentication header matching Control API."""
    body_sha256 = hashlib.sha256(body_bytes).hexdigest()
    canonical = f"{worker_id}\n{timestamp_sec}\n{method.upper()}\n{path}\n{body_sha256}".encode("utf-8")
    return hmac.new(hmac_secret.encode("utf-8"), canonical, hashlib.sha256).hexdigest()


def build_c2pa_manifest(
    asset_bytes: bytes,
    model_id: str,
    modality: str,
    worker_id: str,
) -> Dict[str, Any]:
    """Builds an IPTC-compliant C2PA v2 provenance manifest bound to SHA-256 of rendered media."""
    digest = hashlib.sha256(asset_bytes).hexdigest()
    return {
        "claim_generator": "NexaSpeech-OSS-GPU-Worker/1.0.0",
        "spec_version": "2.1",
        "asset_sha256": digest,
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
        sig = sign_worker_request(self.worker_id, self.hmac_secret, ts, method, path, body_bytes)
        return {
            "Content-Type": "application/json",
            "X-Nexa-Worker-Id": self.worker_id,
            "X-Nexa-Worker-Ts": str(ts),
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

    async def execute_leased_job(
        self,
        lease: Dict[str, Any],
        on_progress: Optional[Callable[[int, str], None]] = None,
    ) -> List[Dict[str, Any]]:
        """Executes each unrendered scene in a leased job, uploading to R2 and checkpointing."""
        job_id = lease["job_id"]
        modality = lease.get("modality", "avatar_video")
        scenes = lease.get("scenes", [])
        results: List[Dict[str, Any]] = []

        for scene in scenes:
            if scene.get("status") == "completed":
                continue
            scene_idx = int(scene["scene_idx"])
            text = scene.get("text", "NexaSpeech Sovereign Scene")
            engine = scene.get("avatar_engine", "musetalk_oss")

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
                rendered_bytes = master_acx_loudness(tts["wav_bytes"])
                content_type = "audio/wav"

            c2pa = build_c2pa_manifest(rendered_bytes, engine, modality, self.worker_id)
            if scene.get("presigned_put_url"):
                await self.upload_r2_presigned(scene["presigned_put_url"], rendered_bytes, content_type)

            r2_key = scene.get("r2_key") or f"renders/{job_id}/scene_{scene_idx}.bin"
            content_hash = scene.get("content_hash") or hashlib.sha256(rendered_bytes).hexdigest()
            ack = await self.report_scene_checkpoint(job_id, scene_idx, r2_key, content_hash, c2pa)
            if on_progress:
                on_progress(scene_idx, r2_key)
            results.append(ack)

        return results


def main() -> None:
    api_url = os.environ.get("NEXA_CONTROL_API_URL", "http://127.0.0.1:3001")
    worker_id = os.environ.get("NEXA_WORKER_ID", "gpu-node-01")
    print(f"[nexaspeech-gpu-worker] initialized worker={worker_id} upstream={api_url}")


if __name__ == "__main__":
    main()
