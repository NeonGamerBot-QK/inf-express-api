const KeyvPostgres = require("@keyv/postgres");
const { pool: getSharedPool } = require("@keyv/postgres/dist/pool");

/**
 * KeyvPostgres caches its initial connection promise forever. If the first
 * connect or CREATE TABLE fails (DB restarting, brief network blip at boot),
 * the cached value becomes a boolean and every later query throws
 * "query is not a function" until the process restarts.
 *
 * This subclass keeps the same API but retries table setup on failure and
 * runs queries straight through the shared pg pool, which reconnects itself.
 */
class ResilientKeyvPostgres extends KeyvPostgres {
  /**
   * @param {object} options - Same options as KeyvPostgres (uri, table, ...).
   */
  constructor(options) {
    super(options);
    this.tableReadyPromise = null;

    /**
     * Runs a SQL statement, making sure the table exists first.
     * @param {string} sqlString - Parameterized SQL statement.
     * @param {Array} values - Values for the statement placeholders.
     * @returns {Promise<Array>} The result rows.
     */
    this.query = async (sqlString, values) => {
      const pgPool = getSharedPool(this.opts.uri, this.opts);
      await this.ensureTableExists(pgPool);
      const result = await pgPool.query(sqlString, values);
      return result.rows;
    };
  }

  /**
   * Creates the key/value table once. A failed attempt is discarded so the
   * next query retries instead of caching the failure.
   * @param {import("pg").Pool} pgPool - Pool used to run the statement.
   * @returns {Promise<void>}
   */
  ensureTableExists(pgPool) {
    if (!this.tableReadyPromise) {
      const { schema, table, keySize } = this.opts;
      const createSchema =
        schema !== "public" ? `CREATE SCHEMA IF NOT EXISTS ${schema}; ` : "";
      const createTable = `${createSchema}CREATE TABLE IF NOT EXISTS ${schema}.${table}(key VARCHAR(${Number(keySize)}) PRIMARY KEY, value TEXT )`;
      this.tableReadyPromise = pgPool.query(createTable).then(
        () => undefined,
        (error) => {
          this.tableReadyPromise = null;
          throw error;
        },
      );
    }
    return this.tableReadyPromise;
  }
}

module.exports = ResilientKeyvPostgres;
