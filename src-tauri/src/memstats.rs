//! Periodic process memory sampler for diagnostics.
//!
//! Spawns a tokio task that logs RSS and virtual size every `INTERVAL`.
//! Lines are tagged `[MEM]` so you can grep them out of the Tauri
//! dev log next to the transcription queue and buffer counters.

use std::time::Duration;

use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

const INTERVAL: Duration = Duration::from_secs(5);

#[expect(clippy::cast_precision_loss, reason = "a log line needs no more than a tenth of a megabyte")]
fn megabytes(bytes: u64) -> f64 {
    bytes as f64 / 1024.0 / 1024.0
}

pub fn spawn() {
    tauri::async_runtime::spawn(async move {
        let pid = Pid::from_u32(std::process::id());
        let mut sys = System::new();
        let refresh = ProcessRefreshKind::nothing().with_memory();

        loop {
            sys.refresh_processes_specifics(
                ProcessesToUpdate::Some(&[pid]),
                true,
                refresh,
            );

            if let Some(proc_) = sys.process(pid) {
                let rss = megabytes(proc_.memory());
                let virt = megabytes(proc_.virtual_memory());
                log::info!("[MEM] rss={rss:.1}MB virt={virt:.0}MB");
            }

            tokio::time::sleep(INTERVAL).await;
        }
    });
}
