import { readTabular, type TabularData } from "@cch/ingest";

export type GridData = TabularData;

/**
 * Windowed tabular view for the review UI; the reader is shared with the
 * agent's `read_table` tool so UI and agent see identical rows.
 */
export const buildGrid = (
  data: Buffer,
  opts: { kind: "csv" | "xlsx"; sheet?: string; start?: number; max?: number },
): Promise<GridData> => readTabular(data, opts);
