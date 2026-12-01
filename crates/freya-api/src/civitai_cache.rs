//! In-process Civitai HTTP gate: response cache, in-flight dedupe, concurrency +
//! token-bucket rate limit, and stale-on-rate-limit fallback.
//!
//! All Freya → Civitai JSON GETs should go through [`CivitaiGate`] so Favorites /
//! Installed enrich, search, detail, and community image paths cannot stampede
//! civitai.com (Cloudflare 1015).

use anyhow::{anyhow, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, Semaphore};
use tracing::{debug, warn};

/// Max simultaneous outbound Civitai API requests from this process.
const MAX_CONCURRENCY: usize = 2;
/// Sustained request rate toward Civitai (tokens per second).
const REFILL_PER_SEC: f64 = 1.5;
/// Burst size for the token bucket.
const BURST: f64 = 4.0;
/// Hard cap on entries so a long-lived Studio pod cannot grow without bound.
const MAX_CACHE_ENTRIES: usize = 512;
/// Cap exponential backoff after repeated 429 / 1015 responses.
const MAX_BACKOFF: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheClass {
    /// Model / version detail — relatively stable.
    Detail,
    /// Hash → version lookups.
    Hash,
    /// Search listing pages.
    Search,
    /// Community images listing.
    Images,
    /// tRPC / misc.
    Other,
}

impl CacheClass {
    fn fresh_ttl(self) -> Duration {
        match self {
            Self::Detail => Duration::from_secs(20 * 60),
            Self::Hash => Duration::from_secs(30 * 60),
            Self::Search => Duration::from_secs(3 * 60),
            // Community gallery pages — longer fresh window so scroll/reopen avoids gate.
            Self::Images => Duration::from_secs(15 * 60),
            Self::Other => Duration::from_secs(10 * 60),
        }
    }

    fn stale_ttl(self) -> Duration {
        match self {
            Self::Detail => Duration::from_secs(2 * 60 * 60),
            Self::Hash => Duration::from_secs(6 * 60 * 60),
            Self::Search => Duration::from_secs(15 * 60),
            Self::Images => Duration::from_secs(2 * 60 * 60),
            Self::Other => Duration::from_secs(60 * 60),
        }
    }
}

/// Classify a Civitai URL for TTL selection.
pub fn classify_url(url: &str) -> CacheClass {
    let path = url.split('?').next().unwrap_or(url);
    if path.contains("/api/v1/model-versions/by-hash/") {
        CacheClass::Hash
    } else if path.contains("/api/v1/models/") || path.contains("/api/v1/model-versions/") {
        CacheClass::Detail
    } else if path.contains("/api/v1/models") {
        // `/api/v1/models?…` search (no trailing id segment handled above).
        CacheClass::Search
    } else if path.contains("/api/v1/images") {
        CacheClass::Images
    } else {
        CacheClass::Other
    }
}

/// True when the upstream error looks like rate limiting / Cloudflare 1015.
pub fn is_rate_limited(status: reqwest::StatusCode, body: &str) -> bool {
    if status.as_u16() == 429 || status.as_u16() == 503 {
        return true;
    }
    // Cloudflare sometimes returns 403/502 with a challenge / 1015 page.
    if status.as_u16() == 403 || status.as_u16() == 502 {
        let lower = body.to_ascii_lowercase();
        if lower.contains("1015")
            || lower.contains("rate limit")
            || lower.contains("too many requests")
            || lower.contains("just a moment")
            || lower.contains("cf-error")
        {
            return true;
        }
    }
    let lower = body.to_ascii_lowercase();
    lower.contains("error code 1015") || (lower.contains("cloudflare") && lower.contains("1015"))
}

fn cache_key(url: &str, authed: bool) -> String {
    if authed {
        format!("auth:{url}")
    } else {
        format!("pub:{url}")
    }
}

fn remaining(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

/// True when an in-flight error means the leader was cancelled, not a real upstream failure.
fn is_leader_cancelled(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("cancelled") || lower.contains("canceled")
}

#[derive(Clone)]
struct CacheEntry {
    value: Value,
    fetched_at: Instant,
    class: CacheClass,
}

impl CacheEntry {
    fn age(&self) -> Duration {
        self.fetched_at.elapsed()
    }

    fn is_fresh(&self) -> bool {
        self.age() <= self.class.fresh_ttl()
    }

    fn is_usable_stale(&self) -> bool {
        self.age() <= self.class.stale_ttl()
    }
}

struct GateInner {
    cache: HashMap<String, CacheEntry>,
    /// In-flight identical GETs share one upstream call.
    inflight: HashMap<String, broadcast::Sender<Result<Value, String>>>,
    tokens: f64,
    last_refill: Instant,
    backoff_until: Option<Instant>,
    consecutive_rl: u32,
}

/// Clears the in-flight slot if the leader future is cancelled mid-fetch.
struct InflightLeader {
    inner: Arc<Mutex<GateInner>>,
    key: String,
    tx: broadcast::Sender<Result<Value, String>>,
    finished: bool,
}

impl InflightLeader {
    fn finish(mut self, outcome: Result<FetchOutcome>, class: CacheClass) -> Result<Value> {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.inflight.remove(&self.key);
        let result = match outcome {
            Ok(FetchOutcome::Fresh(v)) => {
                insert_cache(&mut guard, &self.key, v.clone(), class);
                let _ = self.tx.send(Ok(v.clone()));
                Ok(v)
            }
            Ok(FetchOutcome::Stale(v)) => {
                let _ = self.tx.send(Ok(v.clone()));
                Ok(v)
            }
            Err(e) => {
                let _ = self.tx.send(Err(e.to_string()));
                Err(e)
            }
        };
        self.finished = true;
        result
    }
}

impl Drop for InflightLeader {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        // Clear the slot only — do not broadcast an error. Coalesced waiters see
        // `RecvError::Closed` when this sender drops and can become the new leader.
        if let Ok(mut guard) = self.inner.lock() {
            guard.inflight.remove(&self.key);
        }
    }
}

/// Shared gate used by [`crate::civitai::CivitaiClient`].
pub struct CivitaiGate {
    /// Sync mutex so [`InflightLeader`]'s `Drop` can clear the map without awaiting.
    inner: Arc<Mutex<GateInner>>,
    sem: Semaphore,
}

impl Default for CivitaiGate {
    fn default() -> Self {
        Self::new()
    }
}

impl CivitaiGate {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(GateInner {
                cache: HashMap::new(),
                inflight: HashMap::new(),
                tokens: BURST,
                last_refill: Instant::now(),
                backoff_until: None,
                consecutive_rl: 0,
            })),
            sem: Semaphore::new(MAX_CONCURRENCY),
        }
    }

    /// Fetch JSON through cache / dedupe / rate limit.
    ///
    /// `deadline` bounds gate waits (backoff / token bucket / semaphore) so callers
    /// that pass an 8s/20s/30s HTTP timeout still fail fast when the gate is busy.
    /// `do_fetch` performs the actual HTTP GET and returns `(status, body text)`.
    pub async fn get_json<F, Fut>(
        &self,
        url: &str,
        authed: bool,
        deadline: Instant,
        do_fetch: F,
    ) -> Result<Value>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        let key = cache_key(url, authed);
        let class = classify_url(url);

        // Fast path: fresh cache / join in-flight (no await while holding the mutex).
        let early_join = {
            let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(entry) = guard.cache.get(&key) {
                if entry.is_fresh() {
                    debug!(%url, authed, "civitai cache hit (fresh)");
                    return Ok(entry.value.clone());
                }
            }
            guard.inflight.get(&key).map(|tx| tx.subscribe())
        };
        if let Some(mut rx) = early_join {
            debug!(%url, authed, "civitai cache join in-flight");
            return self
                .await_inflight(url, &key, class, deadline, do_fetch, &mut rx)
                .await;
        }

        // Claim the in-flight slot (or join if we lost the race).
        let (tx, joined_rx) = {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(entry) = guard.cache.get(&key) {
                if entry.is_fresh() {
                    return Ok(entry.value.clone());
                }
            }
            if let Some(existing) = guard.inflight.get(&key) {
                (None, Some(existing.subscribe()))
            } else {
                let (tx, _rx) = broadcast::channel(1);
                guard.inflight.insert(key.clone(), tx.clone());
                (Some(tx), None)
            }
        };

        if let Some(mut rx) = joined_rx {
            debug!(%url, authed, "civitai cache join in-flight (race)");
            return self
                .await_inflight(url, &key, class, deadline, do_fetch, &mut rx)
                .await;
        }

        let tx = tx.expect("leader must own broadcast sender");
        self.leader_fetch(&key, url, class, deadline, tx, do_fetch)
            .await
    }

    async fn await_inflight<F, Fut>(
        &self,
        url: &str,
        key: &str,
        class: CacheClass,
        deadline: Instant,
        do_fetch: F,
        rx: &mut broadcast::Receiver<Result<Value, String>>,
    ) -> Result<Value>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        let wait = remaining(deadline);
        if wait.is_zero() {
            return self.deadline_exhausted(key, url);
        }
        match tokio::time::timeout(wait, rx.recv()).await {
            Ok(Ok(Ok(v))) => Ok(v),
            // Real upstream failures from a finished leader stay fatal.
            // Leader cancel clears the slot without a payload; Closed / lag /
            // unexpected cancel strings all fall through to takeover below.
            Ok(Ok(Err(e))) if !is_leader_cancelled(&e) => Err(anyhow!(e)),
            Ok(Ok(Err(_))) | Ok(Err(_)) | Err(_) => {
                self.take_over_inflight(url, key, class, deadline, do_fetch)
                    .await
            }
        }
    }

    /// After a cancelled / dropped leader, claim the slot or join a new leader.
    async fn take_over_inflight<F, Fut>(
        &self,
        url: &str,
        key: &str,
        class: CacheClass,
        deadline: Instant,
        do_fetch: F,
    ) -> Result<Value>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        // Loop (not recurse) so repeated cancels can hand off without boxing.
        let mut do_fetch = Some(do_fetch);
        loop {
            enum Next {
                Join(broadcast::Receiver<Result<Value, String>>),
                Lead(broadcast::Sender<Result<Value, String>>),
                Deadline,
            }
            let next = {
                let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(entry) = guard.cache.get(key) {
                    if entry.is_fresh() || entry.is_usable_stale() {
                        return Ok(entry.value.clone());
                    }
                }
                if remaining(deadline).is_zero() {
                    Next::Deadline
                } else if let Some(existing) = guard.inflight.get(key) {
                    Next::Join(existing.subscribe())
                } else {
                    let (tx2, _) = broadcast::channel(1);
                    guard.inflight.insert(key.to_string(), tx2.clone());
                    Next::Lead(tx2)
                }
            };
            match next {
                Next::Deadline => return self.deadline_exhausted(key, url),
                Next::Join(mut rx2) => {
                    let wait = remaining(deadline);
                    if wait.is_zero() {
                        return self.deadline_exhausted(key, url);
                    }
                    match tokio::time::timeout(wait, rx2.recv()).await {
                        Ok(Ok(Ok(v))) => return Ok(v),
                        Ok(Ok(Err(e))) if !is_leader_cancelled(&e) => return Err(anyhow!(e)),
                        // Cancelled / closed / timed out — try again.
                        _ => continue,
                    }
                }
                Next::Lead(tx2) => {
                    let fetch = do_fetch
                        .take()
                        .ok_or_else(|| anyhow!("civitai takeover exhausted fetch closure"))?;
                    return self
                        .leader_fetch(key, url, class, deadline, tx2, fetch)
                        .await;
                }
            }
        }
    }

    async fn leader_fetch<F, Fut>(
        &self,
        key: &str,
        url: &str,
        class: CacheClass,
        deadline: Instant,
        tx: broadcast::Sender<Result<Value, String>>,
        do_fetch: F,
    ) -> Result<Value>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        let leader = InflightLeader {
            inner: self.inner.clone(),
            key: key.to_string(),
            tx,
            finished: false,
        };
        let outcome = self
            .rate_limited_fetch(key, url, class, deadline, do_fetch)
            .await;
        leader.finish(outcome, class)
    }

    async fn rate_limited_fetch<F, Fut>(
        &self,
        key: &str,
        url: &str,
        class: CacheClass,
        deadline: Instant,
        do_fetch: F,
    ) -> Result<FetchOutcome>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        // Wait out global backoff (serve stale while waiting when possible).
        loop {
            let wait = {
                let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard
                    .backoff_until
                    .map(|until| until.saturating_duration_since(Instant::now()))
                    .filter(|d| !d.is_zero())
            };
            if let Some(wait) = wait {
                if let Some(stale) = self.stale_value(key) {
                    warn!(
                        %url,
                        wait_ms = wait.as_millis(),
                        "civitai backoff active — serving stale cache"
                    );
                    return Ok(FetchOutcome::Stale(stale));
                }
                let budget = remaining(deadline);
                if budget.is_zero() {
                    return Err(anyhow!(
                        "civitai rate-limit backoff exceeds request deadline"
                    ));
                }
                let sleep_for = wait.min(budget).min(Duration::from_secs(5));
                debug!(%url, wait_ms = sleep_for.as_millis(), "civitai backoff sleep");
                tokio::time::sleep(sleep_for).await;
                if remaining(deadline).is_zero() && wait > sleep_for {
                    return Err(anyhow!(
                        "civitai rate-limit backoff exceeds request deadline"
                    ));
                }
                continue;
            }
            break;
        }

        // Token bucket (serialize refill accounting).
        loop {
            let sleep_for = {
                let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
                Self::refill_tokens(&mut guard);
                if guard.tokens >= 1.0 {
                    guard.tokens -= 1.0;
                    None
                } else {
                    let need = 1.0 - guard.tokens;
                    Some(Duration::from_secs_f64((need / REFILL_PER_SEC).max(0.05)))
                }
            };
            match sleep_for {
                None => break,
                Some(d) => {
                    // Prefer stale for interactive list/detail classes while the bucket is dry.
                    if matches!(
                        class,
                        CacheClass::Detail
                            | CacheClass::Hash
                            | CacheClass::Images
                            | CacheClass::Search
                    ) {
                        if let Some(stale) = self.stale_value(key) {
                            if !self.is_fresh(key) {
                                debug!(%url, "civitai throttle — serving stale cache");
                                return Ok(FetchOutcome::Stale(stale));
                            }
                        }
                    }
                    let budget = remaining(deadline);
                    if budget.is_zero() {
                        return Err(anyhow!("civitai rate limit exceeds request deadline"));
                    }
                    tokio::time::sleep(d.min(budget).min(Duration::from_secs(2))).await;
                }
            }
        }

        let budget = remaining(deadline);
        if budget.is_zero() {
            return Err(anyhow!("civitai concurrency wait exceeds request deadline"));
        }
        let permit = tokio::time::timeout(budget, self.sem.acquire())
            .await
            .map_err(|_| anyhow!("civitai concurrency wait exceeds request deadline"))?
            .map_err(|_| anyhow!("civitai concurrency closed"))?;

        let (status, text) = match do_fetch().await {
            Ok(pair) => pair,
            Err(err) => {
                drop(permit);
                if let Some(stale) = self.stale_value(key) {
                    warn!(%url, error = %err, "civitai fetch failed — serving stale cache");
                    return Ok(FetchOutcome::Stale(stale));
                }
                return Err(err);
            }
        };
        drop(permit);

        if status.is_success() {
            {
                let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
                guard.consecutive_rl = 0;
            }
            let v: Value = serde_json::from_str(&text).map_err(|e| anyhow!("civitai json: {e}"))?;
            return Ok(FetchOutcome::Fresh(v));
        }

        if is_rate_limited(status, &text) {
            self.note_rate_limited();
            if let Some(stale) = self.stale_value(key) {
                warn!(
                    %url,
                    %status,
                    "civitai rate limited — serving stale cache"
                );
                return Ok(FetchOutcome::Stale(stale));
            }
            return Err(anyhow!(
                "civitai {status}: rate limited (no stale cache). Retry after backoff."
            ));
        }

        if let Some(stale) = self.stale_value(key) {
            if status.as_u16() >= 500 {
                warn!(%url, %status, "civitai upstream error — serving stale cache");
                return Ok(FetchOutcome::Stale(stale));
            }
        }

        Err(anyhow!("civitai {status}: {text}"))
    }

    fn deadline_exhausted(&self, key: &str, url: &str) -> Result<Value> {
        if let Some(stale) = self.stale_value(key) {
            warn!(%url, "civitai deadline exhausted — serving stale cache");
            return Ok(stale);
        }
        Err(anyhow!("civitai request deadline exceeded"))
    }

    fn stale_value(&self, key: &str) -> Option<Value> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .cache
            .get(key)
            .filter(|e| e.is_usable_stale())
            .map(|e| e.value.clone())
    }

    fn is_fresh(&self, key: &str) -> bool {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.cache.get(key).is_some_and(|e| e.is_fresh())
    }

    fn refill_tokens(guard: &mut GateInner) {
        let now = Instant::now();
        let elapsed = now.duration_since(guard.last_refill).as_secs_f64();
        if elapsed > 0.0 {
            guard.tokens = (guard.tokens + elapsed * REFILL_PER_SEC).min(BURST);
            guard.last_refill = now;
        }
    }

    fn note_rate_limited(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.consecutive_rl = guard.consecutive_rl.saturating_add(1);
        let exp = guard.consecutive_rl.saturating_sub(1).min(6);
        let backoff = Duration::from_secs(1u64 << exp).min(MAX_BACKOFF);
        let until = Instant::now() + backoff;
        guard.backoff_until = Some(until);
        warn!(
            consecutive = guard.consecutive_rl,
            backoff_secs = backoff.as_secs(),
            "civitai rate limit / Cloudflare 1015 — backing off"
        );
    }

    /// True when background enrich (hash/version fills) should yield to interactive GETs.
    ///
    /// Community image pages can otherwise stampede the shared 1.5/s bucket via
    /// `fill_resource_ids` and starve the listing request into a deadline error.
    pub fn should_defer_background(&self) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if guard
            .backoff_until
            .is_some_and(|until| until > Instant::now())
        {
            return true;
        }
        Self::refill_tokens(&mut guard);
        // Leave headroom so an interactive Images/Search GET can take a token.
        guard.tokens < 1.5
    }

    /// Test helper: number of cached entries.
    #[cfg(test)]
    pub fn cache_len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .cache
            .len()
    }

    /// Test helper: whether a key is currently marked in-flight.
    #[cfg(test)]
    pub fn inflight_contains(&self, url: &str, authed: bool) -> bool {
        let key = cache_key(url, authed);
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .inflight
            .contains_key(&key)
    }

    /// Test helper: set available tokens (after refill accounting reset).
    #[cfg(test)]
    pub fn set_tokens_for_test(&self, tokens: f64) {
        let mut guard = self.inner.lock().unwrap();
        guard.tokens = tokens;
        guard.last_refill = Instant::now();
    }
}

fn insert_cache(guard: &mut GateInner, key: &str, value: Value, class: CacheClass) {
    if guard.cache.len() >= MAX_CACHE_ENTRIES {
        let mut ages: Vec<(Instant, String)> = guard
            .cache
            .iter()
            .map(|(k, v)| (v.fetched_at, k.clone()))
            .collect();
        ages.sort_by_key(|(t, _)| *t);
        let drop_n = (MAX_CACHE_ENTRIES / 8).max(32);
        for (_, k) in ages.into_iter().take(drop_n) {
            guard.cache.remove(&k);
        }
    }
    guard.cache.insert(
        key.to_string(),
        CacheEntry {
            value,
            fetched_at: Instant::now(),
            class,
        },
    );
}

/// Upstream result: fresh responses refresh the cache TTL; stale fallbacks do not.
enum FetchOutcome {
    Fresh(Value),
    Stale(Value),
}

/// Shared gate handle stored on the client.
pub type SharedGate = Arc<CivitaiGate>;

pub fn shared_gate() -> SharedGate {
    Arc::new(CivitaiGate::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;

    #[test]
    fn classifies_urls() {
        assert_eq!(
            classify_url("https://civitai.com/api/v1/models/123"),
            CacheClass::Detail
        );
        assert_eq!(
            classify_url("https://civitai.com/api/v1/model-versions/99"),
            CacheClass::Detail
        );
        assert_eq!(
            classify_url("https://civitai.com/api/v1/model-versions/by-hash/abc"),
            CacheClass::Hash
        );
        assert_eq!(
            classify_url("https://civitai.com/api/v1/models?limit=20&query=foo"),
            CacheClass::Search
        );
        assert_eq!(
            classify_url("https://civitai.com/api/v1/images?modelId=1"),
            CacheClass::Images
        );
        assert_eq!(
            classify_url("https://civitai.com/api/trpc/model.getById?input=x"),
            CacheClass::Other
        );
    }

    #[test]
    fn detects_rate_limits() {
        assert!(is_rate_limited(StatusCode::TOO_MANY_REQUESTS, ""));
        assert!(is_rate_limited(
            StatusCode::FORBIDDEN,
            "error code: 1015 you are being rate limited"
        ));
        assert!(is_rate_limited(
            StatusCode::SERVICE_UNAVAILABLE,
            "Just a moment..."
        ));
        assert!(!is_rate_limited(StatusCode::NOT_FOUND, "missing"));
    }

    #[tokio::test]
    async fn dedupes_inflight_and_caches() {
        let gate = CivitaiGate::new();
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let deadline = Instant::now() + Duration::from_secs(5);

        let mk = |hits: Arc<std::sync::atomic::AtomicUsize>| {
            let hits = hits.clone();
            async move {
                hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(40)).await;
                Ok((StatusCode::OK, r#"{"ok":true}"#.to_string()))
            }
        };

        let url = "https://civitai.com/api/v1/models/1";
        let a = gate.get_json(url, true, deadline, || mk(hits.clone()));
        let b = gate.get_json(url, true, deadline, || mk(hits.clone()));
        let (ra, rb) = tokio::join!(a, b);
        assert!(ra.unwrap().get("ok").is_some());
        assert!(rb.unwrap().get("ok").is_some());
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(gate.cache_len(), 1);

        let c = gate
            .get_json(url, true, deadline, || mk(hits.clone()))
            .await
            .unwrap();
        assert!(c.get("ok").is_some());
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn serves_stale_on_rate_limit() {
        let gate = CivitaiGate::new();
        let url = "https://civitai.com/api/v1/models/42";
        let deadline = Instant::now() + Duration::from_secs(5);

        let v = gate
            .get_json(url, false, deadline, || async {
                Ok((StatusCode::OK, r#"{"id":42}"#.to_string()))
            })
            .await
            .unwrap();
        assert_eq!(v["id"], 42);

        {
            let mut guard = gate.inner.lock().unwrap();
            let entry = guard
                .cache
                .get_mut("pub:https://civitai.com/api/v1/models/42")
                .unwrap();
            entry.fetched_at = Instant::now() - Duration::from_secs(25 * 60);
        }

        let v2 = gate
            .get_json(url, false, deadline, || async {
                Ok((
                    StatusCode::TOO_MANY_REQUESTS,
                    "error code: 1015".to_string(),
                ))
            })
            .await
            .unwrap();
        assert_eq!(v2["id"], 42);
    }

    #[tokio::test]
    async fn cancelled_leader_clears_inflight() {
        let gate = Arc::new(CivitaiGate::new());
        let url = "https://civitai.com/api/v1/models/99";
        let deadline = Instant::now() + Duration::from_secs(5);

        let gate2 = gate.clone();
        let leader = tokio::spawn(async move {
            gate2
                .get_json(url, true, deadline, || async {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    Ok((StatusCode::OK, r#"{"id":99}"#.to_string()))
                })
                .await
        });

        // Wait until the leader has claimed the in-flight slot.
        for _ in 0..50 {
            if gate.inflight_contains(url, true) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(gate.inflight_contains(url, true));

        leader.abort();
        let _ = leader.await;
        // Drop cleanup should have cleared the wedge.
        assert!(!gate.inflight_contains(url, true));

        // A later request can become leader again.
        let v = gate
            .get_json(
                url,
                true,
                Instant::now() + Duration::from_secs(5),
                || async { Ok((StatusCode::OK, r#"{"id":99}"#.to_string())) },
            )
            .await
            .unwrap();
        assert_eq!(v["id"], 99);
    }

    #[tokio::test]
    async fn cancelled_leader_lets_waiter_take_over() {
        let gate = Arc::new(CivitaiGate::new());
        let url = "https://civitai.com/api/v1/models/55";
        let deadline = Instant::now() + Duration::from_secs(5);
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));

        let gate_leader = gate.clone();
        let hits_leader = hits.clone();
        let leader = tokio::spawn(async move {
            gate_leader
                .get_json(url, true, deadline, || {
                    let hits = hits_leader.clone();
                    async move {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_secs(30)).await;
                        Ok((StatusCode::OK, r#"{"id":0}"#.to_string()))
                    }
                })
                .await
        });

        for _ in 0..50 {
            if gate.inflight_contains(url, true) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(gate.inflight_contains(url, true));

        // Join while the slow leader is still in flight.
        let gate_waiter = gate.clone();
        let hits_waiter = hits.clone();
        let waiter = tokio::spawn(async move {
            gate_waiter
                .get_json(url, true, deadline, || {
                    let hits = hits_waiter.clone();
                    async move {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        Ok((StatusCode::OK, r#"{"id":55}"#.to_string()))
                    }
                })
                .await
        });

        // Give the waiter time to subscribe, then abort the leader.
        tokio::time::sleep(Duration::from_millis(20)).await;
        leader.abort();
        let _ = leader.await;

        let v = waiter.await.unwrap().expect("waiter should take over");
        assert_eq!(v["id"], 55);
        // Leader started one upstream attempt; waiter became leader and fetched once.
        assert!(
            hits.load(std::sync::atomic::Ordering::SeqCst) >= 2,
            "expected cancelled leader + waiter takeover fetches"
        );
    }

    #[tokio::test]
    async fn deadline_stops_backoff_wait() {
        let gate = CivitaiGate::new();
        {
            let mut guard = gate.inner.lock().unwrap();
            guard.backoff_until = Some(Instant::now() + Duration::from_secs(60));
            guard.consecutive_rl = 3;
        }
        let err = gate
            .get_json(
                "https://civitai.com/api/v1/models/7",
                false,
                Instant::now() + Duration::from_millis(40),
                || async { Ok((StatusCode::OK, r#"{"id":7}"#.to_string())) },
            )
            .await
            .unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("deadline") || msg.contains("backoff"),
            "unexpected error: {msg}"
        );
    }

    #[test]
    fn defers_background_when_tokens_low_or_backoff() {
        let gate = CivitaiGate::new();
        assert!(!gate.should_defer_background());
        gate.set_tokens_for_test(0.5);
        assert!(gate.should_defer_background());
        gate.set_tokens_for_test(BURST);
        assert!(!gate.should_defer_background());
        {
            let mut guard = gate.inner.lock().unwrap();
            guard.backoff_until = Some(Instant::now() + Duration::from_secs(30));
        }
        assert!(gate.should_defer_background());
    }

    #[tokio::test]
    async fn images_throttle_serves_stale() {
        let gate = CivitaiGate::new();
        let url = "https://civitai.com/api/v1/images?modelId=1&limit=20";
        let deadline = Instant::now() + Duration::from_secs(5);
        let v = gate
            .get_json(url, false, deadline, || async {
                Ok((StatusCode::OK, r#"{"items":[{"id":1}]}"#.to_string()))
            })
            .await
            .unwrap();
        assert_eq!(v["items"][0]["id"], 1);
        {
            let mut guard = gate.inner.lock().unwrap();
            let entry = guard.cache.get_mut(&format!("pub:{url}")).unwrap();
            entry.fetched_at = Instant::now() - Duration::from_secs(20 * 60);
            guard.tokens = 0.0;
            guard.last_refill = Instant::now();
        }
        // Dry bucket + stale Images entry → serve stale instead of deadline error.
        let v2 = gate
            .get_json(
                url,
                false,
                Instant::now() + Duration::from_millis(50),
                || async { Ok((StatusCode::OK, r#"{"items":[{"id":99}]}"#.to_string())) },
            )
            .await
            .unwrap();
        assert_eq!(v2["items"][0]["id"], 1);
    }
}
