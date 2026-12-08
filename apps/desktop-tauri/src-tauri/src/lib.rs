pub mod ffmpeg_compositor;
pub mod handoff;
pub mod license_guard;
pub mod local_ai;

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use ed25519_dalek::{Signer, SigningKey};

    fn sign_test_ed25519_jwt(seed_byte: u8, alg: &str, claims: &serde_json::Value) -> (String, String) {
        let signing_key = SigningKey::from_bytes(&[seed_byte; 32]);
        let pub_hex = hex::encode(signing_key.verifying_key().to_bytes());
        let header = serde_json::json!({ "alg": alg, "typ": "JWT" });
        let h_b64 = URL_SAFE_NO_PAD.encode(header.to_string().as_bytes());
        let p_b64 = URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes());
        let signing_input = format!("{}.{}", h_b64, p_b64);
        let sig = signing_key.sign(signing_input.as_bytes());
        let s_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
        (format!("{}.{}", signing_input, s_b64), pub_hex)
    }

    fn sample_claims(exp: i64) -> serde_json::Value {
        serde_json::json!({
            "iss": "nexaspeech-control",
            "typ": "license",
            "product": "nexaspeech",
            "sub": "user_42",
            "acct": 42,
            "device": "fp_linux_workstation_001",
            "plan": "pro",
            "features": {
                "maxResolution": "4k",
                "customDigitalTwins": true,
                "pvcCloning": true,
                "c2paSigning": true,
                "removeWatermark": true,
                "monthlyCredits": 500000,
                "seats": 3
            },
            "iat": 1_800_000_000,
            "exp": exp
        })
    }

    #[test]
    fn ed25519_guard_accepts_valid_eddsa_token_and_matches_control_api_dev_seed() {
        let (jwt, pub_hex) = sign_test_ed25519_jwt(0x4e, "EdDSA", &sample_claims(1_800_000_900));
        assert_eq!(pub_hex, license_guard::DEV_PUBLIC_KEY_HEX);

        let verified = license_guard::verify_compiled_license_token(&jwt, 1_800_000_100)
            .expect("valid EdDSA token should verify");
        assert_eq!(verified.plan, "pro");
        assert!(license_guard::allows_resolution(&verified, "4k"));
    }

    #[test]
    fn ed25519_guard_rejects_tampered_payload_wrong_alg_and_expired_grace_window() {
        let (jwt, pub_hex) = sign_test_ed25519_jwt(0x4e, "EdDSA", &sample_claims(1_800_000_900));

        // 1. Tampered payload (free -> enterprise)
        let parts: Vec<&str> = jwt.split('.').collect();
        let mut tampered_claims = sample_claims(1_800_000_900);
        tampered_claims["plan"] = serde_json::json!("enterprise");
        let tampered_p = URL_SAFE_NO_PAD.encode(tampered_claims.to_string().as_bytes());
        let tampered_jwt = format!("{}.{}.{}", parts[0], tampered_p, parts[2]);
        assert_eq!(
            license_guard::verify_license_token_with_key(&tampered_jwt, &pub_hex, 1_800_000_100, 900),
            Err(license_guard::LicenseError::SignatureVerificationFailed)
        );

        // 2. Wrong alg (HS256 / none)
        let (hs_jwt, _) = sign_test_ed25519_jwt(0x4e, "HS256", &sample_claims(1_800_000_900));
        assert!(matches!(
            license_guard::verify_license_token_with_key(&hs_jwt, &pub_hex, 1_800_000_100, 900),
            Err(license_guard::LicenseError::InvalidAlgorithm(_))
        ));

        // 3. Within offline grace window passes; beyond grace window fails
        assert!(license_guard::verify_license_token_with_key(&jwt, &pub_hex, 1_800_001_500, 900).is_ok());
        assert!(matches!(
            license_guard::verify_license_token_with_key(&jwt, &pub_hex, 1_800_001_805, 900),
            Err(license_guard::LicenseError::ExpiredToken { .. })
        ));
    }

    #[test]
    fn local_ai_draft_tts_vad_and_single_stem_subtraction_work() {
        let out = local_ai::synthesize_local_draft_tts("[excited] Welcome to NexaSpeech Studio!", 1.0);
        assert_eq!(out.word_timestamps.len(), 4);
        assert_eq!(out.word_timestamps[0].word, "Welcome");
        assert!(out.pcm_samples.len() > 2000);

        let trimmed = local_ai::trim_silence_vad(&out.pcm_samples, out.sample_rate, 0.01);
        assert!(!trimmed.is_empty() && trimmed.len() <= out.pcm_samples.len());

        let mix = vec![0.6_f32, -0.4, 0.25];
        let vocals = vec![0.2_f32, -0.1, 0.25];
        let bgm = local_ai::subtract_vocal_stem(&mix, &vocals).unwrap();
        assert!((bgm[0] - 0.4).abs() < 1e-6);
        assert!((bgm[1] - (-0.3)).abs() < 1e-6);
        assert!(bgm[2].abs() < 1e-6);
    }

    #[test]
    fn ffmpeg_4k_filtergraph_and_real_mux_plus_c2pa_manifest_succeed() {
        let spec = ffmpeg_compositor::CompositorSpec {
            resolution: ffmpeg_compositor::ExportResolution::K4,
            aspect_ratio: "16:9".to_string(),
            fps: 60,
            has_overlay_stream: true,
            has_background_music: true,
            music_ducking_db: -14.0,
            acx_audio_mastering: true,
            sign_with_c2pa: true,
        };
        let fg = ffmpeg_compositor::build_ffmpeg_filtergraph(&spec);
        assert!(fg.contains("scale=3840:2160"));
        assert!(fg.contains("overlay=0:0"));
        assert!(fg.contains("volume=-14.0dB"));
        assert!(fg.contains("loudnorm=I=-20:TP=-3.0:LRA=7"));

        let out_file = std::env::temp_dir().join("nexaspeech_rust_smoke_test.mp4");
        ffmpeg_compositor::run_synthetic_ffmpeg_mux(
            &out_file,
            ffmpeg_compositor::ExportResolution::P720,
        )
        .expect("real ffmpeg sidecar smoke mux should succeed");
        let c2pa = ffmpeg_compositor::build_c2pa_manifest_json(&out_file, "nexa_avatar_iv_quality")
            .expect("C2PA manifest generation should succeed");
        assert!(c2pa.contains("trainedAlgorithmicMedia"));
        let _ = std::fs::remove_file(&out_file);
    }

    #[test]
    fn deep_link_app_handoff_callback_parses_ndt_token() {
        let parsed = handoff::parse_app_handoff_uri(
            "nexaspeech://app-handoff/callback?device_token=ndt_abc123XYZ&state=s99",
        )
        .unwrap();
        assert_eq!(parsed.device_token.as_deref(), Some("ndt_abc123XYZ"));
        assert_eq!(parsed.state.as_deref(), Some("s99"));
    }
}
