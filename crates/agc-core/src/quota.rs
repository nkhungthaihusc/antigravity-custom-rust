use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_AGE_MS: u64 = 15 * 60_000;
const MAX_BYTES: u64 = 64 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveQuota {
    schema_version: u8,
    sources: Vec<QuotaSource>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuotaSource {
    source: String,
    observed_at: u64,
    groups: Vec<QuotaGroup>,
}

#[derive(Debug, Serialize, Deserialize)]
struct QuotaGroup {
    name: String,
    buckets: Vec<QuotaBucket>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuotaBucket {
    id: String,
    window: String,
    remaining_percent: u8,
    reset_at: Option<u64>,
    #[serde(default)]
    stale: bool,
}

impl LiveQuota {
    pub fn empty() -> Self {
        Self {
            schema_version: 1,
            sources: Vec::new(),
        }
    }
}

fn read_source(directory: &Path, name: &str, now: u64) -> Option<QuotaSource> {
    let file = File::open(directory.join(format!("quota-{name}.json"))).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    let mut sample: QuotaSource = serde_json::from_slice(&bytes).ok()?;
    if sample.source != name || sample.observed_at == 0 || sample.observed_at > now + 60_000 {
        return None;
    }
    sample.groups.truncate(12);
    for group in &mut sample.groups {
        group.buckets.truncate(8);
        group.buckets.retain(|bucket| bucket.remaining_percent <= 100);
        for bucket in &mut group.buckets {
            bucket.stale = now.saturating_sub(sample.observed_at) >= MAX_AGE_MS
                || bucket.reset_at.is_some_and(|reset_at| now >= reset_at);
        }
    }
    sample.groups.retain(|group| !group.name.is_empty() && !group.buckets.is_empty());
    (!sample.groups.is_empty()).then_some(sample)
}

pub fn get_live_quota(directory: &Path) -> LiveQuota {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    let mut quota = LiveQuota::empty();
    quota.sources = ["antigravity", "codex"]
        .into_iter()
        .filter_map(|source| read_source(directory, source, now))
        .collect();
    quota
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_shared_snapshot_and_preserves_zero_after_reset() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("quota-antigravity.json"),
            r#"{"source":"antigravity","observedAt":2000,"groups":[{"name":"Gemini","buckets":[{"id":"gemini-5h","window":"5h","remainingPercent":0,"resetAt":4000}]}]}"#,
        ).unwrap();
        let sample = read_source(dir.path(), "antigravity", 4000).unwrap();
        assert_eq!(sample.groups[0].buckets[0].remaining_percent, 0);
        assert!(sample.groups[0].buckets[0].stale);
        assert!(read_source(dir.path(), "codex", 4000).is_none());
    }
}
