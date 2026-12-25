/**
 * CSV for spreadsheets (CHG-111).
 *
 * Excel opens a .csv with the list separator of the computer's regional
 * settings, and that follows the decimal separator: where the decimal mark is a
 * comma (Spain, Argentina, Chile, Colombia, Brazil, Poland…) the list separator
 * is ";", where it is a point (Peru, Mexico, the US…) it is ",". So the dialect
 * is chosen from the locale's decimal mark (Intl, CLDR data): es-PE → "," and
 * "1.5"; es-ES → ";" and "1,5". The file starts with a UTF-8 byte order mark,
 * which is how Excel on Windows knows the file is UTF-8 (else "José" shows as
 * "JosÃ©"). No "sep=" line: with it Excel ignores the byte order mark.
 *
 * Formula injection (OWASP "CSV Injection"): a text cell that starts with
 * =, +, -, @, tab or carriage return is run as a formula by spreadsheet
 * programs. Such a text cell gets a leading apostrophe. Numbers this module
 * formats itself are written as numbers ("-1.5" stays a number).
 */

export type CsvDialect = { separator: ',' | ';'; decimal: '.' | ',' };

export const BOM = '﻿';

/** The dialect Excel expects on a computer set to `locale` (a BCP 47 tag such as "es-PE"). */
export function csvDialectFor(locale: string): CsvDialect {
  let decimal: '.' | ',' = '.';
  try {
    const part = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal');
    if (part?.value === ',') decimal = ',';
  } catch {
    // An unknown tag: the point, as Intl's root locale.
  }
  return decimal === ',' ? { separator: ';', decimal: ',' } : { separator: ',', decimal: '.' };
}

const FORMULA_START = /^[=+\-@\t\r]/;

/** A number with `digits` decimals in the dialect's mark; never "-0". */
export const csvNumber = (value: number, digits: number, dialect: CsvDialect): string => {
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits;
  // -0.004 rounds to -0, which toFixed prints as "-0.00".
  const text = (rounded === 0 ? 0 : rounded).toFixed(digits);
  return dialect.decimal === ',' ? text.replace('.', ',') : text;
};

/** One cell: a number as formatted by csvNumber, else text guarded against formulas and quoted when needed. */
export const csvCell = (value: string | number, dialect: CsvDialect, digits = 2): string => {
  if (typeof value === 'number') return Number.isFinite(value) ? csvNumber(value, digits, dialect) : '';
  const guarded = FORMULA_START.test(value) ? `'${value}` : value;
  return /["\r\n]/.test(guarded) || guarded.includes(dialect.separator) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
};

/** The whole file: byte order mark, one line per row, CRLF line ends (RFC 4180). */
export const toCsv = (rows: readonly (readonly (string | number)[])[], dialect: CsvDialect, digits = 2): string =>
  BOM + rows.map((row) => row.map((cell) => csvCell(cell, dialect, digits)).join(dialect.separator)).join('\r\n') + '\r\n';

/**
 * Reads back a cell that csvCell guarded: "'=SUM(A1)" → "=SUM(A1)", "'+51…" → "+51…". Only an
 * apostrophe in front of a formula start is removed, so "'Tis" stays as typed (CHG-163).
 */
export const unguardCell = (value: string): string => (/^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value);
