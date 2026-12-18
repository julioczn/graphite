<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="Graphite logo">
</p>

<h1 align="center">Graphite</h1>

<p align="center">
  A free, open-source and keyboard-friendly database client (GUI) for <b>24 databases</b>: SQL, NoSQL and cloud warehouses<br>
  on macOS, Windows and Linux, with an AI assistant and an MCP server for your own agents.
</p>

<p align="center">
  <a href="https://github.com/julioczn/graphite/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/julioczn/graphite?label=release&color=555"></a>
  <a href="https://github.com/julioczn/graphite/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/julioczn/graphite/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-555"></a>
  <img alt="macOS, Windows and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-555">
</p>

<p align="center">
  <a href="https://julioczn.github.io/graphite/">Website</a> ·
  <a href="https://github.com/julioczn/graphite/releases/latest">Download</a> ·
  <a href="README.pt-BR.md">Português</a>
</p>

![Graphite: SQL editor with results](docs/assets/screenshots/query.png)

## Features

- **SQLite, PostgreSQL, MySQL, MariaDB, TiDB, CockroachDB, GreengageDB and LibSQL/Turso** ([full list](#supported-databases)) with saved connections (passwords encrypted by the OS keychain), a
  **Test** button, **Import from URL** (paste `postgres://…`, `mysql://…`, `mongodb+srv://…`, JDBC, `DATABASE_URL=…`,
  libpq or ADO.NET strings and the form fills itself in) and a ready-to-use **demo** database.
- **Several connections at once**: each open connection gets a tab on top and keeps its own tabs, results and
  transaction. **Side by side** (`⌘/Ctrl+\`) shows two of them next to each other, handy for comparing databases.
- **SQL editor** (CodeMirror 6): table/column autocomplete (tables picked after `FROM`/`JOIN` get an alias), current-statement highlight, several results per run,
  inline errors, results capped at 100 rows by default (change it in the status bar). `⌘/Ctrl+Enter` runs everything or the selection, `⌘/Ctrl+Shift+Enter` runs the statement under the cursor.
- **SQL snippets**: type a shortcut (`sel`, `ij`, `ups`, `ct`…) and pick it from autocomplete; templates adapt to each database.
- **Table browser**: pagination, sorting, `WHERE` filter, structure tab (columns, indexes, DDL).
- **Inline editing** of tables and query results (when the primary key is in the result), applied in a single
  transaction. Right-click actions on cells, headers and rows: copy as value / JSON / `INSERT`, set `NULL`, filter by value…
  Shift-click or Shift+arrows select a range of cells, or of rows from the row numbers; `Cmd/Ctrl+C` copies it as
  tab-separated text that pastes straight into a spreadsheet.
- **Generate SQL** from any table: `SELECT`, `SELECT` with `JOIN`s following the foreign keys, `INSERT`, `UPDATE`, `DELETE`.
- **Auto-commit or manual transactions** per connection, with commit/rollback (PostgreSQL uses savepoints so one error
  doesn't abort the transaction).
- **Reconnect in place**: when the server drops a connection, its tabs stay open and one click brings it back, on the
  same database and commit mode.
- **ER diagram** with automatic layout, inferred relations, search, keys-only mode and SVG/PNG export.
- **Backup and restore** in `.sql` / `.sql.gz` without `pg_dump` or `mysqldump`, streamed, with progress and cancel.
- **Export** tables or full query results to Excel (`.xlsx`), CSV, JSON, JSON Lines or SQL `INSERT`s, with no row limit.
  Excel files keep each value's type (numbers, dates, text with its leading zeros), one sheet per table, with a frozen
  header and filters.
- **Query data files with SQL**: open a CSV, TSV, Excel, Parquet or JSON file, or a whole folder of them, as a
  connection. Each file (each sheet, in a workbook) is a table you can join, filter, export or copy into a real
  database; CSVs are read in place, so a query always sees the file as it is. Decimal comma, `;` separators and
  Latin-1 files are recognised, and the files are never changed.
- **Import** CSV, TSV, JSON, JSON Lines or Excel (`.xlsx`) into a table, existing or created from the file: column
  mapping, decimal comma and day/month dates detected, empty-as-NULL, all-or-nothing or skipping bad rows.
- **Copy between connections**: tables or a query result from one open connection to another, across engines
  (PostgreSQL → MySQL, SQLite → SQL Server…), creating the missing tables with mapped types.
- **Database objects** in the sidebar: views, materialized views, functions, procedures, triggers, sequences, types,
  events and packages, with their code one click away (open, edit, run). **Find usages** of a table or function in
  that code and in saved queries.
- **Table designer**: create or change a table (columns, primary key, indexes, foreign keys) in a form and see the
  `CREATE` / `ALTER` script for your engine before applying it (SQLite tables are rebuilt when it has no `ALTER` for
  the change).
- **Query plans**: `⌘/Ctrl+E` shows `EXPLAIN` as a tree with each step's share of the cost or, with ANALYZE, of the
  real time; full scans and row estimates off by 10× stand out. Writes run under ANALYZE are rolled back.
- **Schema compare** between two schemas or connections, even of different engines, with the migration script, and
  **data compare** of two tables by key with the `INSERT` / `UPDATE` / `DELETE` script that syncs them.
- **Charts** from any result (bars or lines, one or more numeric columns), a **SQL formatter** (`Shift+Alt+F`) and a
  **test data generator** that fills a table with plausible values (names, e-mails, cities, dates, prices…),
  following foreign keys.
- **Administration**: live sessions with cancel / end, locks and who blocks whom, users and roles with their grants
  (and `CREATE USER` / `GRANT` templates), and server health (size, cache hit rate, largest tables, unused indexes)
  for PostgreSQL, MySQL, SQL Server, Oracle and ClickHouse (server numbers also for SQLite and DuckDB).
- **Editor helpers**: hints while you type (`UPDATE`/`DELETE` without `WHERE`, `= NULL`, unknown tables, `JOIN`
  without `ON`), a confirmation before running a whole-table `UPDATE`/`DELETE`, **rename** with `F2` (every use of
  the name in the script, strings and comments left alone), **Vim mode**, optional syntax colors, and a **local
  history** of each query tab with a diff and restore.
- History per connection, saved queries, quick search (`⌘/Ctrl+P`), tabs, and the full list of keyboard shortcuts
  (`⌘/Ctrl+Shift+/` or the keyboard button).
- **Shortcut profiles**: coming from **DBeaver**, **MySQL Workbench**, **DataGrip** or **SQL Server Management
  Studio**? Pick yours at the top of the shortcuts list and keep the keys you already know. Graphite's are the default.
  **Customize** changes any of them: click +, press the keys, and Graphite tells you which action gave it up.
- **English, Português (Brasil) and Español**: follows the system language, switch any time from the globe icon.

<details>
<summary>Snippet shortcuts</summary>

| Query | Joins | Change data | Schema | Diagnostics |
|---|---|---|---|---|
| `sel` `seld` `cnt` `grp` `pag` `busca` `entre` `cte` `case` `exists` `in` `rank` `dup` | `ij` `lj` `rj` `fj` `cj` `antij` `j3` | `ins` `insm` `inss` `insr` `ups` `upd` `updj` `del` `delj` `tx` | `ct` `addcol` `dropcol` `rencol` `idx` `uidx` `fk` `view` `drop` | `exp` `cols` `tam` `proc` |

`Tab` / `Shift+Tab` move between fields and `Esc` leaves. The **Snippets** toolbar button lists them all with search.
</details>

| ER diagram | Approving an agent's change |
|---|---|
| ![ER diagram](docs/assets/screenshots/er.png) | ![Approval dialog](docs/assets/screenshots/approval.png) |

## Supported databases

| Database | Status | Notes |
|---|---|---|
| SQLite | ✅ | Local files |
| PostgreSQL | ✅ | |
| MySQL | ✅ | |
| MariaDB | ✅ | |
| TiDB | ✅ | AI asks for approval on every query (TiDB doesn't enforce read-only transactions) |
| CockroachDB | ✅ | No Graphite backup (use CockroachDB's own `BACKUP`) |
| GreengageDB | ✅ | |
| LibSQL / Turso | ✅ | Remote URL + token; no manual transaction mode |
| SQL Server / Azure SQL | ✅ | Wide decimals in free-form queries lose precision (driver limitation); `CAST` them |
| Oracle Database | ✅ | Thin mode (no Instant Client); "database" = service name |
| ClickHouse | ✅ | HTTP; no transactions (read-only grid); AI reads with `readonly=1` |
| Trino / Starburst | ✅ | "Database" = `catalog` or `catalog.schema`; read-only grid |
| Firebird 3+ | ✅ | "Database" = path or alias on the server |
| DuckDB | ✅ | Local `.duckdb` file; AI asks for approval on every query |
| Data files (CSV, TSV, Excel, Parquet, JSON) | ✅ | A file or a folder, read-only: each file is a table (each sheet of a workbook); queried through an in-memory DuckDB |
| Snowflake | 🧪 beta | Programmatic Access Token; read-only grid; not yet tested against a real account |
| BigQuery | 🧪 beta | Service account key (JSON); read-only grid; tested with the open-source emulator |
| MongoDB | ✅ | mongosh-style commands (`db.orders.find({…})`); JSON filter; grid editing keeps BSON types |
| Redis / Valkey | ✅ | redis-cli commands, one per line; keys browsed and edited by type (atomic `MULTI/EXEC`) |
| Apache Cassandra / ScyllaDB | ✅ | CQL; keyspaces in the picker; pages without a total; grid edits as one logged batch |
| Amazon DynamoDB | ✅ | PartiQL; access key + secret (or DynamoDB Local); grid edits in one transaction, attribute types kept |
| SurrealDB | ✅ | SurrealQL over HTTP; namespace + database; grid edits in one transaction, field types kept |
| Amazon Redshift | 🧪 beta | Not yet tested against a real cluster |
| StarRocks | ✅ | No transactions (read-only grid); AI asks for approval on every query |

On the non-relational databases the AI asks for approval on every command, since none of them offers a read-only mode
the app could rely on. They all support grid editing; key columns (`_id`, primary/partition/sort keys, `id`) stay
read-only, since they identify the row.

## AI: bring your own model or agent

Two ways to use your own AI, sharing the same tools (list connections, schemas and tables, describe a table,
schema summary with foreign keys, run SQL):

- **Built-in assistant** (✦ in the sidebar): a chat next to the editor using the **Anthropic API** (Claude) or any
  **OpenAI-compatible** provider, including local models (Ollama, LM Studio). It reads the schema, runs reads on its
  own, gives you SQL with **Insert** / **New tab** buttons, and failing queries get a **Fix with AI** button. The model
  list is loaded live from the provider. Your API key is encrypted on your machine, stored per provider, and never sent
  back to the window or to another provider.
- **MCP server** for external agents (Claude Code, Cursor, VS Code, Claude Desktop via `mcp-remote`): turn it on in
  **AI and agents → External agents**, which shows ready-to-paste configs. It only listens on `127.0.0.1`, requires a
  token, and rejects browser requests (`Origin`) or other `Host` headers.

![MCP server settings](docs/assets/screenshots/mcp.png)

**How your data stays safe** ([`electron/lib/aiquery.cts`](electron/lib/aiquery.cts)):

- **Reads** (`SELECT`, `WITH`, `EXPLAIN`, `SHOW`…) run in a read-only mode **enforced by the database itself**
  (`BEGIN READ ONLY`, `SET SESSION TRANSACTION READ ONLY`, `PRAGMA query_only`), with a 30 s timeout and only the first
  rows fetched. A write disguised as a read (`WITH … DELETE`, `EXPLAIN ANALYZE DELETE`, `nextval()`) fails instead of running.
- **Anything else** opens an **approval dialog** in Graphite showing who asked, the connection and every statement.
  Approved scripts run in a transaction; rejected ones don't run and the agent is told so. Read-only connections never allow writes.
- Agents use their **own sessions**, never your open transaction. Every call is listed in **AI → Activity**.

> [!IMPORTANT]
> Whoever has the MCP token can **read** every saved connection without asking. Treat it like a password and
> regenerate it if it leaks.

## Install

Download the latest build from **[Releases](https://github.com/julioczn/graphite/releases/latest)**.

### macOS (Apple Silicon and Intel)

Open `Graphite-<version>-arm64.dmg` (Apple Silicon) or `-x64.dmg` (Intel) and drag Graphite to Applications.

The app is ad-hoc signed but **not notarized** (no paid Apple Developer ID), so Gatekeeper blocks the first launch.
Either go to **System Settings → Privacy & Security → Open Anyway**, or run:

```bash
xattr -dr com.apple.quarantine /Applications/Graphite.app
```

On the Mac, shortcuts use `⌘` instead of `Ctrl` (the interface already shows `⌘`), and `⌫` in the grid works as `Del`.

### Windows (x64, Windows 10 or 11)

Run `Graphite-Setup-<version>.exe`. It installs for your user only (no admin rights), lets you pick the folder, adds
Start menu and desktop shortcuts, and in-app updates reinstall silently in the same place. Or unzip the portable
`Graphite-<version>-win-x64.zip` and run `Graphite.exe` (portable copies don't update themselves).

The installer isn't code-signed yet, so SmartScreen may show "Windows protected your PC": click **More info → Run
anyway**.

### Linux (x64)

```bash
sudo apt install ./graphite_<version>_amd64.deb        # Debian, Ubuntu, Mint, Pop!_OS
sudo dnf install ./graphite-<version>.x86_64.rpm       # Fedora, RHEL, Rocky, AlmaLinux, CentOS Stream
sudo pacman -U ./graphite-dbclient-<version>-x86_64.pacman   # Arch, Manjaro, EndeavourOS
```

The packages install to `/opt/Graphite` and add the `graphite` command and a menu entry; remove with
`apt remove graphite`, `dnf remove graphite` or `pacman -R graphite-dbclient` (on Arch the name `graphite` belongs to
the SIL Graphite font library). Each one updates itself through its own package
manager (it asks for your password). Or use the portable `Graphite-<version>.AppImage` (`chmod +x` and run) on any
distribution. On Ubuntu 23.10+ the `.deb` adds an AppArmor profile so Electron's sandbox works.

Every release is smoke-tested before it's published: on macOS, on Windows (the portable build and the installer) and
on Linux, where the `.rpm`, pacman and `.deb` packages are installed and started in clean Rocky Linux 9, Fedora, Arch
and Ubuntu containers.

### TLS / SSL

With **Use SSL**, pick how the server certificate is checked: *encrypt only*, *verify the CA*, or *verify the CA and
host name* (the default for new connections). Point to a **CA certificate** (else the system's trusted CAs are used)
and, for mutual TLS, a **client certificate and key** (PEM files; Graphite stores only their paths). Firebird encrypts
its own protocol instead; MongoDB takes its TLS options in the connection URL (`tls=true&tlsCAFile=…`).

### SSH tunnel

For a database behind a bastion, tick **Connect through an SSH tunnel** and enter the SSH server, user and how to log
in: a **private key** (empty = `~/.ssh/id_ed25519`, `id_ecdsa` or `id_rsa`; a passphrase if it has one), a
**password**, or the **SSH agent**. The database's host and port are then as seen from the SSH server (`localhost` if
the database runs on it). TLS still checks the certificate against the real host name. The SSH server's key is
recorded on the first connection and a changed key is refused. Works for every engine reached at a host and port, and
for MongoDB with a `mongodb://` URL (one host). The password or passphrase is saved encrypted like the database
password and never goes to GitHub; the import from other tools brings the tunnel settings along.

### Updates

Graphite checks this repository's releases when it opens and every 6 hours, shows **Update available** in the
sidebar, and downloads and installs the new version for you: the file is checked against the SHA-256 that GitHub
publishes for it, then Graphite restarts on the new version (macOS `.app`, AppImage, or `.deb` via `pkexec`). Turn the
automatic check off in the same dialog; the check is a plain request to the GitHub API with nothing about you or your
databases.

### Workspaces and GitHub sync

A **workspace** groups saved connections, saved queries, your own snippets, the tabs left open on each connection and
per-connection preferences (commit mode, last schema). Pick or create one at the top of the connection screen; what
you had before is in the first one.

- **Export / import** a workspace as YAML or JSON from the same menu. Importing creates a new workspace.
- **Sync with GitHub**: link a workspace to a folder in a *private* repository of yours. Sign in with GitHub or a
  fine-grained token that can only write that repository's contents. The workspace becomes readable files
  (`<folder>/workspace.yml`, `<folder>/queries/*.sql`, one commit per sync). Graphite syncs when it opens, every 10
  minutes and shortly after a change. A query edited on two machines at once keeps both versions instead of
  overwriting one. The sync state (synced, syncing, failed, signed out) shows under the workspace picker and in the
  status bar.
- **Your preferences on every computer**: shortcuts (profile and the keys you changed), editor options and the row
  limit sync on their own to `.graphite/settings.yml` in the same repository, from the same dialog. Linking a workspace
  turns this on; on a new computer, opening a workspace from that repository brings them. When two computers change
  different things both stay; when they change the same one, the later change wins.
- **Import from other tools**: Graphite finds the connections saved by DBeaver, DataGrip / IntelliJ, Beekeeper Studio,
  TablePlus, pgAdmin 4, MySQL Workbench, Sequel Ace / Sequel Pro, DbGate, MongoDB Compass, RedisInsight and VS Code
  SQLTools / Azure Data Studio on this machine, or reads a file you pick (also Navicat `.ncx` and HeidiSQL exported
  settings). Every DBeaver project counts, including ones kept outside its workspace folder. Pick which connections to bring, into the current workspace or a new one. Saved passwords come along
  when the tool keeps them in its own files (DBeaver, Beekeeper, DbGate, Navicat, HeidiSQL); those in the system
  keychain stay there. DBeaver scripts and Beekeeper favorites become saved queries. SSH tunnel settings come along;
  when a tool only says a tunnel was used, the connection is flagged so you can fill it in.
- **Passwords and tokens never leave your machine**: they're stripped from exports and from the repository. On
  another machine you type each password once. Public repositories are refused.

### Where your data lives

Saved connections, history and settings stay on your machine: `~/Library/Application Support/Graphite` (macOS) or
`~/.config/Graphite` (Linux). Graphite has no telemetry; it only talks to your databases, to your AI provider if you set one up, and to GitHub to
check for updates (can be turned off) and, if you link a workspace, to sync it.

## Build from source

Requires **Node.js 22.18+** (scripts run as TypeScript straight on Node).

```bash
git clone https://github.com/julioczn/graphite.git
cd graphite
npm install
npm run dev        # tsc --watch + Vite with hot reload + Electron
npm start          # production build + Electron
npm run typecheck  # tsc + vue-tsc over every part
npm run dist:mac   # release/Graphite-<version>-{arm64,x64}.dmg and .zip (on a Mac)
npm run dist       # release/Graphite-<version>.AppImage and graphite_<version>_amd64.deb
npm run i18n:check # translation coverage
```

`GRAPHITE_PROFILE_DIR=/some/folder npm start` runs with a separate profile (settings, connections, demo), handy for testing.

### Project structure

```
electron/
  main.cts        windows, native dialogs, safeStorage, utility process + MessagePorts
  preload.cts     window.graphite: RPC over a MessagePort + whitelisted IPC
  utility.cts     database process: handlers for conn/*, query/*, table/*, app/*
  ai/             hub (tools, agent sessions, approvals), mcp (server), assistant (chat)
  drivers/        types.cts (the Driver contract), sqlite, postgres (pg), mysql (mysql2), libsql, mssql (tedious), oracle (oracledb),
                  clickhouse, trino, firebird (node-firebird), duckdb (@duckdb/node-api),
                  snowflake, bigquery, mongodb, redis (ioredis), cassandra (cassandra-driver), dynamodb, surrealdb
  lib/            app database, demo, backup/restore/export, read-only guard for AI queries,
                  objects, admin, explain, import/transfer, test data, schema/data compare
shared/
  ddl.mts         CREATE / ALTER generation and type mapping between engines
  engines.mts     database engines: family, defaults and capabilities
  sql.mts         statement splitter (utility and renderer)
  i18n.mts        translations for every process + locales/en.mts, locales/es.mts
  bridge.mts      types of window.graphite (preload ↔ renderer)
src/              Vue 3 renderer (components/, lib/)
site/site.ts      website script, built into docs/site.js (npm run build:site)
docs/             website (GitHub Pages) and screenshots
```

All database work happens in a separate utility process that talks to the window over a `MessagePort`; the window
itself is sandboxed with context isolation and no Node.js access.

Everything is TypeScript (strict). `electron/` and `shared/` are compiled file by file by `tsc` into `out/`
(`.cts` → `.cjs`, `.mts` → `.mjs`), which is what Electron runs and packages; the renderer goes through Vite. Relative
imports name the source file (`./x.cts`) and `tsc` rewrites them; lazy `require()` calls name the emitted file
(`./x.cjs`).

## Translations

The Portuguese text is the translation key: `t('Nova conexão')`, `t('Tabela {name}', { name })`, plurals with
`t('{n} linha|{n} linhas', { n })`. English and Spanish live in [`shared/locales`](shared/locales). To add a language,
copy `en.mts`, translate the values and register it in [`shared/i18n.mts`](shared/i18n.mts);
`npm run i18n:check` lists anything missing. Corrections from native speakers are very welcome.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). For security issues, please follow
[SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

[MIT](LICENSE) © Julio Zimmermann
