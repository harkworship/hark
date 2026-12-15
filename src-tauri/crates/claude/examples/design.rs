//! Runs one design request from a file, for trying prompts on real decks.
//!
//! `design <request.json> <data dir> <reply.json>`
//!
//! Build it with `HARK_CLAUDE_KEY` unset, then run the binary itself with the
//! key in the environment. Passing the key through cargo records it in the
//! shared target folder's fingerprints.

use std::path::Path;
use std::time::Instant;

use hark_claude::{design, DesignRequest};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, request, data_dir, reply] = args.as_slice() else {
        eprintln!("usage: design <request.json> <data dir> <reply.json>");
        std::process::exit(2);
    };
    let req: DesignRequest =
        serde_json::from_str(&std::fs::read_to_string(request).expect("read the request"))
            .expect("parse the request");
    let started = Instant::now();
    match design(req, Path::new(data_dir), |e| eprintln!("{e:?}")).await {
        Ok(out) => {
            std::fs::write(reply, &out.text).expect("write the reply");
            eprintln!(
                "done in {:.1}s, {} in, {} out",
                started.elapsed().as_secs_f32(),
                out.usage.input_tokens,
                out.usage.output_tokens
            );
        }
        Err(e) => {
            eprintln!("failed: {e:?}");
            std::process::exit(1);
        }
    }
}
