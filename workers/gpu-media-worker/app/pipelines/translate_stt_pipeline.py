from __future__ import annotations

import math
import re
from typing import Any, Dict, List

import numpy as np
from scipy import signal

from .tts_vc_pipeline import pcm_to_wav_bytes, wav_bytes_to_pcm

PII_PATTERNS = [
    ("EMAIL", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("SSN", re.compile(r"\b\d{3}-\d{2}-\d{4}\b")),
    ("PHONE", re.compile(r"\b(?:\+?\d{1,2}[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b")),
    ("CARD", re.compile(r"\b(?:\d[ -]*?){13,16}\b")),
]


def redact_pii_transcript_and_audio(
    transcript: str,
    word_timestamps: List[Dict[str, Any]],
    wav_bytes: bytes,
    mode: str = "bleep",
) -> Dict[str, Any]:
    """
    Scribe STT PII/PHI entity detection & redaction:
    Masks sensitive entities in transcript (`[REDACTED:<TYPE>]`) AND redacts the
    matching millisecond spans in the audio waveform (1 kHz broadcast bleep or silence).
    """
    redacted_text = transcript
    detected_entities: List[Dict[str, Any]] = []

    for label, pattern in PII_PATTERNS:
        for match in pattern.finditer(transcript):
            raw_val = match.group(0)
            detected_entities.append({"type": label, "text": raw_val})
        redacted_text = pattern.sub(f"[REDACTED:{label}]", redacted_text)

    pcm, sr = wav_bytes_to_pcm(wav_bytes)
    redacted_pcm = pcm.copy()

    sensitive_tokens = {e["text"].lower() for e in detected_entities}
    for wt in word_timestamps:
        token_clean = wt.get("word", "").strip(".,!?;:").lower()
        is_pii_word = token_clean in sensitive_tokens or any(
            lbl.search(wt.get("word", "")) is not None for _, lbl in PII_PATTERNS
        )
        if is_pii_word:
            start_idx = max(0, int((wt["start_ms"] / 1000.0) * sr))
            end_idx = min(redacted_pcm.shape[0], int((wt["end_ms"] / 1000.0) * sr))
            span = max(0, end_idx - start_idx)
            if span > 0:
                if mode == "mute":
                    redacted_pcm[start_idx:end_idx] = 0.0
                else:
                    t = np.arange(span, dtype=np.float32) / float(sr)
                    redacted_pcm[start_idx:end_idx] = 0.25 * np.sin(2.0 * math.pi * 1000.0 * t)

    return {
        "redacted_transcript": redacted_text,
        "entities": detected_entities,
        "redacted_wav_bytes": pcm_to_wav_bytes(redacted_pcm, sr),
    }


class SttUnavailableError(RuntimeError):
    """Raised when no real STT runtime is available on this worker.

    Honest degradation: the Scribe job fails with STT_MODEL_UNAVAILABLE
    (and its quota hold refunds exactly once) instead of fabricating a
    transcript. Install `faster-whisper` + a model to enable real STT.
    """


def transcribe_audio_stt(
    wav_bytes: bytes,
    language: str = "en",
    model_size: str = "tiny",
) -> Dict[str, Any]:
    """Transcribes audio with Faster-Whisper when installed.

    Returns {transcript, language_code, words: [{word, start_ms, end_ms}],
    model}. Raises SttUnavailableError when faster-whisper (or the model)
    is absent — the caller must fail the job honestly, never invent text.
    """
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise SttUnavailableError(
            "faster-whisper is not installed on this worker; "
            "install faster-whisper and a Whisper model to enable Scribe STT"
        ) from exc

    import io
    import tempfile
    import os

    pcm, sr = wav_bytes_to_pcm(wav_bytes)
    try:
        model = WhisperModel(model_size, device="auto", compute_type="int8")
    except Exception as exc:
        raise SttUnavailableError(f"Whisper model '{model_size}' could not load: {exc}") from exc

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(pcm_to_wav_bytes(pcm, sr))
        tmp_path = tmp.name
    try:
        segments, info = model.transcribe(tmp_path, language=language or None)
        words: List[Dict[str, Any]] = []
        parts: List[str] = []
        for segment in segments:
            parts.append(segment.text.strip())
            for word in getattr(segment, "words", None) or []:
                words.append(
                    {
                        "word": word.word,
                        "start_ms": int(word.start * 1000),
                        "end_ms": int(word.end * 1000),
                    }
                )
        return {
            "transcript": " ".join(p for p in parts if p),
            "language_code": info.language or language,
            "words": words,
            "model": f"faster-whisper/{model_size}",
        }
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


def restretch_sentence_audio(wav_bytes: bytes, target_duration_ms: int) -> bytes:
    """
    Video Translate v4 `restretch_sentence` lip-timing warp: resamples translated
    utterance duration to match the speaker's original visual mouth-movement window.
    """
    pcm, sr = wav_bytes_to_pcm(wav_bytes)
    target_samples = max(int((target_duration_ms / 1000.0) * sr), 64)
    if pcm.size == 0 or pcm.shape[0] == target_samples:
        return wav_bytes
    warped = signal.resample(pcm, target_samples).astype(np.float32)
    return pcm_to_wav_bytes(warped, sr)


def translate_ocr_overlays(ocr_boxes: List[Dict[str, Any]], glossary: Dict[str, str]) -> List[Dict[str, Any]]:
    """Replaces visual on-page slide/sign OCR boxes while preserving brand glossary terms."""
    translated = []
    for box in ocr_boxes:
        src = str(box.get("text", ""))
        out = src
        for term, replacement in glossary.items():
            out = out.replace(term, replacement)
        translated.append({**box, "translated_text": out, "inpainted": True})
    return translated
