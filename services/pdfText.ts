// Pulls the text out of a PDF statement, one string per printed line.
// Uses pdf.js (free, open source). On the web it runs in the page; in the
// phone app it runs inside a hidden WebView (see components/PdfTextReader).

export const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.min.js';
export const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.worker.min.js';

/**
 * Plain-JS source of the extractor, shared by the web page and the WebView.
 * Groups text pieces that sit on the same row of a page into one line,
 * left to right, so "11/25  MARKET BASKET  84.21" stays together.
 */
export const EXTRACT_JS = `
async function __extractPdfLines(pdfjsLib, data, password) {
  const doc = await pdfjsLib.getDocument({ data, password: password || undefined }).promise;
  const out = [];
  for (let p = 1; p <= Math.min(doc.numPages, 30); p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows = [];
    for (const it of content.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find(r => Math.abs(r.y - y) < 2.5);
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      out.push(r.items.map(i => i.s.trim()).join(' ').replace(/\\s+/g, ' ').trim());
    }
  }
  return out.filter(Boolean);
}
`;

let pdfjsLoading: Promise<any> | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load the PDF reader. Check your internet connection."));
    document.head.appendChild(s);
  });
}

/** Web only: reads a PDF the user picked in the browser. */
export async function extractPdfLinesWeb(data: ArrayBuffer, password?: string): Promise<string[]> {
  const w = globalThis as any;
  if (!w.pdfjsLib) {
    pdfjsLoading ??= loadScript(PDFJS_URL).catch(e => { pdfjsLoading = null; throw e; });
    await pdfjsLoading;
    w.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  }
  if (!w.__extractPdfLines) {
    // eslint-disable-next-line no-new-func
    w.__extractPdfLines = new Function(`${EXTRACT_JS}; return __extractPdfLines;`)();
  }
  try {
    return await w.__extractPdfLines(w.pdfjsLib, new Uint8Array(data), password);
  } catch (e: any) {
    throw new Error(friendlyPdfError(e?.name, e?.message));
  }
}

export function friendlyPdfError(name?: string, message?: string): string {
  if (name === 'PasswordException' || /password/i.test(message ?? '')) {
    return 'This PDF is password-protected. Open it, save a copy without the password, and try again.';
  }
  if (name === 'InvalidPDFException') return "That file doesn't look like a valid PDF.";
  return message || 'Could not read that PDF.';
}
