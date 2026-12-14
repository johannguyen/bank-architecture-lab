use std::{
    collections::{HashMap, HashSet},
    env,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::FromRequestParts,
    http::{StatusCode, request::Parts},
    response::{IntoResponse, Response},
};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header,
    jwk::{AlgorithmParameters, JwkSet, KeyAlgorithm},
};
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::api::App;

#[derive(Clone)]
pub struct Auth {
    jwks: reqwest::Url,
    audience: String,
    customer: String,
    clients: HashSet<String>,
    validation: Validation,
    http: reqwest::Client,
    cached: Arc<Mutex<Keys>>,
}

#[derive(Default)]
struct Keys {
    keys: Option<JwkSet>,
    loaded: Option<Instant>,
    attempted: Option<Instant>,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    azp: String,
    typ: String,
    preferred_username: Option<String>,
    sid: Option<serde_json::Value>,
    session_state: Option<serde_json::Value>,
    #[serde(default)]
    resource_access: HashMap<String, ResourceRoles>,
}

#[derive(Deserialize)]
struct ResourceRoles {
    #[serde(default)]
    roles: HashSet<String>,
}

pub struct Caller {
    pub owner: String,
    human: bool,
    roles: HashSet<String>,
}

#[derive(Debug)]
pub struct Rejection(pub StatusCode);

impl IntoResponse for Rejection {
    fn into_response(self) -> Response {
        if self.0 == StatusCode::UNAUTHORIZED {
            return (self.0, [("www-authenticate", "Bearer")]).into_response();
        }
        self.0.into_response()
    }
}

fn unauthorized() -> Rejection {
    Rejection(StatusCode::UNAUTHORIZED)
}

fn valid_identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn merchant_scope(role: &str) -> bool {
    matches!(role, "intents:create" | "intents:read" | "intents:refund" | "intents:payout")
}

fn machine_account(claims: &Claims, audience: &str, roles: &HashSet<String>) -> bool {
    claims.azp != audience
        && valid_identifier(&claims.azp)
        && claims
            .preferred_username
            .as_deref()
            .and_then(|name| name.strip_prefix("service-account-"))
            == Some(claims.azp.as_str())
        && claims.sid.is_none()
        && claims.session_state.is_none()
        && roles.iter().any(|role| merchant_scope(role))
}

impl Auth {
    pub fn from_env() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let issuer = env::var("Auth__Issuer")?;
        let jwks = env::var("Auth__JwksUri")?.parse::<reqwest::Url>()?;
        let public = issuer.parse::<reqwest::Url>()?;
        let http_ok =
            env::var("Auth__AllowInsecureMetadata").is_ok_and(|v| v.eq_ignore_ascii_case("true"));
        for url in [&public, &jwks] {
            if (url.scheme() != "https" && !(http_ok && url.scheme() == "http"))
                || !url.username().is_empty()
                || url.password().is_some()
                || url.host().is_none()
            {
                return Err("Keycloak issuer and JWKS require trusted HTTPS URLs.".into());
            }
        }
        let audience = env::var("Auth__Audience").unwrap_or_else(|_| "bank-api".into());
        let customer = env::var("Auth__CustomerClientId").unwrap_or_else(|_| "bank-web".into());
        let clients = env::var("Auth__ServiceClientIds")
            .unwrap_or_else(|_| "bank-integration".into())
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect::<HashSet<_>>();
        if clients.contains(&customer)
            || clients.contains(&audience)
            || clients.iter().any(|id| !valid_identifier(id))
        {
            return Err(
                "Human, service and resource client IDs must be different and valid.".into(),
            );
        }
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_audience(&[&audience]);
        validation.set_issuer(&[issuer.trim_end_matches('/')]);
        validation.set_required_spec_claims(&["aud", "iss", "exp", "sub"]);
        validation.validate_nbf = true;
        validation.leeway = 10;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            jwks,
            audience,
            customer,
            clients,
            validation,
            http,
            cached: Arc::new(Mutex::new(Keys::default())),
        })
    }

    async fn authenticate(&self, encoded: &str) -> Result<Caller, Rejection> {
        let header = decode_header(encoded).map_err(|_| unauthorized())?;
        if header.alg != Algorithm::RS256 {
            return Err(unauthorized());
        }
        let kid = header
            .kid
            .as_deref()
            .filter(|v| !v.is_empty())
            .ok_or_else(unauthorized)?;
        let key = self.key(kid).await?;
        let mut claims = decode::<Claims>(encoded, &key, &self.validation)
            .map_err(|_| unauthorized())?
            .claims;
        if claims.typ != "Bearer" || !valid_identifier(&claims.sub) {
            return Err(unauthorized());
        }
        let human = claims.azp == self.customer;
        let mut roles = claims
            .resource_access
            .remove(&self.audience)
            .map_or_else(HashSet::new, |r| r.roles);
        let owner = if human {
            format!("user:{}", claims.sub)
        } else if matches!(claims.azp.as_str(), "bank-integration" | "bank-readonly") {
            if !self.clients.contains(&claims.azp) {
                return Err(unauthorized());
            }
            roles.retain(|role| !merchant_scope(role));
            format!("service:{}", claims.azp)
        } else if machine_account(&claims, &self.audience, &roles) {
            roles.retain(|role| merchant_scope(role));
            format!("service:{}", claims.azp)
        } else {
            return Err(unauthorized());
        };
        Ok(Caller { owner, human, roles })
    }

    async fn key(&self, kid: &str) -> Result<DecodingKey, Rejection> {
        // The lock coalesces refreshes. An untrusted kid cannot drive repeated JWKS requests.
        let mut c = self.cached.lock().await;
        let fresh = c
            .loaded
            .is_some_and(|t| t.elapsed() < Duration::from_secs(300));
        let known = c.keys.as_ref().and_then(|keys| keys.find(kid)).is_some();
        let refresh_allowed = c
            .attempted
            .is_none_or(|t| t.elapsed() > Duration::from_secs(5));
        if (!fresh || !known) && refresh_allowed {
            c.attempted = Some(Instant::now());
            let response = self
                .http
                .get(self.jwks.clone())
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
                .map_err(|_| unauthorized())?;
            let next: JwkSet = response.json().await.map_err(|_| unauthorized())?;
            c.keys = Some(next);
            c.loaded = Some(Instant::now());
        }
        if c.loaded
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(300))
        {
            return Err(unauthorized());
        }
        let key = c
            .keys
            .as_ref()
            .and_then(|keys| keys.find(kid))
            .ok_or_else(unauthorized)?;
        if !matches!(key.algorithm, AlgorithmParameters::RSA(_))
            || key
                .common
                .key_algorithm
                .is_some_and(|a| a != KeyAlgorithm::RS256)
        {
            return Err(unauthorized());
        }
        DecodingKey::from_jwk(key).map_err(|_| unauthorized())
    }
}

impl Caller {
    pub fn require(&self, permission: &str) -> Result<(), Rejection> {
        let role = if matches!(permission, "developer" | "merchant-operator" | "simulation-admin") {
            if !self.human {
                return Err(Rejection(StatusCode::FORBIDDEN));
            }
            permission
        } else if self.human {
            "customer"
        } else {
            permission
        };
        if self.roles.contains(role) {
            Ok(())
        } else {
            Err(Rejection(StatusCode::FORBIDDEN))
        }
    }
}

impl FromRequestParts<App> for Caller {
    type Rejection = Rejection;

    async fn from_request_parts(parts: &mut Parts, app: &App) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, token)| scheme.eq_ignore_ascii_case("bearer") && !token.is_empty())
            .map(|(_, token)| token)
            .ok_or_else(unauthorized)?;
        app.auth.authenticate(token).await
    }
}
