/** A report as data: the screen, the PDF and the spreadsheet all print exactly this. */
import type { Software } from './blocks.js';

export type CellType = 'text' | 'money' | 'number';

export interface ReportColumn {
  key: string;
  label: string;
  type?: CellType;
  /** Width relative to the other columns (1 = normal). */
  width?: number;
  /** Add this column up in the totals row. */
  total?: boolean;
}

export type ReportRow = Readonly<Record<string, string>>;

export interface ReportData {
  title: string;
  company: { name: string; tin: string };
  branch: string;
  /** Null for reports that show the present state. */
  period: string | null;
  /** Manila date and time, as printed. */
  generatedAt: string;
  generatedBy: string;
  columns: readonly ReportColumn[];
  rows: readonly ReportRow[];
  totals: ReportRow | null;
  notes: readonly string[];
  software: Software;
}

/** The lines above the table. */
export const headingLines = (d: ReportData): string[] => [
  d.company.name,
  `TIN ${d.company.tin}`,
  d.title,
  `Branch: ${d.branch}${d.period ? `   Period: ${d.period}` : ''}`,
];

/** The software's name and version, printed under every report. */
export const footerLine = (d: ReportData): string =>
  `${d.software.name} ${d.software.version} (${d.software.release}) · ` +
  `Generated ${d.generatedAt} by ${d.generatedBy}`;
