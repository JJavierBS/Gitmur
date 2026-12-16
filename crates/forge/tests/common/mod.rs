#![allow(dead_code)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use gitmur_forge::{BoxFuture, Forges, HttpRequest, HttpResponse, MemorySecrets, Method, Platform, Store, Transport};
use gitmur_model::model::{ForgeKind, ForgeRepo};

pub fn fixture(name: &str) -> String {
    let path = format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

struct Route {
    method: Method,
    url_contains: String,
    body_contains: Option<String>,
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

#[derive(Default)]
pub struct Fake {
    routes: Mutex<Vec<Route>>,
    pub requests: Mutex<Vec<HttpRequest>>,
    offline: AtomicBool,
}

impl Fake {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn route(&self, method: Method, url: &str, body_contains: Option<&str>, status: u16, body: String) {
        self.route_with_headers(method, url, body_contains, status, &[], body);
    }

    pub fn route_with_headers(
        &self,
        method: Method,
        url: &str,
        body_contains: Option<&str>,
        status: u16,
        headers: &[(&str, &str)],
        body: String,
    ) {
        self.routes.lock().unwrap().insert(
            0,
            Route {
                method,
                url_contains: url.into(),
                body_contains: body_contains.map(Into::into),
                status,
                headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
                body,
            },
        );
    }

    pub fn set_offline(&self, v: bool) {
        self.offline.store(v, Ordering::SeqCst);
    }

    pub fn sent(&self) -> Vec<HttpRequest> {
        self.requests.lock().unwrap().clone()
    }

    pub fn header_of(req: &HttpRequest, name: &str) -> Option<String> {
        req.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.clone())
    }
}

impl Transport for Fake {
    fn send(&self, req: HttpRequest) -> BoxFuture<'_, Result<HttpResponse, String>> {
        Box::pin(async move {
            self.requests.lock().unwrap().push(req.clone());
            if self.offline.load(Ordering::SeqCst) {
                return Err("could not reach the server; check your connection".into());
            }
            let routes = self.routes.lock().unwrap();
            let hit = routes.iter().find(|r| {
                r.method == req.method
                    && req.url.contains(&r.url_contains)
                    && r.body_contains.as_ref().is_none_or(|b| req.body.as_deref().unwrap_or("").contains(b))
            });
            match hit {
                Some(r) => Ok(HttpResponse { status: r.status, headers: r.headers.clone(), body: r.body.clone() }),
                None => Ok(HttpResponse {
                    status: 599,
                    headers: vec![],
                    body: format!("{{\"message\":\"no fake route for {:?} {}\"}}", req.method, req.url),
                }),
            }
        })
    }
}

pub struct Env {
    pub forges: Forges,
    pub fake: Arc<Fake>,
    pub store: Arc<Store>,
    pub secrets: Arc<MemorySecrets>,
}

pub fn env_with(env_vars: &'static [(&'static str, &'static str)], gh: Option<&'static str>) -> Env {
    let fake = Fake::new();
    let store = Arc::new(Store::open_in_memory().unwrap());
    let secrets = Arc::new(MemorySecrets::default());
    let platform = Platform {
        secrets: secrets.clone(),
        env: Arc::new(move |k| env_vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string())),
        gh_token: Arc::new(move || gh.map(String::from)),
    };
    let forges = Forges::with_parts(store.clone(), fake.clone(), platform);
    Env { forges, fake, store, secrets }
}

pub fn env() -> Env {
    env_with(&[], None)
}

pub fn gh_repo() -> ForgeRepo {
    ForgeRepo { kind: ForgeKind::Github, owner: "acme".into(), repo: "widgets".into() }
}

pub fn bb_repo() -> ForgeRepo {
    ForgeRepo { kind: ForgeKind::Bitbucket, owner: "acme".into(), repo: "widgets".into() }
}

pub async fn github_login(e: &Env) {
    e.fake.route(Method::Get, "api.github.com/user", None, 200, fixture("github_user.json"));
    e.forges.set_token(ForgeKind::Github, "", "ghp_secret").await.unwrap();
}

pub async fn bitbucket_login(e: &Env) {
    e.fake.route(Method::Get, "api.bitbucket.org/2.0/user", None, 200, fixture("bitbucket_user.json"));
    e.forges.set_token(ForgeKind::Bitbucket, "me@example.com", "bbtok").await.unwrap();
}
