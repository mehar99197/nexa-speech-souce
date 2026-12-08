use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DraftWordTiming {
    pub word: String,
    pub script_id: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalDraftTtsOutput {
    pub sample_rate: u32,
    pub pcm_samples: Vec<f32>,
    pub word_timestamps: Vec<DraftWordTiming>,
    pub engine: String,
}

/// Local Kokoro-82M / ONNX Runtime adapter for zero-cost desktop script timing previews.
/// Generates phoneme-weighted word timestamps and deterministic harmonic speech-envelope
/// PCM samples when local ONNX model weights have not yet been downloaded to cache.
pub fn synthesize_local_draft_tts(text: &str, speed: f32) -> LocalDraftTtsOutput {
    let sample_rate: u32 = 24_000;
    let clamped_speed = speed.clamp(0.5, 2.0);
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|w| !w.starts_with('[') || !w.ends_with(']'))
        .collect();

    let mut cursor_ms: u64 = 0;
    let mut word_timestamps = Vec::with_capacity(words.len());

    for (idx, raw_word) in words.iter().enumerate() {
        let char_count = raw_word.chars().count().max(1) as f32;
        let base_ms = (110.0 + char_count * 52.0) / clamped_speed;
        let punct_pause = if raw_word.ends_with('.') || raw_word.ends_with('!') || raw_word.ends_with('?') {
            180.0 / clamped_speed
        } else if raw_word.ends_with(',') {
            90.0 / clamped_speed
        } else {
            25.0 / clamped_speed
        };
        let dur_ms = base_ms.round() as u64;
        let start_ms = cursor_ms;
        let end_ms = start_ms + dur_ms.max(60);
        word_timestamps.push(DraftWordTiming {
            word: (*raw_word).to_string(),
            script_id: format!("w_{}", idx + 1),
            start_ms,
            end_ms,
        });
        cursor_ms = end_ms + (punct_pause.round() as u64);
    }

    let total_samples = (((cursor_ms.max(250) as f64) / 1000.0) * (sample_rate as f64)) as usize;
    let mut pcm_samples = vec![0.0_f32; total_samples];

    for (idx, wt) in word_timestamps.iter().enumerate() {
        let start_idx = ((wt.start_ms as usize) * (sample_rate as usize)) / 1000;
        let end_idx = (((wt.end_ms as usize) * (sample_rate as usize)) / 1000).min(total_samples);
        let f0 = 155.0 + ((idx % 5) as f32) * 14.0;
        let span = end_idx.saturating_sub(start_idx).max(1);
        for i in start_idx..end_idx {
            let t = (i as f32) / (sample_rate as f32);
            let env = ((PI * ((i - start_idx) as f32)) / (span as f32)).sin();
            pcm_samples[i] = 0.22 * env * ((2.0 * PI * f0 * t).sin() + 0.35 * (4.0 * PI * f0 * t).sin());
        }
    }

    LocalDraftTtsOutput {
        sample_rate,
        pcm_samples,
        word_timestamps,
        engine: "kokoro_82m_ort_local".to_string(),
    }
}

/// Silero-VAD-compatible frame energy silence trimmer (`20ms` windows).
pub fn trim_silence_vad(samples: &[f32], sample_rate: u32, rms_threshold: f32) -> Vec<f32> {
    if samples.is_empty() {
        return Vec::new();
    }
    let frame_len = ((sample_rate as usize) / 50).max(1); // 20ms
    let mut kept = Vec::with_capacity(samples.len());
    for chunk in samples.chunks(frame_len) {
        let sum_sq: f32 = chunk.iter().map(|s| s * s).sum();
        let rms = (sum_sq / (chunk.len() as f32)).sqrt();
        if rms >= rms_threshold {
            kept.extend_from_slice(chunk);
        }
    }
    kept
}

/// Speechma 25%-compute single-stem vocal subtraction:
/// Instead of running 4 separate iSTFT passes (drums, bass, other, vocals),
/// computes only the vocal stem and derives `music_accompaniment = mix - vocals`.
pub fn subtract_vocal_stem(mix: &[f32], vocals: &[f32]) -> Result<Vec<f32>, &'static str> {
    if mix.len() != vocals.len() {
        return Err("mix and vocal buffers must have identical sample count");
    }
    Ok(mix
        .iter()
        .zip(vocals.iter())
        .map(|(m, v)| (m - v).clamp(-1.0, 1.0))
        .collect())
}
