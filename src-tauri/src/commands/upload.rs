//! Files dropped on the window. It can't see their path, so it sends each one's bytes as
//! the raw request body, with the name in a header.

use std::panic::{catch_unwind, AssertUnwindSafe};

use percent_encoding::percent_decode_str;
use tauri::http::HeaderMap;
use tauri::ipc::{InvokeBody, Request};

const NOT_RECEIVED: &str = "Hark didn't receive the file. Try dropping it again.";

/// One file dropped on the window. The bytes stay in the request: a deck with a video in it
/// is too big to hold twice.
pub struct Upload<'a> {
    pub name: String,
    pub bytes: &'a [u8],
}

impl<'a> Upload<'a> {
    pub fn of(request: &'a Request<'_>) -> Result<Self, String> {
        Self::read(request.body(), request.headers())
    }

    /// A header only holds ASCII, so the window percent-encodes the name (`sendFile`).
    fn read(body: &'a InvokeBody, headers: &HeaderMap) -> Result<Self, String> {
        let bytes = body_bytes(body)?;
        let name = headers.get("name").and_then(|name| name.to_str().ok()).ok_or(NOT_RECEIVED)?;
        Ok(Self { name: percent_decode_str(name).decode_utf8_lossy().into_owned(), bytes })
    }
}

/// The bytes sent as the body of a request.
pub fn body_bytes(body: &InvokeBody) -> Result<&[u8], String> {
    match body {
        InvokeBody::Raw(bytes) => Ok(bytes),
        InvokeBody::Json(_) => Err(NOT_RECEIVED.to_owned()),
    }
}

/// Do slow work on bytes that are still in a request. They can't move to a blocking thread,
/// so the command must be `#[tauri::command(async)]`, which keeps it off the main thread.
/// `stopped` is what the operator reads if the work panics.
pub fn in_place<T>(stopped: &str, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    tokio::task::block_in_place(|| catch_unwind(AssertUnwindSafe(work))).map_err(|_| {
        log::error!("[FILES] {stopped}");
        stopped.to_owned()
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(name: &str) -> HeaderMap {
        HeaderMap::from_iter([("name".parse().unwrap(), name.parse().unwrap())])
    }

    #[test]
    fn a_dropped_file_keeps_its_name_and_its_bytes() {
        let body = InvokeBody::Raw(vec![0, 255, 10]);
        let headers = headers("No%C3%ABl%20%F0%9F%8E%84%20100%25.pptx");
        let file = Upload::read(&body, &headers).unwrap();
        assert_eq!(file.name, "Noël 🎄 100%.pptx");
        assert_eq!(file.bytes, [0, 255, 10]);
    }

    #[test]
    fn a_file_that_did_not_arrive_is_asked_for_again() {
        let lost = |body: &InvokeBody, headers: &HeaderMap| Upload::read(body, headers).err();
        let text = InvokeBody::Json("aGFyaw==".into());
        assert_eq!(lost(&text, &headers("talk.pptx")).as_deref(), Some(NOT_RECEIVED));
        assert_eq!(lost(&InvokeBody::Raw(vec![1]), &HeaderMap::new()).as_deref(), Some(NOT_RECEIVED));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn work_that_panics_is_an_error_in_plain_words() {
        let stopped = tokio::spawn(async { in_place("It stopped.", || -> Result<(), String> { panic!("boom") }) });
        assert_eq!(stopped.await.unwrap(), Err("It stopped.".to_owned()));
    }
}
