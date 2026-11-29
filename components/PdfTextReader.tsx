// Hidden WebView that runs pdf.js in the phone app (works in Expo Go too).
// Mount it with a base64 PDF; it calls onDone with the text lines.
import { useRef } from 'react';
import { View } from 'react-native';
import { PDFJS_URL, PDFJS_WORKER_URL, EXTRACT_JS, friendlyPdfError } from '../services/pdfText';

const HTML = `<!DOCTYPE html><html><head><meta charset="utf-8">
<script src="${PDFJS_URL}"></script></head><body><script>
${EXTRACT_JS}
function post(m) { window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
window.__run = async function (b64) {
  try {
    if (!window.pdfjsLib) throw new Error("Couldn't load the PDF reader. Check your internet connection.");
    pdfjsLib.GlobalWorkerOptions.workerSrc = "${PDFJS_WORKER_URL}";
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    post({ ok: true, lines: await __extractPdfLines(pdfjsLib, bytes) });
  } catch (e) { post({ ok: false, name: e && e.name, message: e && e.message }); }
};
</script></body></html>`;

export function PdfTextReader({ base64, onDone, onError }: {
  base64: string;
  onDone: (lines: string[]) => void;
  onError: (message: string) => void;
}) {
  // Required lazily so the web build never loads the native WebView.
  const { WebView } = require('react-native-webview');
  const ref = useRef<any>(null);
  const started = useRef(false);
  return (
    <View style={{ width: 1, height: 1, opacity: 0, position: 'absolute' }} pointerEvents="none">
      <WebView
        ref={ref}
        originWhitelist={['*']}
        source={{ html: HTML, baseUrl: 'https://localhost/' }}
        javaScriptEnabled
        onLoadEnd={() => {
          if (started.current) return;
          started.current = true;
          ref.current?.injectJavaScript(`window.__run(${JSON.stringify(base64)}); true;`);
        }}
        onMessage={(e: any) => {
          try {
            const m = JSON.parse(e.nativeEvent.data);
            if (m.ok) onDone(m.lines); else onError(friendlyPdfError(m.name, m.message));
          } catch { onError('Could not read that PDF.'); }
        }}
        onError={() => onError("Couldn't load the PDF reader. Check your internet connection.")}
      />
    </View>
  );
}
