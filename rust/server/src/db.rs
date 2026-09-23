//! `sourcing.db` 읽기 전용 연결 풀.
//!
//! - 연결은 `SQLITE_OPEN_READ_ONLY`(CREATE 없음 — 파일이 없으면 만들지 않고 실패한다) + busy_timeout.
//!   WAL DB 다 — 읽기 연결은 쓰는 쪽(Node 수집기)을 막지 않는다.
//! - 동시 조회 수 = 풀 크기(세마포어). 연결은 쓰고 나면 되돌려 재사용한다.
//! - **모든 조회는 spawn_blocking** — 느린 쿼리가 비동기 런타임(정적·프록시·health)을 막지 않는다.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use tokio::sync::Semaphore;

pub struct Pool {
    path: PathBuf,
    busy_timeout: Duration,
    idle: Mutex<Vec<Connection>>,
    permits: Arc<Semaphore>,
}

impl Pool {
    pub fn new(path: PathBuf, size: usize, busy_timeout: Duration) -> Self {
        Self {
            path,
            busy_timeout,
            idle: Mutex::new(Vec::with_capacity(size)),
            permits: Arc::new(Semaphore::new(size)),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn open(&self) -> Result<Connection, String> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(&self.path, flags)
            .map_err(|e| format!("{} 열기 실패: {e}", self.path.display()))?;
        conn.busy_timeout(self.busy_timeout)
            .map_err(|e| format!("busy_timeout 설정 실패: {e}"))?;
        Ok(conn)
    }

    // 목록 조작 중에는 패닉할 코드가 없어 poison 이어도 Vec 는 온전하다.
    fn take(&self) -> Option<Connection> {
        self.idle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .pop()
    }

    fn give_back(&self, conn: Connection) {
        self.idle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(conn);
    }

    /// 풀의 연결 하나로 `f` 를 블로킹 스레드에서 실행한다. 오류는 사람이 읽을 문장으로 돌려준다.
    pub async fn read<T, F>(self: &Arc<Self>, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let permit = Arc::clone(&self.permits)
            .acquire_owned()
            .await
            .map_err(|e| format!("연결 풀이 닫혔습니다: {e}"))?;
        let pool = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let conn = match pool.take() {
                Some(c) => c,
                None => pool.open()?,
            };
            let out = f(&conn);
            pool.give_back(conn);
            out
        })
        .await
        .map_err(|e| format!("조회 작업이 중단됐습니다: {e}"))?
    }
}
