// Free, on-device text recognition for statement screenshots.
//  • iPhone / Android app build: Apple Vision / Google ML Kit via expo-text-extractor
//  • Web (the GitHub Pages site): Tesseract.js, loaded in the browser on first use
//  • Expo Go: not available (it can't load extra native code) — use CSV import there
import { Platform } from 'react-native';

export class OcrUnavailableError extends Error {}

const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
let tesseractLoading: Promise<any> | null = null;

function loadTesseract(): Promise<any> {
  const w = globalThis as any;
  if (w.Tesseract) return Promise.resolve(w.Tesseract);
  if (!tesseractLoading) {
    tesseractLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TESSERACT_URL;
      script.async = true;
      script.onload = () => (w.Tesseract ? resolve(w.Tesseract) : reject(new Error('Text reader failed to load.')));
      script.onerror = () => { tesseractLoading = null; reject(new Error("Couldn't load the text reader. Check your internet connection.")); };
      document.head.appendChild(script);
    });
  }
  return tesseractLoading;
}

/** Reads the text in an image. Returns one string per line, top to bottom. */
export async function readTextFromImage(uri: string): Promise<string[]> {
  if (Platform.OS === 'web') {
    const Tesseract = await loadTesseract();
    const { data } = await Tesseract.recognize(uri, 'eng');
    return String(data?.text ?? '').split('\n').map((l: string) => l.trim()).filter(Boolean);
  }
  let mod: { isSupported: boolean; extractTextFromImage: (u: string) => Promise<string[]> };
  try {
    // Loaded lazily: in Expo Go the native part is missing and this throws.
    mod = require('expo-text-extractor');
  } catch {
    throw new OcrUnavailableError(
      'Screenshot scanning needs the installed app (TestFlight build) — Expo Go can\'t do it. ' +
      'Use "Import statement file" here, or open the web version of the app.',
    );
  }
  if (!mod.isSupported) throw new OcrUnavailableError('Text recognition isn\'t supported on this device.');
  return mod.extractTextFromImage(uri);
}
