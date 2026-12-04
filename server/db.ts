import { readdir, readFile } from "node:fs/promises";
import pg from "pg";
import { repoPath } from "./paths.js";

/** SQL migrations in the repository's `migrations/`, applied in file-name order, each once. */
const migrationsDir = repoPath("migrations/");

async function migrationFiles(): Promise<{ name: string; sql: string }[]> {
  const names = (await readdir(migrationsDir)).filter((n) => n.endsWith(".sql")).sort();
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(migrationsDir + name, "utf8") })));
}

/** A string that changes whenever any migration changes. */
export async function migrationsFingerprint(): Promise<string> {
  return (await migrationFiles()).map((m) => `${m.name}\n${m.sql}`).join("\n");
}

/** What Cronk logs when Postgres drops an idle pooled connection. */
export const droppedConnectionMessage = "Postgres dropped an idle database connection; a new one replaces it on next use";

/** Reports a dropped idle connection on stderr, for when there is no app logger. */
export function reportDroppedConnection(error: Error): void {
  console.error(`${droppedConnectionMessage}: ${error.message}`);
}

/**
 * A pool of connections to Cronk's database. When Postgres drops a connection while it sits idle in the pool (a
 * restart, a failover, `pg_terminate_backend`, a proxy's idle timeout), the pool lets it go and opens a new one on
 * next use; `onIdleError` hears of it. Without a listener the pool's `error` event would end the process.
 *
 * Its connections turn Postgres's JIT compilation off. Access checks and Ticket columns make Cronk's queries large
 * subquery trees over small tables, so the planner's cost estimates pass JIT's thresholds and compiling took seconds
 * per query (the Inbox's main query: 8 to 15 s compiling, 36 ms without), filling the pool until every request waited.
 */
export function createPool(connectionString: string, onIdleError: (error: Error) => void = reportDroppedConnection): pg.Pool {
  const pool = new pg.Pool({ connectionString, options: "-c jit=off" });
  pool.on("error", onIdleError);
  return pool;
}

/**
 * Applies the migrations not yet applied, in file-name order. With `before`, stops short of that migration and
 * those after it, as a test of that migration needs.
 */
export async function migrate(pool: pg.Pool, { before }: { before?: string } = {}): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(hashtext('cronk_migrate'))");
    await client.query(
      "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
    );
    const applied = new Set(
      (await client.query<{ name: string }>("select name from schema_migrations")).rows.map((r) => r.name),
    );
    for (const migration of await migrationFiles()) {
      if (before !== undefined && migration.name >= before) break;
      if (applied.has(migration.name)) continue;
      await client.query("begin");
      try {
        await client.query(migration.sql);
        await client.query("insert into schema_migrations (name) values ($1)", [migration.name]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('cronk_migrate'))").catch(() => {});
    client.release();
  }
}

/** Whether a query failed on the named unique index or constraint. */
export function violates(error: unknown, constraint: string): boolean {
  const { code, constraint: violated } = error as { code?: string; constraint?: string };
  return code === "23505" && violated === constraint;
}

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

type OnCommit = () => void | Promise<void>;
const committed = new WeakMap<Tx, OnCommit[]>();
const committing = new WeakMap<Tx, OnCommit[]>();
const seen = new WeakMap<Tx, Set<string>>();

export async function transaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  const onCommit: OnCommit[] = [];
  const beforeCommits: OnCommit[] = [];
  committed.set(client, onCommit);
  committing.set(client, beforeCommits);
  seen.set(client, new Set());
  let result: T;
  try {
    await client.query("begin");
    result = await fn(client);
    for (const callback of beforeCommits) await callback();
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    committed.delete(client);
    committing.delete(client);
    seen.delete(client);
    client.release();
  }
  // Every callback runs, even after one fails, since the change has committed regardless.
  const failures: unknown[] = [];
  for (const callback of onCommit) {
    try {
      await callback();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  return result;
}

/**
 * Runs `callback` once the transaction commits, and never if it rolls back. The transaction
 * resolves once every such callback has, in the order they were added.
 */
export function afterCommit(tx: Tx, callback: OnCommit): void {
  const onCommit = committed.get(tx);
  if (!onCommit) throw new Error("afterCommit called outside a transaction");
  onCommit.push(callback);
}

/** Whether this is the first time the transaction is asked about `key`: true once, then false until it ends. */
export function firstInTransaction(tx: Tx, key: string): boolean {
  const keys = seen.get(tx);
  if (!keys) throw new Error("firstInTransaction called outside a transaction");
  if (keys.has(key)) return false;
  keys.add(key);
  return true;
}

/**
 * Runs `callback` inside the transaction once its work is done, just before it commits, in the order they were added;
 * one that fails rolls the transaction back. For reads that need the transaction's final state, such as who an event
 * goes to.
 */
export function beforeCommit(tx: Tx, callback: OnCommit): void {
  const callbacks = committing.get(tx);
  if (!callbacks) throw new Error("beforeCommit called outside a transaction");
  callbacks.push(callback);
}
