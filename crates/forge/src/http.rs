//! HTTP seam. Production uses reqwest; tests inject canned responses.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use gitmur_model::model::ForgeKind;
use gitmur_model::{Error, Result};

use crate::timefmt;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: Method,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
}

impl HttpRequest {
    pub fn new(method: Method, url: impl Into<String>) -> Self {
        Self { method, url: url.into(), headers: Vec::new(), body: None }
    }

    pub fn get(url: impl Into<String>) -> Self {
        Self::new(Method::Get, url)
    }

    /// Replaces any earlier header of the same name.
    pub fn header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.retain(|(k, _)| !k.eq_ignore_ascii_case(name));
        self.headers.push((name.to_string(), value.into()));
        self
    }

    pub fn json(mut self, body: &serde_json::Value) -> Self {
        self.headers.push(("Content-Type".into(), "application/json".into()));
        self.body = Some(body.to_string());
        self
    }
}

#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    /// Header names lower-cased.
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl HttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn json<T: DeserializeOwned>(&self) -> Result<T> {
        serde_json::from_str(&self.body)
            .map_err(|e| Error::Forge(format!("unexpected response from the forge: {e}")))
    }
}

/// `Err` carries a user-readable network failure (offline, DNS, timeout, TLS).
pub trait Transport: Send + Sync {
    fn send(&self, req: HttpRequest) -> BoxFuture<'_, std::result::Result<HttpResponse, String>>;
}

pub struct ReqwestTransport {
    client: std::result::Result<reqwest::Client, String>,
}

impl ReqwestTransport {
    /// Client construction failures (TLS setup) surface on the first request instead of here.
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .user_agent("Gitmur")
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("could not initialise the HTTP client: {e}"));
        Self { client }
    }
}

impl Default for ReqwestTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl Transport for ReqwestTransport {
    fn send(&self, req: HttpRequest) -> BoxFuture<'_, std::result::Result<HttpResponse, String>> {
        Box::pin(async move {
            let client = self.client.as_ref().map_err(Clone::clone)?;
            let method = match req.method {
                Method::Get => reqwest::Method::GET,
                Method::Post => reqwest::Method::POST,
                Method::Put => reqwest::Method::PUT,
                Method::Patch => reqwest::Method::PATCH,
                Method::Delete => reqwest::Method::DELETE,
            };
            let mut builder = client.request(method, &req.url);
            for (k, v) in &req.headers {
                builder = builder.header(k.as_str(), v.as_str());
            }
            if let Some(body) = req.body {
                builder = builder.body(body);
            }
            let resp = builder.send().await.map_err(describe_reqwest_error)?;
            let status = resp.status().as_u16();
            let headers = resp
                .headers()
                .iter()
                .filter_map(|(k, v)| Some((k.as_str().to_string(), v.to_str().ok()?.to_string())))
                .collect();
            let body = resp.text().await.map_err(describe_reqwest_error)?;
            Ok(HttpResponse { status, headers, body })
        })
    }
}

fn describe_reqwest_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "the request timed out".into()
    } else if e.is_connect() {
        "could not reach the server; check your connection".into()
    } else {
        e.without_url().to_string()
    }
}

/// A transport plus the forge it talks to; turns failures into actionable errors.
#[derive(Clone)]
pub struct Api {
    transport: Arc<dyn Transport>,
    kind: ForgeKind,
}

impl Api {
    pub fn new(transport: Arc<dyn Transport>, kind: ForgeKind) -> Self {
        Self { transport, kind }
    }

    pub fn kind(&self) -> ForgeKind {
        self.kind
    }

    /// Sends the request and returns any HTTP status untouched.
    pub async fn raw(&self, req: HttpRequest) -> Result<HttpResponse> {
        self.transport.send(req).await.map_err(Error::Network)
    }

    /// Sends the request and maps non-2xx to an error described by `what`.
    pub async fn call(&self, req: HttpRequest, what: &str) -> Result<HttpResponse> {
        let resp = self.raw(req).await?;
        if resp.is_success() { Ok(resp) } else { Err(map_status(self.kind, &resp, what)) }
    }

    pub async fn json<T: DeserializeOwned>(&self, req: HttpRequest, what: &str) -> Result<T> {
        self.call(req, what).await?.json()
    }
}

pub fn forge_name(kind: ForgeKind) -> &'static str {
    match kind {
        ForgeKind::Github => "GitHub",
        ForgeKind::Bitbucket => "Bitbucket",
    }
}

/// Best-effort human message from a forge error body.
pub fn error_message(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let msg = v
        .get("message")
        .and_then(|m| m.as_str())
        .or_else(|| v.pointer("/error/message").and_then(|m| m.as_str()))?;
    let msg = msg.trim();
    (!msg.is_empty()).then(|| msg.to_string())
}

pub fn map_status(kind: ForgeKind, resp: &HttpResponse, what: &str) -> Error {
    let name = forge_name(kind);
    let detail = error_message(&resp.body);
    match resp.status {
        401 => Error::Forge(match kind {
            ForgeKind::Github => "GitHub token was rejected; update it in Settings".to_string(),
            ForgeKind::Bitbucket => {
                "Bitbucket credentials were rejected; check the email and API token in Settings".to_string()
            }
        }),
        403 | 429 if is_rate_limited(resp) => {
            let reset = resp
                .header("x-ratelimit-reset")
                .and_then(|v| v.parse::<i64>().ok())
                .map(|ts| format!("; resets at {}", timefmt::clock_utc(ts)))
                .or_else(|| {
                    resp.header("retry-after")
                        .and_then(|v| v.parse::<i64>().ok())
                        .map(|s| format!("; retry in {s} seconds"))
                })
                .unwrap_or_default();
            Error::Forge(format!("{name} rate limit reached{reset}"))
        }
        403 => Error::Forge(format!(
            "{name} denied access to {what}; the token may lack permission (or needs SSO authorization){}",
            detail.map(|d| format!(": {d}")).unwrap_or_default()
        )),
        404 => Error::NotFound(format!("{what} was not found, or the token has no access to it")),
        500..=599 => Error::Forge(format!("{name} is having problems (HTTP {}); try again shortly", resp.status)),
        status => Error::Forge(format!(
            "{name} rejected {what} (HTTP {status}){}",
            detail.map(|d| format!(": {d}")).unwrap_or_default()
        )),
    }
}

fn is_rate_limited(resp: &HttpResponse) -> bool {
    resp.status == 429
        || resp.header("x-ratelimit-remaining") == Some("0")
        || resp.header("retry-after").is_some()
        || resp.body.to_ascii_lowercase().contains("rate limit")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resp(status: u16, headers: &[(&str, &str)], body: &str) -> HttpResponse {
        HttpResponse {
            status,
            headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            body: body.into(),
        }
    }

    #[test]
    fn maps_unauthorized() {
        let e = map_status(ForgeKind::Github, &resp(401, &[], "{}"), "x");
        assert_eq!(e.to_string(), "forge api: GitHub token was rejected; update it in Settings");
    }

    #[test]
    fn maps_rate_limit_with_reset_time() {
        let r = resp(403, &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "1772615730")], "{}");
        let msg = map_status(ForgeKind::Github, &r, "x").to_string();
        assert!(msg.contains("rate limit") && msg.contains("09:15 UTC"), "{msg}");
    }

    #[test]
    fn maps_not_found_and_forbidden() {
        let nf = map_status(ForgeKind::Github, &resp(404, &[], "{}"), "acme/widgets");
        assert!(matches!(nf, Error::NotFound(m) if m.contains("acme/widgets")));
        let f = map_status(ForgeKind::Github, &resp(403, &[], r#"{"message":"Resource protected by SSO"}"#), "pulls");
        assert!(f.to_string().contains("SSO"));
    }

    #[test]
    fn extracts_both_error_shapes() {
        assert_eq!(error_message(r#"{"message":"a"}"#).as_deref(), Some("a"));
        assert_eq!(error_message(r#"{"error":{"message":"b"}}"#).as_deref(), Some("b"));
        assert_eq!(error_message("not json"), None);
    }
}
