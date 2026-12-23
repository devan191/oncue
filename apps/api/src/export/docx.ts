import type { ExportDocument } from './document.ts';
import { zip } from './zip.ts';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** XML has no way to write most control characters, and one of them makes Word refuse the whole file. */
const clean = (s: string) =>
  s
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the ones to remove
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const run = (text: string, format = '') =>
  text
    .split('\n')
    .map(
      (l, i) =>
        `<w:r>${format && `<w:rPr>${format}</w:rPr>`}${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${clean(l)}</w:t></w:r>`,
    )
    .join('');
const p = (style: string, ...runs: string[]) =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${runs.join('')}</w:p>`;
const SOFT = '<w:color w:val="6B6B70"/>';

const style = (id: string, name: string, paragraph: string, text: string, next = 'Normal') =>
  `<w:style w:type="paragraph" ${id === 'Normal' ? 'w:default="1" ' : ''}w:styleId="${id}"><w:name w:val="${name}"/>${
    id === 'Normal' ? '' : '<w:basedOn w:val="Normal"/>'
  }<w:next w:val="${next}"/><w:qFormat/><w:pPr>${paragraph}</w:pPr><w:rPr>${text}</w:rPr></w:style>`;
const size = (points: number) => `<w:sz w:val="${points * 2}"/><w:szCs w:val="${points * 2}"/>`;

const styles = `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Nirmala UI" w:eastAsia="Yu Gothic"/>${size(11)}<w:lang w:val="en-GB"/></w:rPr></w:rPrDefault></w:docDefaults>${[
  style('Normal', 'Normal', '<w:spacing w:after="80" w:line="276" w:lineRule="auto"/>', ''),
  style('Title', 'Title', '<w:spacing w:after="60" w:line="240" w:lineRule="auto"/>', `<w:b/>${size(24)}`),
  style('Subtitle', 'Subtitle', '<w:spacing w:after="20"/>', SOFT),
  style('Lead', 'Lead', '<w:spacing w:before="240" w:after="120"/>', size(13)),
  style(
    'Heading1',
    'heading 1',
    '<w:keepNext/><w:spacing w:before="320" w:after="100"/><w:outlineLvl w:val="0"/>',
    `<w:b/>${size(15)}`,
  ),
  style('ListBullet', 'List Bullet', '<w:numPr><w:numId w:val="1"/></w:numPr>', '', 'ListBullet'),
  style('ToDo', 'To Do', '<w:numPr><w:numId w:val="2"/></w:numPr>', '', 'ToDo'),
  style('Speaker', 'Speaker', '<w:keepNext/><w:spacing w:before="160" w:after="0"/>', '<w:b/>', 'Spoken'),
  style(
    'Spoken',
    'Spoken',
    '<w:tabs><w:tab w:val="left" w:pos="850"/></w:tabs><w:spacing w:after="40"/><w:ind w:left="850" w:hanging="850"/>',
    '',
    'Spoken',
  ),
  style('SpokenPlain', 'Spoken Plain', '<w:spacing w:after="40"/>', '', 'SpokenPlain'),
].join('')}</w:styles>`;

const bullets = (id: number, sign: string) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${sign}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="400" w:hanging="300"/></w:pPr><w:rPr><w:rFonts w:ascii="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol" w:hint="default"/></w:rPr></w:lvl></w:abstractNum>`;
const numbering = `${HEAD}<w:numbering ${W}>${bullets(1, '•')}${bullets(2, '☐')}<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>`;

const footer = `${HEAD}<w:ftr ${W}><w:p><w:pPr><w:pStyle w:val="Subtitle"/><w:jc w:val="right"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;

export function toDocx(d: ExportDocument): Buffer {
  const body = [p('Title', run(d.title)), p('Subtitle', run(d.when))];
  if (d.people) body.push(p('Subtitle', run(d.people)));
  if (d.summary) body.push(p('Lead', run(d.summary)));
  for (const s of d.sections) {
    body.push(p('Heading1', run(s.title)));
    for (const i of s.items) {
      body.push(p(s.kind === 'todo' ? 'ToDo' : 'ListBullet', run(i.text), i.note ? run(`  ${i.note}`, SOFT) : ''));
    }
  }
  if (d.transcript) {
    body.push(p('Heading1', run('Transcript')));
    for (const l of d.transcript) {
      if (l.speaker) body.push(p('Speaker', run(l.speaker, l.isAgent ? '<w:color w:val="C2185B"/>' : '')));
      const time = l.time ? `${run(l.time, SOFT)}<w:r><w:tab/></w:r>` : '';
      body.push(p(l.time ? 'Spoken' : 'SpokenPlain', time, run(l.text), l.note ? run(` (${l.note})`, SOFT) : ''));
    }
  }
  const document = `${HEAD}<w:document ${W} xmlns:r="${OFFICE}"><w:body>${body.join('')}<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1300" w:bottom="1200" w:left="1300" w:header="700" w:footer="600" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  return zip({
    '[Content_Types].xml': `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WORD}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WORD}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${WORD}.numbering+xml"/><Override PartName="/word/footer1.xml" ContentType="${WORD}.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="${PACKAGE}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    'docProps/core.xml': `${HEAD}<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${clean(d.title)}</dc:title><dc:creator>OnCue</dc:creator></cp:coreProperties>`,
    'word/document.xml': document,
    'word/styles.xml': styles,
    'word/numbering.xml': numbering,
    'word/footer1.xml': footer,
    'word/_rels/document.xml.rels': `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${OFFICE}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${OFFICE}/footer" Target="footer1.xml"/></Relationships>`,
  });
}
