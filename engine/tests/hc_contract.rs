//! Runs against the real bundled hc (scripts/fetch-hc.sh), session `rinne-test`.
use rinne_engine::hc_client::{HcClient, StreamEvent};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::mpsc::UnboundedReceiver;

fn bin() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../app/src-tauri/bin/hc")
}

async fn read_until(rx: &mut UnboundedReceiver<StreamEvent>, needle: &[u8], secs: u64) -> bool {
    let mut seen = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
    while let Ok(Some(ev)) = tokio::time::timeout_at(deadline, rx.recv()).await {
        if let StreamEvent::Data(b) = ev {
            seen.extend(b);
            if seen.windows(needle.len()).any(|w| w == needle) {
                return true;
            }
        }
    }
    false
}

async fn read_bytes(rx: &mut UnboundedReceiver<StreamEvent>, want: usize, secs: u64) -> bool {
    let mut n = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
    while let Ok(Some(ev)) = tokio::time::timeout_at(deadline, rx.recv()).await {
        if let StreamEvent::Data(b) = ev {
            n += b.len();
            if n >= want {
                return true;
            }
        }
    }
    false
}

#[tokio::test]
async fn run_attach_type_resize_flood_kill() -> anyhow::Result<()> {
    let hc = HcClient::connect(&bin(), "rinne-test").await?;
    // A failed earlier run leaves its terminals behind; names must be free.
    for t in hc.list().await? {
        if matches!(t.name.as_deref(), Some("contract" | "flood")) {
            hc.kill(&t.address).await?;
        }
    }
    let argv: Vec<String> = vec!["/bin/sh".into(), "-c".into(), "echo RINNE_OK=$RINNE_PROBE; cat".into()];
    let labels = HashMap::from([("session".to_string(), "contract".to_string())]);
    let env = HashMap::from([("RINNE_PROBE".to_string(), "yes".to_string())]);
    let t = hc.run("contract", &argv, Path::new("/tmp"), &labels, &env).await?;
    assert_eq!(t.labels.get("session").map(String::as_str), Some("contract"));
    assert!(hc.list().await?.iter().any(|x| x.address == t.address));

    let (ch, mut rx) = hc.attach(&t.address, 100, 30).await?;
    assert!(read_until(&mut rx, b"RINNE_OK=yes", 5).await, "first paint");
    hc.write(ch, b"ping\n").await?;
    assert!(read_until(&mut rx, b"ping", 5).await, "echo of typed input");
    hc.resize(ch, 80, 24).await?;
    hc.detach(ch).await?;

    // Output must keep flowing past hc's initial 256 KiB window (CREDIT handling).
    let y = hc.run("flood", &["/usr/bin/yes".into()], Path::new("/tmp"), &HashMap::new(), &HashMap::new()).await?;
    let (ch2, mut rx2) = hc.attach(&y.address, 100, 30).await?;
    assert!(read_bytes(&mut rx2, 1_000_000, 10).await, "flood past 1 MB");
    hc.detach(ch2).await?;

    hc.kill(&y.address).await?;
    hc.kill(&t.address).await?;
    let left = hc.list().await?;
    assert!(!left.iter().any(|x| x.address == t.address || x.address == y.address));
    hc.stop_server().await?; // no hc server left behind by the test
    Ok(())
}

#[tokio::test]
async fn missing_binary_names_the_path() {
    let err = HcClient::connect(Path::new("/nonexistent/hc"), "rinne-test").await.err().expect("must fail");
    assert!(format!("{err:#}").contains("/nonexistent/hc"), "{err:#}");
}
