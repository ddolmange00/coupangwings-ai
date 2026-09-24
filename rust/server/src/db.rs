//! `sourcing.db` 읽기 전용 연결 풀 + 쓰기 연결 1개.
//!
//! - 읽기 연결은 `SQLITE_OPEN_READ_ONLY`(CREATE 없음 — 파일이 없으면 만들지 않고 실패한다) + busy_timeout.
//!   WAL DB 다 — 읽기 연결은 쓰는 쪽(Node 수집기)을 막지 않는다.
//! - 동시 조회 수 = 풀 크기(세마포어). 연결은 쓰고 나면 되돌려 재사용한다.
//! - **모든 조회는 spawn_blocking** — 느린 쿼리가 비동기 런타임(정적·프록시·health)을 막지 않는다.
//! - 쓰기(`Writer`)는 읽기 풀과 분리된 연결 **하나**를 뮤텍스로 줄 세운다(access_log·watchlist 의 짧은 한 줄 쓰기).
//!   `SQLITE_OPEN_READ_WRITE`(CREATE 없음) + journal_mode=WAL 확인 + busy_timeout. 표는 만들지 않는다 —
//!   스키마 소유자는 Node(lib/sourcingSchema.ts)다. 표가 없으면 호출자가 사유를 돌려준다.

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

/// 쓰기 연결 하나. 처음 쓸 때 연다(열기 실패는 저장하지 않고 다음 요청에서 다시 연다).
pub struct Writer {
    path: PathBuf,
    busy_timeout: Duration,
    conn: Mutex<Option<Connection>>,
}

impl Writer {
    pub fn new(path: PathBuf, busy_timeout: Duration) -> Self {
        Self {
            path,
            busy_timeout,
            conn: Mutex::new(None),
        }
    }

    fn open(&self) -> Result<Connection, String> {
        if !self.path.exists() {
            return Err(format!(
                "저장소 파일이 없습니다 — {} (Node 가 처음 기동할 때 만든다)",
                self.path.display()
            ));
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(&self.path, flags)
            .map_err(|e| format!("{} 쓰기 열기 실패: {e}", self.path.display()))?;
        conn.busy_timeout(self.busy_timeout)
            .map_err(|e| format!("busy_timeout 설정 실패: {e}"))?;
        let mode: String = conn
            .query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))
            .map_err(|e| format!("journal_mode=WAL 설정 실패: {e}"))?;
        if !mode.eq_ignore_ascii_case("wal") {
            return Err(format!("journal_mode 가 WAL 이 아닙니다({mode}) — 쓰지 않습니다"));
        }
        Ok(conn)
    }

    /// 쓰기 연결로 `f` 를 블로킹 스레드에서 실행한다(한 번에 하나).
    pub async fn write<T, F>(self: &Arc<Self>, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    {
        let me = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            // 잠금 중 패닉은 f 안에서만 날 수 있고, 그때 연결은 온전하다(rusqlite 가 문장을 정리한다).
            let mut slot = me.conn.lock().unwrap_or_else(PoisonError::into_inner);
            if slot.is_none() {
                *slot = Some(me.open()?);
            }
            match slot.as_ref() {
                Some(conn) => f(conn),
                None => Err("쓰기 연결을 열지 못했습니다".to_string()),
            }
        })
        .await
        .map_err(|e| format!("쓰기 작업이 중단됐습니다: {e}"))?
    }
}

/// 표가 있는가(sqlite_master).
pub fn table_exists(conn: &Connection, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [name],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

/// 열이 있는가(PRAGMA table_info). 표가 없으면 false.
pub fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare("SELECT name FROM pragma_table_info(?1)")
        .map_err(|e| e.to_string())?;
    let names = stmt
        .query_map([table], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for name in names {
        if name.map_err(|e| e.to_string())? == column {
            return Ok(true);
        }
    }
    Ok(false)
}
