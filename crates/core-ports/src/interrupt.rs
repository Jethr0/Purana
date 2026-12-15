// SPDX-License-Identifier: AGPL-3.0-or-later
//! The interrupt registry shared by core and `core-api` (spec D-16 item 2).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

/// Callable from any thread: the core thread cannot interrupt its own running query.
pub trait InterruptHandle: Send + Sync {
    fn interrupt(&self);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ConnId(pub u64);

/// Core registers each connection's handle on open and removes it on close; `core-api` calls
/// `interrupt_all` from its own thread on `world_close`, app exit or a query timeout.
pub struct InterruptRegistry {
    next: AtomicU64,
    handles: Mutex<HashMap<ConnId, Arc<dyn InterruptHandle>>>,
}

impl InterruptRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            next: AtomicU64::new(1),
            handles: Mutex::new(HashMap::new()),
        })
    }

    pub fn register(&self, handle: Box<dyn InterruptHandle>) -> ConnId {
        let id = ConnId(self.next.fetch_add(1, Ordering::Relaxed));
        self.lock().insert(id, Arc::from(handle));
        id
    }

    pub fn remove(&self, id: ConnId) {
        self.lock().remove(&id);
    }

    /// Interrupts every registered handle. The lock is not held across the calls.
    pub fn interrupt_all(&self) {
        let handles: Vec<Arc<dyn InterruptHandle>> = self.lock().values().cloned().collect();
        for handle in handles {
            handle.interrupt();
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<ConnId, Arc<dyn InterruptHandle>>> {
        self.handles.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
