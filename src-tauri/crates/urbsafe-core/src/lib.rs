//! UrbanSafe 数据底座
//!
//! 设计要点：
//! 1. 一个 SQLite 文件承载全部工具的数据，避免各工具各自为政；
//! 2. 通用实体（project / org / person / location / attachment）由底座定义，
//!    工具只贡献自己的业务表，并以外键挂到通用实体上；
//! 3. 迁移只用 `PRAGMA user_version` 顺序推进，新增工具时追加一个版本块即可。

pub mod api;
pub mod backup;
pub mod basic;
pub mod db;
pub mod defaults;
pub mod hazardwork;
pub mod inspect;
pub mod inspectdoc;
pub mod inspectpdf;
pub mod kb;
pub mod ledger;
pub mod logpdf;
pub mod media;
pub mod models;
pub mod org;
pub mod pack;
pub mod penalty;
pub mod penaltydoc;
pub mod penaltypdf;
pub mod plugin;
pub mod repo;
pub mod tpl;
pub mod xlsx;

pub use db::{
    db_healthy, migrate, now_ms, open, open_in_memory, read_version, AppError, Result,
    LATEST_VERSION,
};
pub use models::*;
pub use rusqlite::Connection;