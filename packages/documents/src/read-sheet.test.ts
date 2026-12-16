import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readSheet, SheetError } from './read-sheet.js';

const limits = { maxRows: 6, maxColumns: 5, maxCellLength: 40 };

/** A small zip, enough to stand in for what a spreadsheet program writes. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const packed = deflateRawSync(raw);
    const fileName = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(raw), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(fileName.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, fileName, packed);
    central.push(entry, fileName);
    offset += 30 + fileName.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const workbook = (sheet: string, extra: Record<string, string> = {}) =>
  zip({
    '[Content_Types].xml': '<Types/>',
    'xl/workbook.xml':
      '<workbook xmlns:r="urn:r"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
    ...extra,
  });

const text = (ref: string, v: string) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
const values = (b: Buffer) =>
  readSheet(b, limits).rows.map((r) => [r.no, ...r.cells.map((c) => c.text)]);

describe('reading CSV', () => {
  it('reads quoted values, a byte order mark and blank lines', () => {
    const csv = '﻿code,qty,name\r\n\r\nA-1,2,"Santos, Maria"\r\n';
    expect(values(Buffer.from(csv))).toEqual([
      [1, 'code', 'qty', 'name'],
      [3, 'A-1', '2', 'Santos, Maria'],
    ]);
  });

  it('refuses binary files, too many rows, columns and long values', () => {
    for (const bad of [
      Buffer.from([0xff, 0xfe, 0x00, 0x41]),
      Buffer.from('a\u0000b'),
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00]),
      Buffer.from('a\n'.repeat(7)),
      Buffer.from('1,2,3,4,5,6\n'),
      Buffer.from(`${'x'.repeat(41)}\n`),
      Buffer.from(''),
    ]) {
      expect(() => readSheet(bad, limits)).toThrow(SheetError);
    }
  });
});

describe('reading .xlsx', () => {
  it('reads shared and inline text and numbers, without binary noise', () => {
    const file = workbook(
      `<row r="1">${text('A1', 'code')}<c r="C1" t="s"><v>0</v></c></row>` +
        '<row r="4"><c r="A4"><v>33.350000000000001</v></c><c r="B4"><v>2</v></c></row>',
      { 'xl/sharedStrings.xml': '<sst><si><r><t>unit </t></r><r><t>price</t></r></si></sst>' },
    );
    expect(values(file)).toEqual([
      [1, 'code', '', 'unit price'],
      [4, '33.35', '2'],
    ]);
  });

  it('refuses formulas, macros, document types and files that open too large', () => {
    const refused: [Buffer, RegExp][] = [
      [workbook('<row r="1"><c r="A1"><f>1+1</f><v>2</v></c></row>'), /formulas/],
      [workbook('', { 'xl/vbaProject.bin': 'x' }), /macros/],
      [workbook('', { '[Content_Types].xml': '<Types a="sheet.macroEnabled.main"/>' }), /macros/],
      [
        workbook('', {
          'xl/sharedStrings.xml': '<!DOCTYPE s [<!ENTITY a "aaaa">]><sst><si><t>&a;</t></si></sst>',
        }),
        /workbook|damaged/,
      ],
      [workbook(' '.repeat(61 * 1024 * 1024)), /too large/],
      [zip({ 'readme.txt': 'not a workbook' }), /not a workbook/],
      [Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01]), /damaged/],
    ];
    for (const [file, message] of refused) {
      expect(() => readSheet(file, limits)).toThrow(message);
    }
  });
});
