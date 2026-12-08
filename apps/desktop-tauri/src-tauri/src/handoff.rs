use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HandoffCallbackPayload {
    pub device_token: Option<String>,
    pub license_jwt: Option<String>,
    pub state: Option<String>,
}

/// Parses `nexaspeech://app-handoff/callback?device_token=ndt_...&state=...` deep links.
pub fn parse_app_handoff_uri(uri: &str) -> Result<HandoffCallbackPayload, &'static str> {
    let trimmed = uri.trim();
    let prefix = "nexaspeech://app-handoff/callback";
    if !trimmed.starts_with(prefix) {
        return Err("unsupported deep-link URI prefix");
    }
    let rest = &trimmed[prefix.len()..];
    let query = rest.strip_prefix('?').unwrap_or("");
    let mut device_token = None;
    let mut license_jwt = None;
    let mut state = None;

    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let mut kv = pair.splitn(2, '=');
        let key = kv.next().unwrap_or("");
        let val = kv.next().unwrap_or("");
        match key {
            "device_token" if val.starts_with("ndt_") => device_token = Some(val.to_string()),
            "license_jwt" if !val.is_empty() => license_jwt = Some(val.to_string()),
            "state" if !val.is_empty() => state = Some(val.to_string()),
            _ => {}
        }
    }

    if device_token.is_none() && license_jwt.is_none() {
        return Err("deep-link callback missing device_token or license_jwt");
    }

    Ok(HandoffCallbackPayload {
        device_token,
        license_jwt,
        state,
    })
}
