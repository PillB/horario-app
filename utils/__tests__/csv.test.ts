/**
 * CSV for spreadsheets (CHG-111). Expected values come from the rules, not the
 * code: Excel's list separator follows the regional decimal mark (CLDR: es-PE
 * and es-MX use a point, es-ES / es-AR / pt-BR a comma), RFC 4180 quoting and
 * CRLF, the UTF-8 byte order mark, and OWASP's list of formula triggers.
 */
import { BOM, csvCell, csvDialectFor, csvNumber, toCsv, unguardCell } from '@/utils/csv';

const PERU = { separator: ',', decimal: '.' } as const;
const SPAIN = { separator: ';', decimal: ',' } as const;

describe('csvDialectFor', () => {
  it.each([
    ['es-PE', PERU],
    ['es-MX', PERU],
    ['en-US', PERU],
    ['es-ES', SPAIN],
    ['es-AR', SPAIN],
    ['pt-BR', SPAIN],
    ['es', SPAIN], // CLDR "es" (Spain) uses the comma
    ['not a locale!', PERU],
  ])('%s → %j', (locale, dialect) => {
    expect(csvDialectFor(locale)).toEqual(dialect);
  });
});

describe('csvNumber', () => {
  it.each([
    [1.5, 2, PERU, '1.50'],
    [1.5, 2, SPAIN, '1,50'],
    [-10.016, 2, PERU, '-10.02'],
    [-0.004, 2, PERU, '0.00'], // never "-0.00"
    [3, 0, SPAIN, '3'],
  ])('%d with %d decimals → %s', (value, digits, dialect, text) => {
    expect(csvNumber(value, digits, dialect)).toBe(text);
  });
});

describe('csvCell', () => {
  it.each([
    ['=HYPERLINK("http://x","y")', PERU, `"'=HYPERLINK(""http://x"",""y"")"`],
    ['+51 999', PERU, "'+51 999"],
    ['-2+3', PERU, "'-2+3"],
    ['@SUM(A1)', PERU, "'@SUM(A1)"],
    ['\tcmd', PERU, "'\tcmd"],
    ['\rcmd', PERU, `"'\rcmd"`],
    ['Ana, María', PERU, '"Ana, María"'],
    ['Ana, María', SPAIN, 'Ana, María'],
    ['Ana; María', SPAIN, '"Ana; María"'],
    ['line\nbreak', PERU, '"line\nbreak"'],
    ['José', PERU, 'José'],
  ])('text %j → %j', (value, dialect, cell) => {
    expect(csvCell(value, dialect)).toBe(cell);
  });

  it('writes a negative number as a number, without the formula guard', () => {
    expect(csvCell(-1.5, PERU)).toBe('-1.50');
    expect(csvCell(-1.5, SPAIN)).toBe('-1,50');
  });

  it('writes a number that is not finite as an empty cell', () => {
    expect(csvCell(Number.NaN, PERU)).toBe('');
  });
});

describe('toCsv', () => {
  it('starts with the byte order mark and ends every line with CRLF', () => {
    expect(toCsv([['Persona', 'Horas'], ['José', 7.5]], SPAIN)).toBe(`${BOM}Persona;Horas\r\nJosé;7,50\r\n`);
    expect(BOM).toBe('﻿');
  });
});

describe('unguardCell', () => {
  const comma = { separator: ',', decimal: '.' } as const;
  it.each(['=SUM(A1)', '+51987654321', '-1+2', '@cmd', '\tx'])('reads back what csvCell guarded: %j', (value) => {
    expect(unguardCell(csvCell(value, comma))).toBe(value);
  });
  it.each(["'Tis", "'", 'plain', "''=x"])('leaves an apostrophe that guards nothing: %j', (value) => {
    expect(unguardCell(value)).toBe(value);
  });
});
