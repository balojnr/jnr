import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  capCleanTextForAiPayload,
  normalizeExtractedText,
  stripDuplicateHeadersAndFooters,
  utf8ByteLength,
} from '../src/lib/textNormalization.ts';
import { extractDocxTextFromBuffer } from '../src/lib/fileProcessor.ts';
import { VAULT_LIMITS } from '../src/types/vault.ts';

test('VAULT_LIMITS supports up to 20 MB local handouts', () => {
  assert.equal(VAULT_LIMITS.MAX_FILE_BYTES, 20 * 1024 * 1024);
});

test('normalizeExtractedText collapses whitespace and rejoins hyphenated breaks', () => {
  const dirty = 'Bio-\nchemistry\t\tis   essential.\r\n\r\n\r\n  [Page 1]\nSecond   line.';
  const clean = normalizeExtractedText(dirty);
  assert.equal(clean, 'Biochemistry is essential.\n\n[Page 1]\nSecond line.');
});

test('stripDuplicateHeadersAndFooters removes repeated boilerplate while keeping [Page N] markers', () => {
  const pages = [
    '[Page 1]\nCSC 301 Operating Systems\nVirtual memory maps virtual pages to physical frames.\nUniversity Lecture Notes - 1',
    '[Page 2]\nCSC 301 Operating Systems\nPage tables live in kernel space and use TLB caching.\nUniversity Lecture Notes - 2',
    '[Page 3]\nCSC 301 Operating Systems\nPage fault handlers load missing pages from backing store.\nUniversity Lecture Notes - 3',
    '[Page 4]\nCSC 301 Operating Systems\nBelady anomaly can occur under FIFO replacement.\nUniversity Lecture Notes - 4',
  ];

  const stripped = stripDuplicateHeadersAndFooters(pages);
  assert.equal(stripped.length, 4);
  for (let i = 0; i < stripped.length; i++) {
    assert.ok(stripped[i].includes(`[Page ${i + 1}]`), `Preserves [Page ${i + 1}]`);
    assert.ok(!stripped[i].includes('CSC 301 Operating Systems'), 'Strips repeated header');
    assert.ok(!stripped[i].includes('University Lecture Notes'), 'Strips repeated footer');
  }
  assert.ok(stripped[1].includes('TLB caching'));
});

test('capCleanTextForAiPayload enforces strict < 60 KB UTF-8 JSON ceiling on massive decks', () => {
  const largeHandout = Array.from({ length: 120 }, (_, i) =>
    `[Page ${i + 1}]\nTopic ${i + 1}: Thermodynamics states that ΔG = ΔH - TΔS and equilibrium K = e^(-ΔG/RT).`
  ).join('\n\n');

  assert.ok(utf8ByteLength(largeHandout) > 10_000);
  const giantHandout = `${largeHandout}\n`.repeat(12);
  assert.ok(utf8ByteLength(giantHandout) > 100_000);

  const capped = capCleanTextForAiPayload(giantHandout, 50_000);
  assert.ok(utf8ByteLength(capped) <= 50_000, 'Capped text stays <= 50 KB UTF-8');
  assert.ok(capped.includes('[Page 1]'), 'Retains opening handout context');
  assert.ok(capped.includes('[... condensed middle sections'), 'Marks condensed region');

  const jsonPayloadBytes = utf8ByteLength(
    JSON.stringify({
      noteId: 'note_123',
      courseCode: 'CHM 201',
      fileName: 'thermodynamics_full.pdf',
      mimeType: 'application/pdf',
      title: 'Thermodynamics Full Handout',
      contentText: capped,
    })
  );
  assert.ok(jsonPayloadBytes < 60 * 1024, 'Complete API JSON body remains strictly < 60 KB');
});

test('extractDocxTextFromBuffer extracts clean paragraphs via mammoth', async () => {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>Organic Chemistry Exam Review</w:t></w:r></w:p>
        <w:p><w:r><w:t>SN2 reactions proceed via backside attack with inversion of stereochemistry.</w:t></w:r></w:p>
      </w:body>
    </w:document>`
  );

  const arrayBuffer = await zip.generateAsync({ type: 'arraybuffer' });
  const extracted = await extractDocxTextFromBuffer(arrayBuffer);

  assert.ok(extracted.includes('Organic Chemistry Exam Review'));
  assert.ok(extracted.includes('SN2 reactions proceed via backside attack with inversion of stereochemistry.'));
});
