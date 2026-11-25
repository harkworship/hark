use std::time::Duration;

pub fn report_timings(mut samples: Vec<Duration>) {
    samples.sort_unstable();
    let percentile = |percent: usize| samples[(samples.len() * percent).div_ceil(100) - 1];
    println!(
        "{} fragments: p50 {:.2} µs, p95 {:.2} µs",
        samples.len(),
        percentile(50).as_secs_f64() * 1e6,
        percentile(95).as_secs_f64() * 1e6,
    );
}

pub fn check_failures(failures: &[String]) {
    if !failures.is_empty() {
        println!("\n{} corpus failure(s):\n\n{}", failures.len(), failures.join("\n\n"));
        assert!(std::env::var_os("HARK_CORPUS_REPORT_ONLY").is_some(), "corpus expectations failed");
    }
}

pub fn unexpected_emissions<T: PartialEq>(expected: &[T], actual: &[T]) -> usize {
    actual.iter().enumerate().filter(|(index, item)| {
        let seen = actual[..*index].iter().filter(|prior| prior == item).count();
        let allowed = expected.iter().filter(|wanted| wanted == item).count();
        seen >= allowed
    }).count()
}
