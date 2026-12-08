use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ExportResolution {
    #[serde(rename = "720p")]
    P720,
    #[serde(rename = "1080p")]
    P1080,
    #[serde(rename = "2k")]
    K2,
    #[serde(rename = "4k")]
    K4,
}

impl ExportResolution {
    pub fn dimensions(&self, aspect_ratio: &str) -> (u32, u32) {
        let (base_w, base_h) = match self {
            Self::P720 => (1280, 720),
            Self::P1080 => (1920, 1080),
            Self::K2 => (2560, 1440),
            Self::K4 => (3840, 2160),
        };
        match aspect_ratio {
            "9:16" => (base_h, base_w),
            "1:1" => (base_h, base_h),
            _ => (base_w, base_h),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompositorSpec {
    pub resolution: ExportResolution,
    pub aspect_ratio: String,
    pub fps: u32,
    pub has_overlay_stream: bool,
    pub has_background_music: bool,
    pub music_ducking_db: f32,
    pub acx_audio_mastering: bool,
    pub sign_with_c2pa: bool,
}

/// Builds the deterministic FFmpeg filter_complex graph for up to true 4K (`3840x2160`)
/// video + Hyperframes RGBA overlay + ducked background music + ACX loudness mastering.
pub fn build_ffmpeg_filtergraph(spec: &CompositorSpec) -> String {
    let (w, h) = spec.resolution.dimensions(&spec.aspect_ratio);
    let mut filters = Vec::new();

    if spec.has_overlay_stream {
        filters.push(format!(
            "[0:v]scale={w}:{h}:flags=lanczos,fps={fps}[base];[1:v]scale={w}:{h}:flags=lanczos[ovr];[base][ovr]overlay=0:0:format=auto[vout]",
            w = w,
            h = h,
            fps = spec.fps
        ));
    } else {
        filters.push(format!(
            "[0:v]scale={w}:{h}:flags=lanczos,fps={fps}[vout]",
            w = w,
            h = h,
            fps = spec.fps
        ));
    }

    let voice_input_idx = if spec.has_overlay_stream { 2 } else { 1 };
    let music_input_idx = voice_input_idx + 1;

    if spec.has_background_music {
        let duck = spec.music_ducking_db.clamp(-36.0, 0.0);
        if spec.acx_audio_mastering {
            filters.push(format!(
                "[{v}:a]highpass=f=80[voice];[{m}:a]volume={duck:.1}dB[bgm];[voice][bgm]amix=inputs=2:duration=first,loudnorm=I=-20:TP=-3.0:LRA=7[aout]",
                v = voice_input_idx,
                m = music_input_idx,
                duck = duck
            ));
        } else {
            filters.push(format!(
                "[{v}:a]anull[voice];[{m}:a]volume={duck:.1}dB[bgm];[voice][bgm]amix=inputs=2:duration=first[aout]",
                v = voice_input_idx,
                m = music_input_idx,
                duck = duck
            ));
        }
    } else if spec.acx_audio_mastering {
        filters.push(format!(
            "[{v}:a]highpass=f=80,loudnorm=I=-20:TP=-3.0:LRA=7[aout]",
            v = voice_input_idx
        ));
    } else {
        filters.push(format!("[{v}:a]anull[aout]", v = voice_input_idx));
    }

    filters.join(";")
}

/// Generates a deterministic C2PA provenance manifest JSON structure hashed over the rendered file.
pub fn build_c2pa_manifest_json(media_path: &Path, model_id: &str) -> Result<String, String> {
    let bytes = std::fs::read(media_path).map_err(|e| format!("failed to read media: {}", e))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let digest_hex = hex::encode(hasher.finalize());

    let manifest = serde_json::json!({
        "claim_generator": "NexaSpeech Studio Desktop/1.0.0 (c2pa-v2)",
        "alg": "Ed25519",
        "asset_sha256": digest_hex,
        "assertions": [
            {
                "label": "c2pa.actions",
                "data": {
                    "actions": [
                        {
                            "action": "c2pa.created",
                            "digitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
                            "softwareAgent": format!("NexaSpeech ({})", model_id)
                        }
                    ]
                }
            }
        ]
    });

    serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())
}

/// Executes local `/usr/bin/ffmpeg` synthetic smoke render to verify sidecar availability and MP4 muxing.
pub fn run_synthetic_ffmpeg_mux(output_mp4: &Path, resolution: ExportResolution) -> Result<(), String> {
    let (w, h) = resolution.dimensions("16:9");
    let size_arg = format!("{}x{}", w, h);
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c=0x0f172a:s={}:d=0.25:r=24", size_arg),
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=0.25",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-shortest",
        ])
        .arg(output_mp4)
        .output()
        .map_err(|e| format!("failed to invoke ffmpeg: {}", e))?;

    if !status.status.success() {
        return Err(format!(
            "ffmpeg exited with failure: {}",
            String::from_utf8_lossy(&status.stderr)
        ));
    }
    Ok(())
}
