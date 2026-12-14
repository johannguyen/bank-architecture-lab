mod api;
mod auth;
mod database;
mod hosted;
mod model;

use std::{env, time::Duration};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    tracing_subscriber::fmt::init();
    let connection = env::var("BANK_SQL_CONNECTION")?;
    let manager = bb8_tiberius::ConnectionManager::build(connection.as_str())?;
    let db = bb8::Pool::builder()
        .max_size(32)
        .connection_timeout(Duration::from_secs(3))
        .build(manager)
        .await?;
    let rail = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()?;
    let rail_url = env::var("BANK_RAIL_URL").unwrap_or_else(|_| "http://rail:8080".into());
    let auth = auth::Auth::from_env()?;
    let demo_pins_enabled = env::var("HostedPayments__DemoPinsEnabled").is_ok_and(|v| v.eq_ignore_ascii_case("true"))
        && env::var("Auth__AllowInsecureMetadata").is_ok_and(|v| v.eq_ignore_ascii_case("true"))
        && env::var("Auth__Issuer").ok().and_then(|v| reqwest::Url::parse(&v).ok())
            .is_some_and(|url| url.scheme()=="http" && url.host_str()==Some("localhost"));
    let app = api::router(api::App {
        demo_pins_enabled,
        db,
        rail,
        rail_url,
        auth,
    });
    let listen = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
    tracing::info!("Rust bank API listening on :8080");
    axum::serve(listen, app)
        .with_graceful_shutdown(shutdown())
        .await?;
    Ok(())
}

async fn shutdown() {
    #[cfg(unix)]
    {
        if let Ok(mut terminate) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = terminate.recv() => {},
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
