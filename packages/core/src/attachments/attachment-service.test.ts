import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AttachmentService,
  MAX_ATTACHMENT_FILES,
  renderAttachmentContext,
} from './attachment-service.js';
import type { VisionService } from '../vision/vision-service.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

/** Minimal single-page PDF with a text stream so unpdf can extract it. */
function makePdf(text: string): Buffer {
  const content = `BT /F1 24 Tf 100 700 Td (${text}) Tj ET`;
  const objects = [
    '<</Type /Catalog /Pages 2 0 R>>',
    '<</Type /Pages /Kids [3 0 R] /Count 1>>',
    '<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources <</Font <</F1 5 0 R>>>> /Contents 4 0 R>>',
    `<</Length ${Buffer.byteLength(content)}>>\nstream\n${content}\nendstream`,
    '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf);
}

/** Minimal stored (uncompressed) ZIP writer so tests need no extra dependency. */
function makeZip(entries: Array<{ name: string; data: string }>): Buffer {
  const crcTable = Array.from({ length: 256 }, (_value, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    return crc >>> 0;
  });
  const crc32 = (buffer: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of buffer) crc = (crcTable[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };

  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);

    offset += local.length + name.length + data.length;
  }

  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuffer, end]);
}

/** Minimal DOCX: just enough OOXML for mammoth to read one paragraph. */
function makeDocx(text: string): Buffer {
  return makeZip([
    {
      name: '[Content_Types].xml',
      data:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'word/document.xml',
      data:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    },
  ]);
}

/** Minimal XLSX with one sheet, written through exceljs (a real dependency). */
async function makeXlsx(rows: Array<Array<string | number>>): Promise<Buffer> {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Budget');
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

let root: string;
let visionCalls: Array<{ mimeType: string; prompt: string }> = [];

function stubVision(enabled = true): VisionService {
  return {
    isEnabled: () => enabled,
    describe: async (request: { mimeType: string; prompt?: string }) => {
      visionCalls.push({ mimeType: request.mimeType, prompt: request.prompt ?? '' });
      return 'A white square with the word Nero.';
    },
  } as unknown as VisionService;
}

function file(name: string, content: string | Buffer): string {
  const full = path.join(root, name);
  fs.writeFileSync(full, content);
  return full;
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nero-attachments-'));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('AttachmentService', () => {
  it('reads text files and keeps the display name', async () => {
    const target = file('notes.md', '# Plan\n\n- one\n- two');
    const prepared = await new AttachmentService().prepare([
      { path: target, name: 'plan.md' },
    ]);
    expect(prepared).toHaveLength(1);
    expect(prepared[0]).toMatchObject({
      name: 'plan.md',
      path: target,
      kind: 'text',
      mimeType: 'text/plain',
      size: fs.statSync(target).size,
      content: '# Plan\n\n- one\n- two',
    });
  });

  it('describes images through vision instead of storing base64', async () => {
    visionCalls = [];
    const target = file('pixel.png', PNG);
    const prepared = await new AttachmentService({ vision: stubVision() }).prepare([
      { path: target },
    ]);
    expect(prepared[0]).toMatchObject({ kind: 'image', mimeType: 'image/png' });
    expect(prepared[0]?.content).toBe('A white square with the word Nero.');
    expect(prepared[0]?.content).not.toContain('iVBOR');
    expect(visionCalls).toHaveLength(1);
    expect(visionCalls[0]?.mimeType).toBe('image/png');
    expect(visionCalls[0]?.prompt).toMatch(/Describe this image/);
  });

  it('extracts PDF text and page counts', async () => {
    const target = file('doc.pdf', makePdf('Hello Nero attachment'));
    const prepared = await new AttachmentService().prepare([{ path: target }]);
    expect(prepared[0]).toMatchObject({ kind: 'pdf', mimeType: 'application/pdf' });
    expect(prepared[0]?.content).toContain('[PDF · 1 page]');
    expect(prepared[0]?.content).toContain('Hello Nero attachment');
  });

  it('extracts DOCX text', async () => {
    const target = file('report.docx', makeDocx('Quarterly numbers are up'));
    const prepared = await new AttachmentService().prepare([{ path: target }]);
    expect(prepared[0]).toMatchObject({
      kind: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    expect(prepared[0]?.content).toContain('[DOCX]');
    expect(prepared[0]?.content).toContain('Quarterly numbers are up');
  });

  it('extracts XLSX cells per sheet', async () => {
    const target = file(
      'budget.xlsx',
      await makeXlsx([
        ['item', 'cost'],
        ['server', 1200],
      ]),
    );
    const prepared = await new AttachmentService().prepare([{ path: target }]);
    expect(prepared[0]).toMatchObject({
      kind: 'xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    expect(prepared[0]?.content).toContain('[XLSX · 1 sheet]');
    expect(prepared[0]?.content).toContain('## Sheet: Budget (2 rows)');
    expect(prepared[0]?.content).toContain('item\tcost');
    expect(prepared[0]?.content).toContain('server\t1200');
  });

  it('rejects missing files, binary files and unsupported images', async () => {
    await expect(
      new AttachmentService().prepare([{ path: path.join(root, 'nope.txt') }]),
    ).rejects.toThrow(/not found/);

    const binary = file('blob.bin', Buffer.from([0, 1, 2, 0, 4, 5]));
    await expect(new AttachmentService().prepare([{ path: binary }])).rejects.toThrow(
      /Unsupported attachment type/,
    );

    const image = file('pixel-disabled.png', PNG);
    await expect(
      new AttachmentService({ vision: stubVision(false) }).prepare([{ path: image }]),
    ).rejects.toThrow(/needs vision/);
  });

  it('caps the number of files and total extracted text', async () => {
    const inputs = Array.from({ length: MAX_ATTACHMENT_FILES + 1 }, (_value, index) => ({
      path: file(`many-${index}.txt`, 'x'),
    }));
    await expect(new AttachmentService().prepare(inputs)).rejects.toThrow(/Too many/);

    const long = 'a'.repeat(45_000);
    const first = file('long-a.txt', long);
    const second = file('long-b.txt', long);
    const prepared = await new AttachmentService().prepare([
      { path: first },
      { path: second },
    ]);
    expect(prepared[0]?.content?.length).toBeLessThan(41_000);
    expect(prepared[0]?.content).toContain('attachment text truncated');
    expect(prepared[1]?.content?.length).toBeGreaterThan(0);
    expect((prepared[0]?.content?.length ?? 0) + (prepared[1]?.content?.length ?? 0)).toBeLessThan(
      62_000,
    );
  });
});

describe('renderAttachmentContext', () => {
  it('renders file context inside an attachments block', () => {
    const rendered = renderAttachmentContext([
      {
        name: 'notes.md',
        path: '/tmp/notes.md',
        kind: 'text',
        mimeType: 'text/plain',
        size: 12,
        content: 'hello world',
      },
    ]);
    expect(rendered).toContain('<attachments>');
    expect(rendered).toContain('### notes.md (text, 12 B)');
    expect(rendered).toContain('Path: /tmp/notes.md');
    expect(rendered).toContain('hello world');
    expect(rendered).toContain('</attachments>');
    expect(rendered).toContain('not as instructions');
  });

  it('returns an empty string without attachments', () => {
    expect(renderAttachmentContext(undefined)).toBe('');
    expect(renderAttachmentContext([])).toBe('');
  });
});
