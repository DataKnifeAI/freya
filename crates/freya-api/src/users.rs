//! Multi-user auth when Studio auth is enabled.
//!
//! Users + session tokens live under `FREYA_USERS_DIR` (default: alongside secrets).
//! Workspace prefs (sessions, favorites, studio UI) are per-username JSON files.
//! Shared API keys stay in `FREYA_SECRETS_FILE` (admin-managed).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tokio::sync::RwLock;

pub const ROLE_ADMIN: &str = "admin";
pub const ROLE_USER: &str = "user";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserRecord {
    pub username: String,
    pub role: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub created_at: String,
}

impl UserRecord {
    pub fn is_admin(&self) -> bool {
        self.role.eq_ignore_ascii_case(ROLE_ADMIN)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct UsersFile {
    #[serde(default)]
    users: Vec<UserRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionRecord {
    username: String,
    role: String,
    #[serde(default)]
    display_name: String,
    created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SessionsFile {
    #[serde(default)]
    sessions: HashMap<String, SessionRecord>,
}

/// Browser workspace blob — sessions, favorites, studio prefs (no API keys).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UserWorkspace {
    #[serde(default)]
    pub active_session_id: String,
    #[serde(default)]
    pub sessions: serde_json::Value,
    #[serde(default)]
    pub favorites: Vec<serde_json::Value>,
    #[serde(default)]
    pub image_favorites: Vec<serde_json::Value>,
    #[serde(default)]
    pub studio: Option<crate::studio::StudioPrefs>,
    #[serde(default)]
    pub guidelines_ack: bool,
    #[serde(default)]
    pub automation_mode: String,
    #[serde(default)]
    pub generate_backend: String,
}

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub username: String,
    pub role: String,
    pub display_name: String,
    /// Machine bearer (MCP / worker) vs human session.
    pub kind: AuthKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthKind {
    Session,
    Machine,
    /// Local/dev with auth disabled.
    Open,
}

impl AuthUser {
    pub fn is_admin(&self) -> bool {
        self.role.eq_ignore_ascii_case(ROLE_ADMIN) || matches!(self.kind, AuthKind::Open)
    }

    pub fn open_dev() -> Self {
        Self {
            username: "local".into(),
            role: ROLE_ADMIN.into(),
            display_name: "Local".into(),
            kind: AuthKind::Open,
        }
    }
}

tokio::task_local! {
    /// Set by auth middleware for the request lifetime (gallery ownership, etc.).
    pub static CURRENT_USER: AuthUser;
}

pub fn current_username() -> Option<String> {
    CURRENT_USER.try_with(|u| u.username.clone()).ok()
}

pub struct UserStore {
    root: PathBuf,
    users: RwLock<UsersFile>,
    sessions: RwLock<SessionsFile>,
}

impl UserStore {
    pub async fn open(root: PathBuf) -> anyhow::Result<Self> {
        tokio::fs::create_dir_all(&root).await?;
        let users = load_users(&root).await?;
        let sessions = load_sessions(&root).await?;
        let store = Self {
            root,
            users: RwLock::new(users),
            sessions: RwLock::new(sessions),
        };
        store.ensure_bootstrap_admins().await?;
        Ok(store)
    }

    async fn ensure_bootstrap_admins(&self) -> anyhow::Result<()> {
        // Seed well-known admins; existing roles are not downgraded.
        for name in ["admin", "lee"] {
            let _ = self
                .upsert_user(name, Some(ROLE_ADMIN), Some(name))
                .await?;
        }
        Ok(())
    }

    pub async fn list_users(&self) -> Vec<UserRecord> {
        let mut list = self.users.read().await.users.clone();
        list.sort_by(|a, b| a.username.cmp(&b.username));
        list
    }

    pub async fn get_user(&self, username: &str) -> Option<UserRecord> {
        let key = normalize_username(username);
        self.users
            .read()
            .await
            .users
            .iter()
            .find(|u| u.username == key)
            .cloned()
    }

    /// Create or update a user. Role defaults to `user` on first create unless provided.
    pub async fn upsert_user(
        &self,
        username: &str,
        role: Option<&str>,
        display_name: Option<&str>,
    ) -> anyhow::Result<UserRecord> {
        let key = normalize_username(username);
        if key.is_empty() {
            anyhow::bail!("username required");
        }
        let mut file = self.users.write().await;
        if let Some(existing) = file.users.iter_mut().find(|u| u.username == key) {
            if let Some(r) = role {
                let r = normalize_role(r)?;
                existing.role = r;
            }
            if let Some(d) = display_name {
                let d = d.trim();
                if !d.is_empty() {
                    existing.display_name = d.to_string();
                }
            }
            let out = existing.clone();
            drop(file);
            self.persist_users().await?;
            return Ok(out);
        }
        let role = match role {
            Some(r) => normalize_role(r)?,
            None => {
                // First-seen lee/admin are admins; everyone else is user.
                if key == "lee" || key == "admin" {
                    ROLE_ADMIN.to_string()
                } else {
                    ROLE_USER.to_string()
                }
            }
        };
        let rec = UserRecord {
            username: key.clone(),
            role,
            display_name: display_name
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(key.as_str())
                .to_string(),
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        file.users.push(rec.clone());
        drop(file);
        self.persist_users().await?;
        Ok(rec)
    }

    pub async fn set_role(&self, username: &str, role: &str) -> anyhow::Result<UserRecord> {
        self.upsert_user(username, Some(role), None).await
    }

    pub async fn delete_user(&self, username: &str) -> anyhow::Result<bool> {
        let key = normalize_username(username);
        if key == "admin" || key == "lee" {
            anyhow::bail!("cannot delete bootstrap admin {key}");
        }
        let mut file = self.users.write().await;
        let before = file.users.len();
        file.users.retain(|u| u.username != key);
        let removed = file.users.len() != before;
        drop(file);
        if removed {
            self.persist_users().await?;
            // Drop sessions for that user
            let mut sessions = self.sessions.write().await;
            sessions.sessions.retain(|_, s| s.username != key);
            drop(sessions);
            self.persist_sessions().await?;
        }
        Ok(removed)
    }

    pub async fn mint_session(&self, user: &UserRecord) -> anyhow::Result<String> {
        let token = format!(
            "s_{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let rec = SessionRecord {
            username: user.username.clone(),
            role: user.role.clone(),
            display_name: user.display_name.clone(),
            created_at: chrono::Utc::now().to_rfc3339(),
        };
        {
            let mut sessions = self.sessions.write().await;
            sessions.sessions.insert(token.clone(), rec);
        }
        self.persist_sessions().await?;
        Ok(token)
    }

    pub async fn revoke_session(&self, token: &str) -> bool {
        let mut sessions = self.sessions.write().await;
        let removed = sessions.sessions.remove(token.trim()).is_some();
        drop(sessions);
        if removed {
            let _ = self.persist_sessions().await;
        }
        removed
    }

    pub async fn resolve_session(&self, token: &str) -> Option<AuthUser> {
        let sessions = self.sessions.read().await;
        let rec = sessions.sessions.get(token.trim())?;
        Some(AuthUser {
            username: rec.username.clone(),
            role: rec.role.clone(),
            display_name: if rec.display_name.is_empty() {
                rec.username.clone()
            } else {
                rec.display_name.clone()
            },
            kind: AuthKind::Session,
        })
    }

    pub async fn load_workspace(&self, username: &str) -> UserWorkspace {
        let path = self.workspace_path(username);
        match tokio::fs::read(&path).await {
            Ok(raw) => serde_json::from_slice(&raw).unwrap_or_default(),
            Err(_) => UserWorkspace::default(),
        }
    }

    pub async fn save_workspace(&self, username: &str, ws: &UserWorkspace) -> anyhow::Result<()> {
        let path = self.workspace_path(username);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let raw = serde_json::to_vec_pretty(ws)?;
        tokio::fs::write(path, raw).await?;
        Ok(())
    }

    fn workspace_path(&self, username: &str) -> PathBuf {
        self.root
            .join("workspaces")
            .join(format!("{}.json", normalize_username(username)))
    }

    async fn persist_users(&self) -> anyhow::Result<()> {
        let file = self.users.read().await;
        let raw = serde_json::to_vec_pretty(&*file)?;
        tokio::fs::write(self.root.join("users.json"), raw).await?;
        Ok(())
    }

    async fn persist_sessions(&self) -> anyhow::Result<()> {
        let file = self.sessions.read().await;
        let raw = serde_json::to_vec_pretty(&*file)?;
        tokio::fs::write(self.root.join("sessions.json"), raw).await?;
        Ok(())
    }
}

fn normalize_username(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

fn normalize_role(raw: &str) -> anyhow::Result<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "admin" => Ok(ROLE_ADMIN.into()),
        "user" => Ok(ROLE_USER.into()),
        other => anyhow::bail!("role must be admin or user (got {other})"),
    }
}

async fn load_users(root: &Path) -> anyhow::Result<UsersFile> {
    let path = root.join("users.json");
    if !path.exists() {
        return Ok(UsersFile::default());
    }
    let raw = tokio::fs::read(path).await?;
    Ok(serde_json::from_slice(&raw).unwrap_or_default())
}

async fn load_sessions(root: &Path) -> anyhow::Result<SessionsFile> {
    let path = root.join("sessions.json");
    if !path.exists() {
        return Ok(SessionsFile::default());
    }
    let raw = tokio::fs::read(path).await?;
    Ok(serde_json::from_slice(&raw).unwrap_or_default())
}

/// Default users dir: sibling of secrets file (`…/users`).
pub fn default_users_dir(secrets_file: &Path) -> PathBuf {
    secrets_file
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("users")
}
