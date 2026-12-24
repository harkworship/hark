//! Times whisper.cpp's own matrix maths on this computer, so setup can say
//! whether speech on this computer will keep up before the model is
//! downloaded.
//!
//! Almost all of Whisper's time goes on one kind of work: 8-bit weights
//! multiplied by a window of audio frames in the encoder. The probe runs that
//! multiplication at large-v3-turbo's size, on the threads Whisper would use, and
//! scales the result to one spoken phrase.

use std::time::{Duration, Instant};

use whisper_rs::whisper_rs_sys as sys;

/// Width of large-v3-turbo's encoder.
const WIDTH: i64 = 1280;
/// Frames in one full Whisper window. The probe stays at full size, so the scale to a
/// phrase (`PHRASE_IN_PROBES`) carries the cheaper 512-step encoder.
const FRAMES: i64 = 1500;
/// Floating-point operations in one probe multiplication.
#[expect(clippy::cast_precision_loss, reason = "the product is exact in f64")]
const PROBE_FLOP: f64 = (2 * WIDTH * WIDTH * FRAMES) as f64;

/// How much probe work one phrase costs, end to end. Derived, not measured end to end on
/// an i3 at this setting. At full context (a 30 s window per phrase) large-v3-turbo
/// `q8_0` took 633 probes on an i3-8145U (105 s a phrase, probe 0.166 s) and 612 on a
/// Xeon server. Hark now decodes with 512 encoder steps, and on 2 pinned cores turbo took
/// 19 to 24 s a chunk at 512 against 76 to 83 s at full context: 3.2 to 4.4 times less,
/// or 142 to 196 probes a phrase. This takes the slow end, 620 / 3.17 = 196, so a
/// borderline machine is still warned. A phrase is now one chunk of up to 5.2 s, so a
/// verdict of "keeps up" means a chunk decodes within about its own length. Measure
/// again if Hark changes the model or the context.
pub const PHRASE_IN_PROBES: f64 = 196.0;

/// How fast this computer runs Whisper's main multiplication, in billions of
/// operations per second. Takes about `budget`.
pub fn measure_gflops(n_threads: i32, budget: Duration) -> Result<f64, String> {
    // SAFETY: the context owns every tensor made from it, and nothing made
    // from it outlives the `ggml_free` at the end of this block.
    unsafe {
        let q8 = sys::ggml_type_GGML_TYPE_Q8_0;
        let f32_ty = sys::ggml_type_GGML_TYPE_F32;
        let bytes = |ty, cols: i64, rows: i64| {
            sys::ggml_row_size(ty, cols) * usize::try_from(rows).unwrap_or(0)
        };
        // Weights, frames and the result, about 17 MB. Running short aborts
        // the process, so the pool is sized from ggml's own numbers.
        let mem_size = bytes(q8, WIDTH, WIDTH)
            + 2 * bytes(f32_ty, WIDTH, FRAMES)
            + 4 * sys::ggml_tensor_overhead()
            + sys::ggml_graph_overhead()
            + (1 << 16);
        let ctx = sys::ggml_init(sys::ggml_init_params {
            mem_size,
            mem_buffer: std::ptr::null_mut(),
            no_alloc: false,
        });
        if ctx.is_null() {
            return Err("ggml could not set aside memory for the speed check".into());
        }
        let result = (|| {
            let weights = sys::ggml_new_tensor_2d(ctx, q8, WIDTH, WIDTH);
            let frames = sys::ggml_new_tensor_2d(ctx, f32_ty, WIDTH, FRAMES);
            if weights.is_null() || frames.is_null() {
                return Err("ggml could not make the speed check's tensors".to_string());
            }
            // Zeros keep the 8-bit scales finite. The timing doesn't depend on the values.
            std::ptr::write_bytes(sys::ggml_get_data(weights).cast::<u8>(), 0, sys::ggml_nbytes(weights));
            std::ptr::write_bytes(sys::ggml_get_data(frames).cast::<u8>(), 0, sys::ggml_nbytes(frames));
            let product = sys::ggml_mul_mat(ctx, weights, frames);
            let graph = sys::ggml_new_graph(ctx);
            sys::ggml_build_forward_expand(graph, product);
            // `ggml_graph_compute_with_ctx` takes a new work buffer from the
            // pool on every call, so the plan gets one buffer to reuse.
            let mut plan = sys::ggml_graph_plan(graph, n_threads, std::ptr::null_mut());
            let mut work = vec![0u8; plan.work_size];
            plan.work_data = work.as_mut_ptr();
            let mut run = || {
                let status = sys::ggml_graph_compute(graph, &raw mut plan);
                if status == sys::ggml_status_GGML_STATUS_SUCCESS {
                    Ok(())
                } else {
                    Err(format!("ggml stopped the speed check with status {status}"))
                }
            };
            // The first run pays for thread start-up and page faults.
            run()?;
            let start = Instant::now();
            let mut runs = 0u32;
            while runs < 2 || start.elapsed() < budget {
                run()?;
                runs += 1;
            }
            Ok(f64::from(runs) * PROBE_FLOP / start.elapsed().as_secs_f64() / 1e9)
        })();
        sys::ggml_free(ctx);
        result
    }
}

/// Seconds Whisper takes to turn one phrase into words on a computer that
/// measured `gflops`.
pub fn phrase_seconds(gflops: f64) -> f64 {
    PHRASE_IN_PROBES * PROBE_FLOP / 1e9 / gflops
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_runs_and_reports_a_speed() {
        let gflops = measure_gflops(1, Duration::ZERO).unwrap();
        assert!(gflops.is_finite() && gflops > 0.0);
    }

    #[test]
    fn a_faster_computer_takes_less_time() {
        assert!(phrase_seconds(100.0) < phrase_seconds(10.0));
        assert!((phrase_seconds(20.0) * 2.0 - phrase_seconds(10.0)).abs() < 1e-9);
    }

    /// The i3-8145U took 0.166 s a probe and 105 s a phrase at full context. The shorter
    /// one takes at least 3.2 times less, and the slowest of what was timed is what counts.
    #[test]
    fn the_i3_that_was_timed_is_told_the_time_it_took() {
        let told = phrase_seconds(PROBE_FLOP / 1e9 / 0.166);
        assert!((told - 105.0 / 3.2).abs() < 1.0, "{told} s");
    }
}
