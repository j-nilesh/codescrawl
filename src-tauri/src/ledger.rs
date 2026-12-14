use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

const UUID_CAP: usize = 200_000;

#[derive(Clone, Copy, Default)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_create: u64,
    pub cache_read: u64,
}

impl Usage {
    pub fn sum(self) -> u64 {
        self.input
            .saturating_add(self.output)
            .saturating_add(self.cache_create)
            .saturating_add(self.cache_read)
    }

    fn max_with(self, other: Self) -> Self {
        Self {
            input: self.input.max(other.input),
            output: self.output.max(other.output),
            cache_create: self.cache_create.max(other.cache_create),
            cache_read: self.cache_read.max(other.cache_read),
        }
    }

    fn saturating_add(self, other: Self) -> Self {
        Self {
            input: self.input.saturating_add(other.input),
            output: self.output.saturating_add(other.output),
            cache_create: self.cache_create.saturating_add(other.cache_create),
            cache_read: self.cache_read.saturating_add(other.cache_read),
        }
    }

    fn saturating_sub(self, other: Self) -> Self {
        Self {
            input: self.input.saturating_sub(other.input),
            output: self.output.saturating_sub(other.output),
            cache_create: self.cache_create.saturating_sub(other.cache_create),
            cache_read: self.cache_read.saturating_sub(other.cache_read),
        }
    }
}

struct ClaudeUse {
    usage: Usage,
    owner: String,
}

#[derive(Default)]
struct Inner {
    claude: HashMap<String, ClaudeUse>,
    totals: HashMap<String, Usage>,
    uuids: HashMap<String, String>,
    uuid_order: VecDeque<String>,
}

/// Shared across files so a copied `message.id` is counted once.
#[derive(Default)]
pub struct Ledger {
    inner: Mutex<Inner>,
}

impl Ledger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn see_uuid(&self, owner: &str, uuid: &str) -> bool {
        let mut inner = lock(&self.inner);
        if inner.uuids.contains_key(uuid) {
            return false;
        }
        inner.uuids.insert(uuid.to_string(), owner.to_string());
        inner.uuid_order.push_back(uuid.to_string());
        while inner.uuid_order.len() > UUID_CAP {
            if let Some(old) = inner.uuid_order.pop_front() {
                inner.uuids.remove(&old);
            }
        }
        true
    }

    /// Returns this owner's cumulative total and output after applying the largest values.
    pub fn claude_usage(
        &self,
        owner: &str,
        message_id: &str,
        request_id: &str,
        usage: Usage,
    ) -> (u64, u64) {
        let key = format!("{message_id}\n{request_id}");
        let mut inner = lock(&self.inner);
        if let Some(entry) = inner.claude.get_mut(&key) {
            let before = entry.usage;
            entry.usage = entry.usage.max_with(usage);
            let after = entry.usage;
            let kept = entry.owner.clone();
            adjust(&mut inner.totals, &kept, before, after);
        } else {
            inner.claude.insert(
                key,
                ClaudeUse {
                    usage,
                    owner: owner.to_string(),
                },
            );
            adjust(&mut inner.totals, owner, Usage::default(), usage);
        }
        owner_pair(&inner, owner)
    }

    pub fn totals_for(&self, owner: &str) -> (u64, u64) {
        let inner = lock(&self.inner);
        owner_pair(&inner, owner)
    }

    pub fn forget_owner(&self, owner: &str) {
        let mut inner = lock(&self.inner);
        inner.claude.retain(|_, item| item.owner != owner);
        inner.totals.remove(owner);
        inner.uuids.retain(|_, kept| kept != owner);
    }

    #[cfg(test)]
    pub fn entries_for(&self, owner: &str) -> usize {
        let inner = lock(&self.inner);
        let messages = inner
            .claude
            .values()
            .filter(|item| item.owner == owner)
            .count();
        let ids = inner
            .uuids
            .values()
            .filter(|kept| kept.as_str() == owner)
            .count();
        messages + ids
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

fn adjust(totals: &mut HashMap<String, Usage>, owner: &str, before: Usage, after: Usage) {
    let entry = totals.entry(owner.to_string()).or_default();
    *entry = entry.saturating_sub(before).saturating_add(after);
}

fn owner_pair(inner: &Inner, owner: &str) -> (u64, u64) {
    inner
        .totals
        .get(owner)
        .map(|usage| (usage.sum(), usage.output))
        .unwrap_or((0, 0))
}
