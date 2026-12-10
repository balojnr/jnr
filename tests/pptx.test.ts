import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  extractPptxSlidesFromBuffer,
  IMAGE_HEAVY_PPTX_WARNING,
  LEGACY_PPT_ERROR,
} from '../src/lib/pptxParser.ts';
import { isLegacyPptFile, isPptxFile } from '../src/lib/fileProcessor.ts';
import {
  extractSlideCountFromNote,
  getNoteFileTypeBadge,
  inferMimeType,
} from '../src/types/vault.ts';

function buildSlideXml(opts: {
  title?: string;
  titleType?: 'title' | 'ctrTitle';
  bullets?: Array<{ text: string; lvl?: number }>;
  tableRows?: string[][];
  includeSlideNum?: string;
}): string {
  const titleShape = opts.title
    ? `<p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="${opts.titleType || 'title'}"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${opts.title}</a:t></a:r></a:p></p:txBody>
      </p:sp>`
    : '';

  const bulletShape =
    opts.bullets && opts.bullets.length > 0
      ? `<p:sp>
          <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:bodyPr/><a:lstStyle/>
            ${opts.bullets
              .map(
                (b) =>
                  `<a:p><a:pPr${b.lvl ? ` lvl="${b.lvl}"` : ''}/><a:r><a:t>${b.text}</a:t></a:r></a:p>`
              )
              .join('')}
          </p:txBody>
        </p:sp>`
      : '';

  const tableFrame =
    opts.tableRows && opts.tableRows.length > 0
      ? `<p:graphicFrame>
          <p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
          <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
            <a:tbl>
              ${opts.tableRows
                .map(
                  (row) =>
                    `<a:tr h="370840">${row
                      .map(
                        (cell) =>
                          `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${cell}</a:t></a:r></a:p></a:txBody></a:tc>`
                      )
                      .join('')}</a:tr>`
                )
                .join('')}
            </a:tbl>
          </a:graphicData></a:graphic>
        </p:graphicFrame>`
      : '';

  const slideNumShape = opts.includeSlideNum
    ? `<p:sp>
        <p:nvSpPr><p:cNvPr id="5" name="SlideNum"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${opts.includeSlideNum}</a:t></a:r></a:p></p:txBody>
      </p:sp>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:cSld>
        <p:spTree>
          ${titleShape}
          ${bulletShape}
          ${tableFrame}
          ${slideNumShape}
        </p:spTree>
      </p:cSld>
    </p:sld>`;
}

function buildNotesXml(notesText: string, slideNum = '1'): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:cSld>
        <p:spTree>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${notesText}</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="3" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${slideNum}</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree>
      </p:cSld>
    </p:notes>`;
}

test('extractPptxSlidesFromBuffer sorts slides numerically and extracts titles, bullets, tables, and speaker notes', async () => {
  const zip = new JSZip();

  // Add in deliberately scrambled zip insertion order (10 before 2)
  zip.file(
    'ppt/slides/slide10.xml',
    buildSlideXml({
      title: 'Clinical Monitoring Summary',
      bullets: [{ text: 'Check serum creatinine before every gentamicin trough.' }],
    })
  );
  zip.file(
    'ppt/slides/slide1.xml',
    buildSlideXml({
      title: 'Pharmacology Week 3: Antihypertensives',
      titleType: 'ctrTitle',
      bullets: [
        { text: 'ACE Inhibitors block conversion of Angiotensin I to II' },
        { text: 'Monitor potassium and dry cough side effect', lvl: 1 },
      ],
      tableRows: [
        ['Drug', 'Class', 'Typical Dose'],
        ['Lisinopril', 'ACE Inhibitor', '10 mg PO daily'],
      ],
      includeSlideNum: '1',
    })
  );
  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
     <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
       <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide99.xml"/>
     </Relationships>`
  );
  zip.file(
    'ppt/notesSlides/notesSlide99.xml',
    buildNotesXml('Emphasize pregnancy contraindication on exam.', '1')
  );

  for (let i = 2; i <= 9; i++) {
    zip.file(
      `ppt/slides/slide${i}.xml`,
      buildSlideXml({
        title: `Topic ${i}`,
        bullets: [{ text: `Key mechanism detail for slide ${i}.` }],
      })
    );
  }
  zip.file('ppt/notesSlides/notesSlide2.xml', buildNotesXml('Fallback notes match for slide 2.', '2'));

  const buffer = await zip.generateAsync({ type: 'uint8array' });
  let reportedCount = 0;
  const result = await extractPptxSlidesFromBuffer(buffer, {
    fileName: 'NUR302_Week3.pptx',
    onProgress: (count) => {
      reportedCount = count;
    },
  });

  assert.equal(reportedCount, 10);
  assert.equal(result.slideCount, 10);
  assert.equal(result.warning, undefined);

  const idx1 = result.contentText.indexOf('[Slide 1] Pharmacology Week 3: Antihypertensives');
  const idx2 = result.contentText.indexOf('[Slide 2] Topic 2');
  const idx10 = result.contentText.indexOf('[Slide 10] Clinical Monitoring Summary');

  assert.ok(idx1 >= 0, 'Slide 1 header present');
  assert.ok(idx2 > idx1, 'Slide 2 follows Slide 1');
  assert.ok(idx10 > idx2, 'Slide 10 follows Slide 2 (numerical sort)');
  assert.ok(result.contentText.includes('- ACE Inhibitors block conversion of Angiotensin I to II'));
  assert.ok(result.contentText.includes('  - Monitor potassium and dry cough side effect'));
  assert.ok(result.contentText.includes('Lisinopril | ACE Inhibitor | 10 mg PO daily'));
  assert.ok(result.contentText.includes('Speaker Notes: Emphasize pregnancy contraindication on exam.'));
  assert.ok(result.contentText.includes('Speaker Notes: Fallback notes match for slide 2.'));
});

test('extractPptxSlidesFromBuffer warns on image-heavy decks with < 100 selectable characters while preserving slide count', async () => {
  const zip = new JSZip();
  zip.file('ppt/slides/slide1.xml', buildSlideXml({ title: 'Scan 1' }));
  zip.file('ppt/slides/slide2.xml', buildSlideXml({ includeSlideNum: '2' }));
  zip.file('ppt/notesSlides/notesSlide2.xml', buildNotesXml('', '2'));

  const buffer = await zip.generateAsync({ type: 'uint8array' });
  const result = await extractPptxSlidesFromBuffer(buffer, {
    fileName: 'Anatomy_Diagrams.pptx',
  });

  assert.equal(result.slideCount, 2);
  assert.equal(result.warning, IMAGE_HEAVY_PPTX_WARNING);
  assert.ok(result.contentText.includes(IMAGE_HEAVY_PPTX_WARNING));
  assert.equal(
    extractSlideCountFromNote({
      fileName: 'Anatomy_Diagrams.pptx',
      mimeType: inferMimeType('Anatomy_Diagrams.pptx'),
      contentText: result.contentText,
    }),
    2
  );
});

test('Legacy .ppt vs .pptx file detection and Vault card helpers work accurately', () => {
  assert.equal(
    isLegacyPptFile({ name: 'old_lecture.ppt', type: 'application/vnd.ms-powerpoint' }),
    true
  );
  assert.equal(isLegacyPptFile({ name: 'old_lecture.PPT', type: '' }), true);
  assert.equal(
    isLegacyPptFile({
      name: 'new_lecture.pptx',
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    }),
    false
  );
  assert.equal(isPptxFile({ name: 'new_lecture.pptx', type: '' }), true);
  assert.equal(
    LEGACY_PPT_ERROR,
    'Legacy .ppt format detected—please save as .pptx or PDF in PowerPoint/WPS and re-upload.'
  );

  const pptxMeta = {
    fileName: 'NURS401_Slides.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    contentText: '[Slide 1] Intro\nBody\n\n[Slide 2] Wrap\nEnd',
  };
  assert.equal(getNoteFileTypeBadge(pptxMeta), 'PPTX');
  assert.equal(extractSlideCountFromNote(pptxMeta), 2);
  assert.equal(
    extractSlideCountFromNote({
      fileName: 'NURS401_Legacy.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      contentText: '--- Slide 1: Intro ---\nBody\n\n--- Slide 2: Wrap ---\nEnd',
    }),
    2
  );
  assert.equal(
    getNoteFileTypeBadge({ fileName: 'notes.docx', mimeType: 'application/octet-stream' }),
    'DOCX'
  );
  assert.equal(
    getNoteFileTypeBadge({ fileName: 'handout.pdf', mimeType: 'application/pdf' }),
    'PDF'
  );
});
