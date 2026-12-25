/**
 * Measured PDF text layout shared by the standalone and combined loan PDFs.
 * Every returned line fits within the requested column width; long unbroken
 * tokens are split, and very long rows can be split into page-sized chunks.
 */
export function wrapPdfText(value, font, size, maxWidth) {
  if (!font || typeof font.widthOfTextAtSize !== 'function') {
    throw new TypeError('A PDF font with widthOfTextAtSize is required.');
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new RangeError('PDF font size must be positive.');
  }
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) {
    throw new RangeError('PDF text column width must be positive.');
  }

  const source = String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!source) return [];

  const widthOf = text => font.widthOfTextAtSize(text, size);
  const splitLongWord = word => {
    const pieces = [];
    let piece = '';
    for (const character of Array.from(word)) {
      if (widthOf(character) > maxWidth) {
        throw new RangeError('A single PDF character is wider than the requested column.');
      }
      const candidate = piece + character;
      if (piece && widthOf(candidate) > maxWidth) {
        pieces.push(piece);
        piece = character;
      } else {
        piece = candidate;
      }
    }
    if (piece) pieces.push(piece);
    return pieces;
  };

  const lines = [];
  let line = '';
  for (const word of source.split(' ')) {
    const pieces = splitLongWord(word);
    pieces.forEach((piece, index) => {
      if (!line) line = piece;
      else if (widthOf(line + ' ' + piece) <= maxWidth) line += ' ' + piece;
      else {
        lines.push(line);
        line = piece;
      }
      if (index < pieces.length - 1) {
        lines.push(line);
        line = '';
      }
    });
  }
  if (line) lines.push(line);

  for (const outputLine of lines) {
    if (widthOf(outputLine) > maxWidth) {
      throw new Error('PDF text wrapper emitted a line wider than its column.');
    }
  }
  return lines;
}

/**
 * Split paired label/value lines into page-sized chunks. Both columns use
 * the same number of baselines per page, so wrapped values never collide
 * with another row or continue outside the page.
 */
export function paginatePdfColumns(labelLines, valueLines, maxLinesPerPage) {
  if (!Array.isArray(labelLines) || !Array.isArray(valueLines)) {
    throw new TypeError('PDF label and value lines must be arrays.');
  }
  if (!Number.isInteger(maxLinesPerPage) || maxLinesPerPage < 1) {
    throw new RangeError('PDF page line capacity must be a positive integer.');
  }
  const totalLines = Math.max(labelLines.length, valueLines.length);
  const pages = [];
  for (let start = 0; start < totalLines; start += maxLinesPerPage) {
    const labels = labelLines.slice(start, start + maxLinesPerPage);
    const values = valueLines.slice(start, start + maxLinesPerPage);
    pages.push({
      labelLines: labels,
      valueLines: values,
      lineCount: Math.max(labels.length, values.length),
      startLine: start,
      endLine: Math.min(totalLines, start + maxLinesPerPage),
    });
  }
  return pages;
}
