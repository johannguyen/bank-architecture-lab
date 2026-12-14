use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

use crate::auth::{Auth, Caller, Rejection};

use crate::{
    database::{self as sql, Creation, Db, DbError},
    model::{NewAccount, NewTransfer, RailReport},
};

#[derive(Clone)]
pub struct App {
    pub db: Db,
    pub auth: Auth,
    pub demo_pins_enabled: bool,
    pub rail: reqwest::Client,
    pub rail_url: String,
}

type Result = std::result::Result<Response, Error>;

pub struct Error(StatusCode, &'static str);

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<DbError> for Error {
    fn from(value: DbError) -> Self {
        tracing::error!(error = %value, "SQL operation failed");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database operation failed.",
        )
    }
}

impl From<Rejection> for Error {
    fn from(value: Rejection) -> Self {
        Self(value.0, "Bank operation not permitted.")
    }
}

fn bad(message: &'static str) -> Error {
    Error(StatusCode::BAD_REQUEST, message)
}
fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "Not found.")
}
fn unavailable() -> Error {
    Error(
        StatusCode::SERVICE_UNAVAILABLE,
        "Rail outcome unavailable. Check the original transfer.",
    )
}
fn view<T: serde::Serialize>(data: T) -> Response {
    Json(data).into_response()
}

pub fn router(app: App) -> Router {
    Router::new()
        .route(
            "/health/live",
            get(|| async { Json(json!({"status":"ok"})) }),
        )
        .route("/health/ready", get(ready))
        .route("/api/dashboard", get(dashboard))
        .route("/api/admin/simulation", get(simulation))
        .route("/api/accounts", get(accounts).post(insert_account))
        .route("/api/accounts/{number}", get(account))
        .route("/api/transfers", post(submit))
        .route("/api/transfers/{id}", get(find))
        .route("/api/transfers/{id}/return", post(return_transfer))
        .merge(crate::hosted::routes())
        .layer(middleware::from_fn(|req, next: Next| async move {
            let mut response = next.run(req).await;
            response.headers_mut().insert(
                "x-bank-engine",
                axum::http::HeaderValue::from_static("rust"),
            );
            response
        }))
        .with_state(app)
}

async fn ready(State(app): State<App>) -> Response {
    match app.db.get().await {
        Ok(_) => view(json!({"status":"ok"})),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"status":"unavailable"})),
        )
            .into_response(),
    }
}

async fn dashboard(State(app): State<App>, caller: Caller) -> Result {
    caller.require("dashboard:read")?;
    Ok(view(sql::dashboard(&app.db, &caller.owner, false).await?))
}

async fn simulation(State(app): State<App>, caller: Caller) -> Result {
    caller.require("simulation-admin")?;
    Ok(view(sql::dashboard(&app.db, &caller.owner, true).await?))
}

async fn account(State(app): State<App>, caller: Caller, Path(number): Path<i64>) -> Result {
    caller.require("accounts:read")?;
    Ok(view(
        sql::account(&app.db, number, &caller.owner)
            .await?
            .ok_or_else(missing)?,
    ))
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    after: i64,
    #[serde(default)]
    limit: i32,
}
async fn accounts(State(app): State<App>, caller: Caller, Query(page): Query<Page>) -> Result {
    caller.require("accounts:read")?;
    if page.after < 0 || !(0..=100).contains(&page.limit) {
        return Err(bad("Use a nonnegative cursor and a limit of 1–100."));
    }
    let size = if page.limit == 0 { 50 } else { page.limit };
    let mut rows = sql::accounts(&app.db, page.after, size + 1, &caller.owner).await?;
    let next = if rows.len() > size as usize {
        rows.pop();
        rows.last().map(|a| a.account_number)
    } else {
        None
    };
    Ok(view(json!({"accounts":rows,"nextCursor":next})))
}

async fn insert_account(
    State(app): State<App>,
    caller: Caller,
    Json(mut request): Json<NewAccount>,
) -> Result {
    caller.require("accounts:write")?;
    if caller.owner.starts_with("user:") {
        caller.require("simulation-admin")?;
    }
    request.name = request.name.trim().to_owned();
    if request.name.is_empty()
        || request.name.encode_utf16().count() > 80
        || !(0..=100_000_000).contains(&request.starting_amount)
        || !matches!(request.bank.as_str(), "A" | "B")
    {
        return Err(bad(
            "Provide a name (1–80 characters), nonnegative demo balance, and Bank A or B.",
        ));
    }
    let account = sql::insert_account(&app.db, request, &caller.owner).await?;
    Ok((
        StatusCode::CREATED,
        [(
            "location",
            format!("/api/accounts/{}", account.account_number),
        )],
        Json(account),
    )
        .into_response())
}

async fn submit(
    State(app): State<App>,
    caller: Caller,
    headers: HeaderMap,
    Json(request): Json<NewTransfer>,
) -> Result {
    caller.require("transfers:create")?;
    let key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<Uuid>().ok())
        .filter(|v| !v.is_nil())
        .ok_or_else(|| bad("Supply a UUID idempotency key."))?;
    if !(1..=100_000_000).contains(&request.amount)
        || !matches!(request.mode.as_str(), "normal" | "late" | "reject")
        || request.from_account <= 0
        || request.to_account <= 0
        || request.from_account == request.to_account
    {
        return Err(bad(
            "Supply an amount in cents, two different test accounts, and a valid scenario.",
        ));
    }
    if request.mode != "normal" || headers.contains_key("x-lab-fault") {
        caller.require("simulation-admin")?;
    }
    match sql::create(&app.db, key, request, &caller.owner).await? {
        Creation::Conflict(error) => {
            Ok((StatusCode::CONFLICT, Json(json!({"error":error}))).into_response())
        }
        Creation::Accepted(_, false)
            if headers
                .get("x-lab-fault")
                .is_some_and(|h| h == "lose-reply") =>
        {
            Err(Error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Simulated response loss after commit. Retry with the same idempotency key.",
            ))
        }
        Creation::Accepted(id, replayed) => Ok((
            StatusCode::ACCEPTED,
            [("location", format!("/api/transfers/{id}"))],
            Json(json!({"id":id,"replayed":replayed})),
        )
            .into_response()),
    }
}

async fn find(State(app): State<App>, caller: Caller, Path(id): Path<Uuid>) -> Result {
    caller.require("transfers:read")?;
    Ok(view(
        sql::find(&app.db, id, &caller.owner, false)
            .await?
            .ok_or_else(missing)?,
    ))
}

async fn return_transfer(State(app): State<App>, caller: Caller, Path(id): Path<Uuid>) -> Result {
    caller.require("simulation-admin")?;
    let row = sql::find(&app.db, id, &caller.owner, true)
        .await?
        .ok_or_else(missing)?;
    if sql::is_hosted_transfer(&app.db,id).await? {
        return Err(Error(StatusCode::CONFLICT,"Use Booking's refund flow for hosted payments."));
    }
    match row["state"].as_str() {
        Some("Returned") => return Ok(view(row)),
        Some("Settled") => {}
        _ => {
            return Err(Error(
                StatusCode::CONFLICT,
                "Only a settled transfer can be returned.",
            ));
        }
    }
    let resp = app
        .rail
        .post(format!("{}/instructions/{id}/return", app.rail_url))
        .send()
        .await
        .map_err(|_| unavailable())?;
    if matches!(resp.status(), StatusCode::CONFLICT | StatusCode::NOT_FOUND) {
        return Err(Error(
            StatusCode::CONFLICT,
            "The rail could not return this transfer.",
        ));
    }
    let report: RailReport = resp
        .error_for_status()
        .map_err(|_| unavailable())?
        .json()
        .await
        .map_err(|_| unavailable())?;
    if report.id != id || report.state != "Returned" {
        return Err(unavailable());
    }
    sql::apply(&app.db, report).await?;
    Ok(view(
        sql::find(&app.db, id, &caller.owner, true)
            .await?
            .ok_or_else(missing)?,
    ))
}
