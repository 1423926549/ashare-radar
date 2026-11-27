use std::path::PathBuf;

use ashare_server::{resolve_web_dist_dir, start_server, ServerConfig};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "ashare_server=info,ashare_core=info".into()),
        )
        .init();

    let data_dir = PathBuf::from(std::env::var("ASHARE_DATA_DIR").unwrap_or_else(|_| "data".to_string()));
    let host_override = std::env::var("ASHARE_HOST").ok();
    let port_override = std::env::var("ASHARE_PORT").ok().and_then(|s| s.parse().ok());

    let started = start_server(ServerConfig {
        data_dir,
        web_dir: Some(resolve_web_dist_dir()),
        host_override,
        port_override,
        fallback_ephemeral_port: false,
        warm_up_async: false,
    })
    .await?;

    started.join_handle.await??;
    Ok(())
}
