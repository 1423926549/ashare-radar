use std::collections::{HashMap, VecDeque};

#[derive(Debug, Clone)]
pub struct TickSample {
    pub timestamp_ms: i64,
    pub price: f64,
    pub volume: u64,
    pub high: f64,
    pub low: f64,
}

/// Keeps a rolling window (up to ~35 minutes) of 3-5s tick samples per symbol.
#[derive(Debug, Default)]
pub struct RingBuffer {
    series: HashMap<String, VecDeque<TickSample>>,
    max_age_ms: i64,
    max_len: usize,
}

impl RingBuffer {
    pub fn new() -> Self {
        Self {
            series: HashMap::new(),
            max_age_ms: 35 * 60 * 1000,
            max_len: 720,
        }
    }

    pub fn push(&mut self, symbol: &str, sample: TickSample) {
        let queue = self.series.entry(symbol.to_string()).or_default();
        queue.push_back(sample.clone());
        let cutoff = sample.timestamp_ms - self.max_age_ms;
        while queue.len() > self.max_len || queue.front().is_some_and(|s| s.timestamp_ms < cutoff) {
            queue.pop_front();
        }
    }

    pub fn pct_change_over_minutes(&self, symbol: &str, minutes: u32, now_ms: i64) -> Option<f64> {
        let queue = self.series.get(symbol)?;
        let latest = queue.back()?;
        let target_ts = now_ms - (minutes as i64) * 60 * 1000;

        // Find the oldest sample at or after target_ts (or the closest one just before it)
        let baseline = queue
            .iter()
            .rfind(|s| s.timestamp_ms <= target_ts)
            .or_else(|| queue.front())?;

        if baseline.price <= 0.0 || std::ptr::eq(baseline, latest) {
            return None;
        }
        Some(((latest.price - baseline.price) / baseline.price) * 100.0)
    }

    pub fn previous_high_low(&self, symbol: &str) -> Option<(f64, f64)> {
        let queue = self.series.get(symbol)?;
        if queue.len() < 2 {
            return None;
        }
        let prev = &queue[queue.len() - 2];
        Some((prev.high, prev.low))
    }

    pub fn recent_sparkline(&self, symbol: &str, max_points: usize) -> Vec<f64> {
        let Some(queue) = self.series.get(symbol) else {
            return Vec::new();
        };
        let len = queue.len();
        let start = len.saturating_sub(max_points);
        queue.iter().skip(start).map(|s| s.price).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ring_buffer_rapid_move() {
        let mut rb = RingBuffer::new();
        let t0 = 1_700_000_000_000_i64;
        rb.push(
            "sz300750",
            TickSample {
                timestamp_ms: t0,
                price: 100.0,
                volume: 1000,
                high: 100.0,
                low: 99.5,
            },
        );
        rb.push(
            "sz300750",
            TickSample {
                timestamp_ms: t0 + 180_000,
                price: 102.5,
                volume: 2000,
                high: 102.5,
                low: 99.5,
            },
        );
        let pct = rb.pct_change_over_minutes("sz300750", 3, t0 + 180_000).unwrap();
        assert!((pct - 2.5).abs() < 1e-6);
        assert_eq!(rb.recent_sparkline("sz300750", 10), vec![100.0, 102.5]);
    }
}
