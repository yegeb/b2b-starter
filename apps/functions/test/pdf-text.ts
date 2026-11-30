import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * Text rows of a PDF for the quote document tests (CMPE 48A task Q2).
 *
 * pdf.js parses the bytes. The text items of each page are grouped by
 * their baseline and sorted from left to right, so one table row of the
 * quote becomes one string, for example
 * `"1080p HD Pro Webcam 2 24.00 0.00 48.00"`.
 */
export type PdfText = {
  pages: number;
  rows: string[];
  info: Record<string, unknown>;
};

export const readPdfText = async (data: Buffer): Promise<PdfText> => {
  const task = getDocument({
    // pdf.js transfers the buffer to its worker, so give it a copy.
    data: new Uint8Array(data),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const rows: string[] = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const lines = new Map<number, { x: number; text: string }[]>();
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [, , , , x = 0, y = 0] = item.transform as number[];
        const key = Math.round(y);
        const line = lines.get(key) ?? [];
        line.push({ x, text: item.str.trim() });
        lines.set(key, line);
      }
      for (const [, line] of [...lines.entries()].sort(([a], [b]) => b - a)) {
        rows.push(line.sort((a, b) => a.x - b.x).map((entry) => entry.text).join(" "));
      }
      page.cleanup();
    }
    const { info } = await pdf.getMetadata();
    return { pages: pdf.numPages, rows, info: info as Record<string, unknown> };
  } finally {
    await task.destroy();
  }
};
