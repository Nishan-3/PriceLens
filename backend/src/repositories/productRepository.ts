import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
export interface QueryExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

export type DatabaseExecutor = Pool | PoolClient | QueryExecutor;
