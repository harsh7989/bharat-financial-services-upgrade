/**
 * Wrap PDF text to a measured column width.
 * Long unbroken strings are split into width-safe fragments instead of
 * overflowing into the next column or outside the page.
 */
export function wrapPdfText(value, font, size, maxWidth) {
  if (!font || typeof font.widthOfTextAtSize !== 'function') {
    throw new TypeError('A PDF font with widthOfTextAtSize is required.');
  }
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) {
    throw new RangeError('PDF text column width must be positive.');
  }
  const source = String(value ?? '').replace(/[\\r\\n]+/g, ' ').replace(/\\s+/g, ' ').trim();
  if (!source) return [];

  const widthOf = text => font.widthOfTextAtSize(text, size);
  const splitLongWord = word => {
    const pieces = [];
    let piece = '';
    for (const character of Array.from(word)) {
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
  return lines;
}
