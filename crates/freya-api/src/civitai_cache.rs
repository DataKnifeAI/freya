//! In-process Civitai HTTP gate: response cache, in-flight dedupe, concurrency +
//! token-bucket rate limit, and stale-on-rate-limit fallback.
//!
//! All Freya → Civitai JSON GETs should go through [`CivitaiGate`] so Favorites /
//! Installed enrich, search, detail, and community image paths cannot stampede
//! civitai.com (Cloudflare 1015).

use anyhow::{anyhow, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, Mutex, Semaphore};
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
            Self::Images => Duration::from_secs(5 * 60),
            Self::Other => Duration::from_secs(10 * 60),
        }
    }

    fn stale_ttl(self) -> Duration {
        match self {
            Self::Detail => Duration::from_secs(2 * 60 * 60),
            Self::Hash => Duration::from_secs(6 * 60 * 60),
            Self::Search => Duration::from_secs(15 * 60),
            Self::Images => Duration::from_secs(30 * 60),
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

/// Shared gate used by [`crate::civitai::CivitaiClient`].
pub struct CivitaiGate {
    inner: Mutex<GateInner>,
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
            inner: Mutex::new(GateInner {
                cache: HashMap::new(),
                inflight: HashMap::new(),
                tokens: BURST,
                last_refill: Instant::now(),
                backoff_until: None,
                consecutive_rl: 0,
            }),
            sem: Semaphore::new(MAX_CONCURRENCY),
        }
    }

    /// Fetch JSON through cache / dedupe / rate limit.
    ///
    /// `do_fetch` performs the actual HTTP GET and returns `(status, body text)`.
    pub async fn get_json<F, Fut>(&self, url: &str, authed: bool, do_fetch: F) -> Result<Value>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        let key = cache_key(url, authed);
        let class = classify_url(url);

        // Fast path: fresh cache.
        {
            let guard = self.inner.lock().await;
            if let Some(entry) = guard.cache.get(&key) {
                if entry.is_fresh() {
                    debug!(%url, authed, "civitai cache hit (fresh)");
                    return Ok(entry.value.clone());
                }
            }
            // Join in-flight identical request.
            if let Some(tx) = guard.inflight.get(&key) {
                let mut rx = tx.subscribe();
                drop(guard);
                debug!(%url, authed, "civitai cache join in-flight");
                match rx.recv().await {
                    Ok(Ok(v)) => return Ok(v),
                    Ok(Err(e)) => return Err(anyhow!(e)),
                    Err(_) => {
                        // Sender dropped without a value — fall through to a new attempt.
                    }
                }
            }
        }

        // Claim the in-flight slot (or join if we lost the race).
        let (tx, joined_rx) = {
            let mut guard = self.inner.lock().await;
            if let Some(entry) = guard.cache.get(&key) {
                if entry.is_fresh() {
                    return Ok(entry.value.clone());
                }
            }
            if let Some(existing) = guard.inflight.get(&key) {
                let rx = existing.subscribe();
                (None, Some(rx))
            } else {
                let (tx, _rx) = broadcast::channel(1);
                guard.inflight.insert(key.clone(), tx.clone());
                (Some(tx), None)
            }
        };

        if let Some(mut rx) = joined_rx {
            debug!(%url, authed, "civitai cache join in-flight (race)");
            match rx.recv().await {
                Ok(Ok(v)) => return Ok(v),
                Ok(Err(e)) => return Err(anyhow!(e)),
                Err(_) => {
                    // Fall through — try to become leader.
                    let mut guard = self.inner.lock().await;
                    if let Some(entry) = guard.cache.get(&key) {
                        if entry.is_fresh() {
                            return Ok(entry.value.clone());
                        }
                    }
                    if guard.inflight.contains_key(&key) {
                        // Another leader already claimed; subscribe again.
                        if let Some(existing) = guard.inflight.get(&key) {
                            let mut rx2 = existing.subscribe();
                            drop(guard);
                            return match rx2.recv().await {
                                Ok(Ok(v)) => Ok(v),
                                Ok(Err(e)) => Err(anyhow!(e)),
                                Err(_) => Err(anyhow!("civitai in-flight dropped")),
                            };
                        }
                    }
                    let (tx2, _) = broadcast::channel(1);
                    guard.inflight.insert(key.clone(), tx2.clone());
                    drop(guard);
                    return self
                        .leader_fetch(&key, url, authed, class, tx2, do_fetch)
                        .await;
                }
            }
        }

        let tx = tx.expect("leader must own broadcast sender");
        self.leader_fetch(&key, url, authed, class, tx, do_fetch)
            .await
    }

    async fn leader_fetch<F, Fut>(
        &self,
        key: &str,
        url: &str,
        _authed: bool,
        class: CacheClass,
        tx: broadcast::Sender<Result<Value, String>>,
        do_fetch: F,
    ) -> Result<Value>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        let outcome = self.rate_limited_fetch(key, url, class, do_fetch).await;

        // Publish to waiters + clear inflight. Only fresh upstream responses refresh TTL.
        {
            let mut guard = self.inner.lock().await;
            guard.inflight.remove(key);
            match &outcome {
                Ok(FetchOutcome::Fresh(v)) => {
                    self.insert_cache(&mut guard, key, v.clone(), class);
                    let _ = tx.send(Ok(v.clone()));
                }
                Ok(FetchOutcome::Stale(v)) => {
                    let _ = tx.send(Ok(v.clone()));
                }
                Err(e) => {
                    let _ = tx.send(Err(e.to_string()));
                }
            }
        }

        match outcome {
            Ok(FetchOutcome::Fresh(v) | FetchOutcome::Stale(v)) => Ok(v),
            Err(e) => Err(e),
        }
    }

    async fn rate_limited_fetch<F, Fut>(
        &self,
        key: &str,
        url: &str,
        class: CacheClass,
        do_fetch: F,
    ) -> Result<FetchOutcome>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(reqwest::StatusCode, String)>>,
    {
        // Wait out global backoff (serve stale while waiting when possible).
        loop {
            let wait = {
                let guard = self.inner.lock().await;
                guard
                    .backoff_until
                    .map(|until| until.saturating_duration_since(Instant::now()))
                    .filter(|d| !d.is_zero())
            };
            if let Some(wait) = wait {
                // Prefer stale cache over blocking the caller during a ban window.
                if let Some(stale) = self.stale_value(key).await {
                    warn!(
                        %url,
                        wait_ms = wait.as_millis(),
                        "civitai backoff active — serving stale cache"
                    );
                    return Ok(FetchOutcome::Stale(stale));
                }
                debug!(%url, wait_ms = wait.as_millis(), "civitai backoff sleep");
                tokio::time::sleep(wait.min(Duration::from_secs(5))).await;
                continue;
            }
            break;
        }

        // Token bucket (serialize refill accounting).
        loop {
            let sleep_for = {
                let mut guard = self.inner.lock().await;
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
                    // While throttled, still prefer stale for detail/hash reads.
                    if matches!(class, CacheClass::Detail | CacheClass::Hash) {
                        if let Some(stale) = self.stale_value(key).await {
                            if !self.is_fresh(key).await {
                                debug!(%url, "civitai throttle — serving stale detail");
                                return Ok(FetchOutcome::Stale(stale));
                            }
                        }
                    }
                    tokio::time::sleep(d.min(Duration::from_secs(2))).await;
                }
            }
        }

        let _permit = self
            .sem
            .acquire()
            .await
            .map_err(|_| anyhow!("civitai concurrency closed"))?;

        let (status, text) = match do_fetch().await {
            Ok(pair) => pair,
            Err(err) => {
                // Network error: serve stale when available.
                if let Some(stale) = self.stale_value(key).await {
                    warn!(%url, error = %err, "civitai fetch failed — serving stale cache");
                    return Ok(FetchOutcome::Stale(stale));
                }
                return Err(err);
            }
        };

        if status.is_success() {
            let mut guard = self.inner.lock().await;
            guard.consecutive_rl = 0;
            drop(guard);
            let v: Value = serde_json::from_str(&text).map_err(|e| anyhow!("civitai json: {e}"))?;
            return Ok(FetchOutcome::Fresh(v));
        }

        if is_rate_limited(status, &text) {
            self.note_rate_limited().await;
            if let Some(stale) = self.stale_value(key).await {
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

        // Non-RL error: still prefer stale when the body is useless and we have one.
        if let Some(stale) = self.stale_value(key).await {
            if status.as_u16() >= 500 {
                warn!(%url, %status, "civitai upstream error — serving stale cache");
                return Ok(FetchOutcome::Stale(stale));
            }
        }

        Err(anyhow!("civitai {status}: {text}"))
    }

    async fn stale_value(&self, key: &str) -> Option<Value> {
        let guard = self.inner.lock().await;
        guard
            .cache
            .get(key)
            .filter(|e| e.is_usable_stale())
            .map(|e| e.value.clone())
    }

    async fn is_fresh(&self, key: &str) -> bool {
        let guard = self.inner.lock().await;
        guard.cache.get(key).is_some_and(|e| e.is_fresh())
    }

    fn insert_cache(&self, guard: &mut GateInner, key: &str, value: Value, class: CacheClass) {
        if guard.cache.len() >= MAX_CACHE_ENTRIES {
            // Drop oldest ~12.5% by fetched_at.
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

    fn refill_tokens(guard: &mut GateInner) {
        let now = Instant::now();
        let elapsed = now.duration_since(guard.last_refill).as_secs_f64();
        if elapsed > 0.0 {
            guard.tokens = (guard.tokens + elapsed * REFILL_PER_SEC).min(BURST);
            guard.last_refill = now;
        }
    }

    async fn note_rate_limited(&self) {
        let mut guard = self.inner.lock().await;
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

    /// Test helper: number of cached entries.
    #[cfg(test)]
    pub async fn cache_len(&self) -> usize {
        self.inner.lock().await.cache.len()
    }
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

        let mk = |hits: Arc<std::sync::atomic::AtomicUsize>| {
            let hits = hits.clone();
            async move {
                hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(40)).await;
                Ok((StatusCode::OK, r#"{"ok":true}"#.to_string()))
            }
        };

        let url = "https://civitai.com/api/v1/models/1";
        let a = gate.get_json(url, true, || mk(hits.clone()));
        let b = gate.get_json(url, true, || mk(hits.clone()));
        let (ra, rb) = tokio::join!(a, b);
        assert!(ra.unwrap().get("ok").is_some());
        assert!(rb.unwrap().get("ok").is_some());
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(gate.cache_len().await, 1);

        // Second wave hits fresh cache — no extra upstream.
        let c = gate.get_json(url, true, || mk(hits.clone())).await.unwrap();
        assert!(c.get("ok").is_some());
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn serves_stale_on_rate_limit() {
        let gate = CivitaiGate::new();
        let url = "https://civitai.com/api/v1/models/42";

        // Seed cache.
        let v = gate
            .get_json(url, false, || async {
                Ok((StatusCode::OK, r#"{"id":42}"#.to_string()))
            })
            .await
            .unwrap();
        assert_eq!(v["id"], 42);

        // Force entry past fresh TTL but within stale by rewriting fetched_at.
        {
            let mut guard = gate.inner.lock().await;
            let entry = guard
                .cache
                .get_mut("pub:https://civitai.com/api/v1/models/42")
                .unwrap();
            entry.fetched_at = Instant::now() - Duration::from_secs(25 * 60);
        }

        let v2 = gate
            .get_json(url, false, || async {
                Ok((
                    StatusCode::TOO_MANY_REQUESTS,
                    "error code: 1015".to_string(),
                ))
            })
            .await
            .unwrap();
        assert_eq!(v2["id"], 42);
    }
}
