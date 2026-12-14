use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    api::App,
    auth::Caller,
    database::{Db, DbError},
};

type Result = std::result::Result<Response, IntentError>;

struct IntentError(StatusCode, &'static str);

impl IntoResponse for IntentError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}

impl From<DbError> for IntentError {
    fn from(error: DbError) -> Self {
        tracing::error!(%error, "Payment intent database operation failed");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Payment lookup or update failed.",
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewIntent {
    amount: i64,
    currency: String,
    booking_reference: Uuid,
    return_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Approval {
    from_account: i64,
    pin: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payout {
    host_account: i64,
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/payment-intents", post(create))
        .route("/api/payment-intents/{id}", get(details))
        .route("/api/payment-intents/{id}/authorize", post(approve))
        .route("/api/payment-intents/{id}/decline", post(decline))
        .route("/api/payment-intents/{id}/refund", post(refund))
        .route("/api/payment-intents/{id}/payout", post(payout))
        .route("/api/payment-intents/{id}/disposition", get(disposition))
}

fn not_found() -> IntentError {
    IntentError(StatusCode::NOT_FOUND, "Payment request not found.")
}

fn forbidden() -> IntentError {
    IntentError(StatusCode::FORBIDDEN, "Bank operation not permitted.")
}

async fn read(
    db: &Db,
    id: Uuid,
    owner: &str,
    human: bool,
) -> std::result::Result<Option<Value>, DbError> {
    let row = db
        .get()
        .await?
        .query(
            "EXEC dbo.ReadPaymentIntent @P1,@P2,@P3",
            &[&id, &owner, &human],
        )
        .await?
        .into_row()
        .await?;
    if let Some(raw) = row.as_ref().and_then(|r| r.get::<&str, _>(0)) {
        return Ok(Some(serde_json::from_str(raw)?));
    }
    Ok(None)
}

async fn is_merchant(db:&Db,owner:&str) -> std::result::Result<bool,DbError> {
    let row=db.get().await?.query("EXEC dbo.IsPaymentMerchant @P1", &[&owner])
        .await?.into_row().await?.ok_or("Merchant lookup returned no result")?;
    row.try_get::<bool,_>(0)?.ok_or_else(||"Merchant registration flag is null".into())
}

async fn details(State(app): State<App>, caller: Caller, Path(id): Path<Uuid>) -> Result {
    caller.require("intents:read").map_err(|_| forbidden())?;
    let human = caller.owner.starts_with("user:");
    if !human && !is_merchant(&app.db,&caller.owner).await? { return Err(forbidden()); }
    let payload = read(&app.db, id, &caller.owner, human)
        .await?
        .ok_or_else(not_found)?;
    Ok(([("cache-control", "no-store")], Json(payload)).into_response())
}

async fn create(
    State(app): State<App>,
    caller: Caller,
    headers: HeaderMap,
    Json(data): Json<NewIntent>,
) -> Result {
    if !caller.owner.starts_with("service:") {
        return Err(forbidden());
    }
    caller.require("intents:create").map_err(|_| forbidden())?;
    let key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<Uuid>().ok())
        .filter(|v| !v.is_nil());
    let Some(key) = key.filter(|_| {
        !data.booking_reference.is_nil()
            && data.currency == "EUR"
            && (1..=100_000_000).contains(&data.amount)
            && data.return_url.as_ref().is_none_or(|uri| uri.encode_utf16().count()<=400)
    }) else {
        return Err(IntentError(
            StatusCode::BAD_REQUEST,
            "A reference UUID, idempotency UUID, integer cents and EUR are required. Return URLs cannot exceed 400 characters.",
        ));
    };
    let (status, id, error) = {
        let mut conn = app
            .db
            .get()
            .await
            .map_err(|e| IntentError::from(Box::new(e) as DbError))?;
        let row = conn
            .query(
                "EXEC dbo.CreatePaymentIntent @P1,@P2,@P3,@P4,@P5,@P6",
                &[
                    &key,
                    &data.amount,
                    &data.currency,
                    &data.booking_reference,
                    &caller.owner,
                    &data.return_url.as_deref(),
                ],
            )
            .await
            .map_err(|e| IntentError::from(Box::new(e) as DbError))?
            .into_row()
            .await
            .map_err(|e| IntentError::from(Box::new(e) as DbError))?
            .ok_or(IntentError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Payment creation returned no result.",
            ))?;
        (row.get::<i32, _>(0), row.get::<Uuid, _>(1),row.get::<&str,_>(2).map(str::to_owned))
    };
    if let Some(code @ (400 | 403 | 409))=status {
        let code=StatusCode::from_u16(code as u16).expect("known intent error status");
        return Ok((code,Json(json!({"error":error}))).into_response());
    }
    let id = id.ok_or_else(not_found)?;
    let payload = read(&app.db, id, &caller.owner, false)
        .await?
        .ok_or_else(not_found)?;
    let code = if status == Some(201) {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        code,
        [("location", format!("/api/payment-intents/{id}"))],
        Json(payload),
    )
        .into_response())
}

async fn approve(
    State(app): State<App>,
    caller: Caller,
    Path(id): Path<Uuid>,
    Json(approval): Json<Approval>,
) -> Result {
    if approval.from_account <= 0 || approval.pin.as_deref().is_some_and(|pin| pin.len()!=4 || !pin.bytes().all(|n| n.is_ascii_digit())) {
        return Err(IntentError(
            StatusCode::BAD_REQUEST,
            "Choose a source account and enter a four-digit demo PIN if required.",
        ));
    }
    decide(app, caller, id, approval.from_account, false,approval.pin.as_deref()).await
}

async fn decline(State(app): State<App>, caller: Caller, Path(id): Path<Uuid>) -> Result {
    decide(app, caller, id, 0, true,None).await
}

async fn decide(app: App, caller: Caller, id: Uuid, source: i64, decline: bool, pin:Option<&str>) -> Result {
    if !caller.owner.starts_with("user:") {
        return Err(forbidden());
    }
    caller
        .require("intents:authorize")
        .map_err(|_| forbidden())?;
    let (status, error) = {
        let mut conn = app
            .db
            .get()
            .await
            .map_err(|e| IntentError::from(Box::new(e) as DbError))?;
        let row = conn
            .query(
                "EXEC dbo.DecidePaymentIntent @P1,@P2,@P3,@P4,@P5,@P6",
                &[&id, &caller.owner, &source, &decline,&pin,&app.demo_pins_enabled],
            )
            .await
            .map_err(|e| IntentError::from(Box::new(e) as DbError))?
            .into_row()
            .await
            .map_err(|e| IntentError::from(Box::new(e) as DbError))?
            .ok_or(IntentError(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Payment decision returned no result.",
            ))?;
        (
            row.get::<i32, _>(0),
            row.get::<&str, _>(1).map(str::to_owned),
        )
    };
    match status {
        Some(403)=>Ok((StatusCode::FORBIDDEN,Json(json!({"error":error}))).into_response()),
        Some(404)=>Err(not_found()),
        Some(409)=>Ok((StatusCode::CONFLICT,Json(json!({"error":error.unwrap_or_else(||"Payment approval could not be completed.".into())}))).into_response()),
        Some(200)=>Ok(Json(read(&app.db,id,&caller.owner,true).await?.ok_or_else(not_found)?).into_response()),
        _=>Err(IntentError(StatusCode::INTERNAL_SERVER_ERROR,"Unrecognized payment decision result.")),
    }
}

fn require_checkout(caller: &Caller,scope: &str) -> std::result::Result<(),IntentError> {
    if !caller.owner.starts_with("service:") { return Err(forbidden()); }
    caller.require(scope).map_err(|_| forbidden())
}

async fn read_disposition(db:&Db,id:Uuid,owner:&str) -> std::result::Result<Option<Value>,DbError> {
    let row=db.get().await?.query("EXEC dbo.ReadPaymentIntentDisposition @P1,@P2",&[&id,&owner])
        .await?.into_row().await?;
    row.as_ref().and_then(|r| r.get::<&str,_>(0)).map(serde_json::from_str)
        .transpose().map_err(Into::into)
}

async fn disposition(State(app):State<App>,caller:Caller,Path(id):Path<Uuid>) -> Result {
    require_checkout(&caller,"intents:read")?;
    if !is_merchant(&app.db,&caller.owner).await? { return Err(forbidden()); }
    let row=read_disposition(&app.db,id,&caller.owner).await?.ok_or_else(not_found)?;
    Ok(([("cache-control","no-store")],Json(row)).into_response())
}

async fn refund(State(app):State<App>,caller:Caller,Path(id):Path<Uuid>,headers:HeaderMap) -> Result {
    require_checkout(&caller,"intents:refund")?;
    create_disposition(app,caller,id,headers,"Refund",None).await
}

async fn payout(State(app):State<App>,caller:Caller,Path(id):Path<Uuid>,headers:HeaderMap,Json(data):Json<Payout>) -> Result {
    require_checkout(&caller,"intents:payout")?;
    if data.host_account<=0 {
        return Err(IntentError(StatusCode::BAD_REQUEST,"An eligible host account is required."));
    }
    create_disposition(app,caller,id,headers,"Payout",Some(data.host_account)).await
}

async fn create_disposition(app:App,caller:Caller,id:Uuid,headers:HeaderMap,kind:&str,host:Option<i64>) -> Result {
    let key=headers.get("idempotency-key").and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<Uuid>().ok()).filter(|v| !v.is_nil())
        .ok_or(IntentError(StatusCode::BAD_REQUEST,"Use a UUID Idempotency-Key."))?;
    let (status,error)=write_disposition(&app.db,id,&caller.owner,key,kind,host).await?;
    match status {
        403 => Err(forbidden()),
        404 => Err(not_found()),
        409 => Ok((StatusCode::CONFLICT,Json(json!({"error":error.unwrap_or_else(||"Payment disposition could not be completed.".into())}))).into_response()),
        200|202 => {
            let code=if status==202 {StatusCode::ACCEPTED} else {StatusCode::OK};
            let row=read_disposition(&app.db,id,&caller.owner).await?.ok_or_else(not_found)?;
            Ok((code,[("location",format!("/api/payment-intents/{id}/disposition"))],Json(row)).into_response())
        },
        _ => Err(IntentError(StatusCode::INTERNAL_SERVER_ERROR,"Unrecognized payment disposition result."))
    }
}

async fn write_disposition(db:&Db,id:Uuid,owner:&str,key:Uuid,kind:&str,host:Option<i64>)
    -> std::result::Result<(i32,Option<String>),DbError> {
    let row=db.get().await?.query("EXEC dbo.CreatePaymentIntentDisposition @P1,@P2,@P3,@P4,@P5",
        &[&id,&owner,&key,&kind,&host]).await?.into_row().await?
        .ok_or("Payment disposition returned no row")?;
    Ok((row.try_get::<i32,_>(0)?.ok_or("Payment disposition status was null")?,
        row.try_get::<&str,_>(1)?.map(str::to_owned)))
}
