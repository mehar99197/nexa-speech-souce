use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};

/// Production Ed25519 public key embedded at compile time from `packaging/license-public-key.txt`.
pub const SHIPPED_PUBLIC_KEY_HEX: &str =
    include_str!("../../../../packaging/license-public-key.txt");

/// Deterministic development/test Ed25519 public key corresponding to seed `[0x4e; 32]` (`'N'`)
/// used by `services/control-api/src/config/licenseKeys.js` in non-hardened local/test runs.
pub const DEV_PUBLIC_KEY_HEX: &str =
    "8e486e8fb79499dba2a789c6b1639d409495233c79e0eaf52e2ea1fc9dbbb73f";

pub const EXPECTED_ISSUER: &str = "nexaspeech-control";
pub const EXPECTED_PRODUCT: &str = "nexaspeech";
pub const DEFAULT_OFFLINE_GRACE_SECS: i64 = 15 * 60; // 15m offline tolerance

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementFeatures {
    pub max_resolution: String,
    pub custom_digital_twins: bool,
    pub pvc_cloning: bool,
    pub c2pa_signing: bool,
    pub remove_watermark: bool,
    pub monthly_credits: u64,
    pub seats: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LicenseClaims {
    pub iss: String,
    pub typ: String,
    pub product: String,
    pub sub: String,
    pub acct: u64,
    pub device: String,
    pub plan: String,
    pub features: EntitlementFeatures,
    pub iat: i64,
    pub exp: i64,
}

#[derive(Debug, Deserialize)]
struct JwtHeader {
    alg: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LicenseError {
    MalformedToken,
    InvalidAlgorithm(String),
    InvalidPublicKey,
    BadSignatureLength,
    SignatureVerificationFailed,
    InvalidIssuer(String),
    InvalidTokenType(String),
    InvalidProduct(String),
    ExpiredToken { exp: i64, now: i64, grace_secs: i64 },
}

impl std::fmt::Display for LicenseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::MalformedToken => write!(f, "malformed Ed25519 license JWT"),
            Self::InvalidAlgorithm(alg) => write!(f, "rejected JWT algorithm '{}': expected EdDSA", alg),
            Self::InvalidPublicKey => write!(f, "invalid 32-byte Ed25519 public key hex"),
            Self::BadSignatureLength => write!(f, "Ed25519 signature must be 64 bytes"),
            Self::SignatureVerificationFailed => write!(f, "Ed25519 signature verification failed"),
            Self::InvalidIssuer(iss) => write!(f, "unexpected issuer '{}'", iss),
            Self::InvalidTokenType(typ) => write!(f, "unexpected token type '{}'", typ),
            Self::InvalidProduct(prod) => write!(f, "unexpected product '{}'", prod),
            Self::ExpiredToken { exp, now, grace_secs } => {
                write!(f, "license expired at {} (now={}, grace={}s)", exp, now, grace_secs)
            }
        }
    }
}

impl std::error::Error for LicenseError {}

pub fn parse_verifying_key(pub_hex: &str) -> Result<VerifyingKey, LicenseError> {
    let bytes = hex::decode(pub_hex.trim()).map_err(|_| LicenseError::InvalidPublicKey)?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| LicenseError::InvalidPublicKey)?;
    VerifyingKey::from_bytes(&arr).map_err(|_| LicenseError::InvalidPublicKey)
}

/// Verifies an offline Ed25519 (`EdDSA`) license JWT against an explicit 32-byte hex public key.
/// Rejects `alg != "EdDSA"`, `iss != "nexaspeech-control"`, `typ != "license"`,
/// `product != "nexaspeech"`, tampered claims, and tokens past `exp + offline_grace_secs`.
pub fn verify_license_token_with_key(
    token: &str,
    pub_key_hex: &str,
    now_unix_secs: i64,
    offline_grace_secs: i64,
) -> Result<LicenseClaims, LicenseError> {
    let parts: Vec<&str> = token.split('.').collect();
    if parts.len() != 3 || parts[0].is_empty() || parts[1].is_empty() || parts[2].is_empty() {
        return Err(LicenseError::MalformedToken);
    }

    let header_bytes = URL_SAFE_NO_PAD
        .decode(parts[0])
        .map_err(|_| LicenseError::MalformedToken)?;
    let header: JwtHeader =
        serde_json::from_slice(&header_bytes).map_err(|_| LicenseError::MalformedToken)?;

    if header.alg != "EdDSA" {
        return Err(LicenseError::InvalidAlgorithm(header.alg));
    }

    let sig_bytes = URL_SAFE_NO_PAD
        .decode(parts[2])
        .map_err(|_| LicenseError::MalformedToken)?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| LicenseError::BadSignatureLength)?;
    let signature = Signature::from_bytes(&sig_arr);

    let verifying_key = parse_verifying_key(pub_key_hex)?;
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    verifying_key
        .verify(signing_input.as_bytes(), &signature)
        .map_err(|_| LicenseError::SignatureVerificationFailed)?;

    let payload_bytes = URL_SAFE_NO_PAD
        .decode(parts[1])
        .map_err(|_| LicenseError::MalformedToken)?;
    let claims: LicenseClaims =
        serde_json::from_slice(&payload_bytes).map_err(|_| LicenseError::MalformedToken)?;

    if claims.iss != EXPECTED_ISSUER {
        return Err(LicenseError::InvalidIssuer(claims.iss));
    }
    if claims.typ != "license" {
        return Err(LicenseError::InvalidTokenType(claims.typ));
    }
    if claims.product != EXPECTED_PRODUCT {
        return Err(LicenseError::InvalidProduct(claims.product));
    }

    let safe_grace = offline_grace_secs.max(0);
    if now_unix_secs > claims.exp.saturating_add(safe_grace) {
        return Err(LicenseError::ExpiredToken {
            exp: claims.exp,
            now: now_unix_secs,
            grace_secs: safe_grace,
        });
    }

    Ok(claims)
}

/// Verifies against the compiled production key, falling back to `DEV_PUBLIC_KEY_HEX`
/// only in debug/test builds so local development pairs seamlessly with `control-api`.
pub fn verify_compiled_license_token(
    token: &str,
    now_unix_secs: i64,
) -> Result<LicenseClaims, LicenseError> {
    match verify_license_token_with_key(
        token,
        SHIPPED_PUBLIC_KEY_HEX,
        now_unix_secs,
        DEFAULT_OFFLINE_GRACE_SECS,
    ) {
        Ok(claims) => Ok(claims),
        Err(prod_err) => {
            if cfg!(any(test, debug_assertions)) {
                verify_license_token_with_key(
                    token,
                    DEV_PUBLIC_KEY_HEX,
                    now_unix_secs,
                    DEFAULT_OFFLINE_GRACE_SECS,
                )
            } else {
                Err(prod_err)
            }
        }
    }
}

pub fn allows_resolution(claims: &LicenseClaims, requested_resolution: &str) -> bool {
    let rank = |r: &str| match r.to_ascii_lowercase().as_str() {
        "720p" => 1,
        "1080p" => 2,
        "2k" => 3,
        "4k" => 4,
        _ => 0,
    };
    let req = rank(requested_resolution);
    let max = rank(&claims.features.max_resolution);
    req > 0 && req <= max
}
