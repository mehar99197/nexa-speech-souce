use nexaspeech_core::{ffmpeg_compositor, handoff, license_guard, local_ai};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("nexaspeech 1.0.0 (Tauri v2 Sovereign Desktop Core)");
        return;
    }
    if let Some(pos) = args.iter().position(|a| a == "--verify-license") {
        if let Some(token) = args.get(pos + 1) {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            match license_guard::verify_compiled_license_token(token, now) {
                Ok(claims) => {
                    println!("{}", serde_json::to_string(&claims).unwrap_or_default());
                    return;
                }
                Err(err) => {
                    eprintln!("LICENSE_INVALID: {}", err);
                    std::process::exit(2);
                }
            }
        }
    }
    if let Some(pos) = args.iter().position(|a| a == "--handoff") {
        if let Some(uri) = args.get(pos + 1) {
            match handoff::parse_app_handoff_uri(uri) {
                Ok(payload) => {
                    println!("{}", serde_json::to_string(&payload).unwrap_or_default());
                    return;
                }
                Err(err) => {
                    eprintln!("HANDOFF_INVALID: {}", err);
                    std::process::exit(3);
                }
            }
        }
    }

    // Exercise core capability check on CLI boot when built without `tauri-runtime` GUI feature
    let draft = local_ai::synthesize_local_draft_tts("NexaSpeech Desktop Core Ready.", 1.0);
    let fg = ffmpeg_compositor::build_ffmpeg_filtergraph(&ffmpeg_compositor::CompositorSpec {
        resolution: ffmpeg_compositor::ExportResolution::K4,
        aspect_ratio: "16:9".to_string(),
        fps: 60,
        has_overlay_stream: true,
        has_background_music: false,
        music_ducking_db: -14.0,
        acx_audio_mastering: false,
        sign_with_c2pa: true,
    });
    println!(
        "NexaSpeech Studio Desktop Core initialized (words={}, filtergraph_bytes={})",
        draft.word_timestamps.len(),
        fg.len()
    );
}
