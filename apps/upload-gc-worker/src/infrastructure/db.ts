import { Pool } from "pg";

import { ReferencedError, type UploadGcRepository } from "../types";

export class Database {
  private readonly pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  get connection(): Pool {
    return this.pool;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function isForeignKeyViolation(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23503";
}

export class PostgresUploadGcRepository implements UploadGcRepository {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async isReferenced(uploadId: string): Promise<boolean> {
    const { rows } = await this.db.connection.query(
      "SELECT upload.upload_is_referenced($1) AS referenced",
      [uploadId],
    );
    return rows[0].referenced === true;
  }

  async deleteRow(uploadId: string): Promise<void> {
    try {
      await this.db.connection.query("DELETE FROM upload.upload WHERE id = $1", [uploadId]);
    } catch (cause) {
      if (isForeignKeyViolation(cause)) {
        throw new ReferencedError(`upload ${uploadId} is still referenced`);
      }
      throw cause;
    }
  }
}
