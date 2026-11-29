// Import purchases from a card statement — a CSV file from the card's
// website, or screenshots of the card app. Everything is read on the
// device (free); nothing is saved until you review and tap "Add".
import { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, TextInput, ScrollView,
  ActivityIndicator, KeyboardAvoidingView, Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import {
  AppCategory, StoreMemory, getStoreMemory, getExpenses, addExpenses, storeKey,
} from '../services/supabase';
import {
  ParsedTxn, parseStatementCsv, parseScreenshotLines, parseStatementPdfLines, guessCategory, dedupeTxns, parseDate,
} from '../services/importParsers';
import { extractPdfLinesWeb } from '../services/pdfText';
import { PdfTextReader } from './PdfTextReader';
import { readTextFromImage, OcrUnavailableError } from '../services/ocr';
import { Colors, Radius, Shadow, CategoryColors } from '../constants/theme';
import { money } from './ui';

interface Row {
  id: string;
  include: boolean;
  date: string;
  amount: string;
  merchant: string;
  category: string | null;
  categoryTouched: boolean;
  duplicate: boolean;
}

type Stage = 'choose' | 'working' | 'review';

export function ImportTransactions({ categories, userName, onClose, onSaved }: {
  categories: AppCategory[];
  userName: string;
  onClose: () => void;
  onSaved: (count: number) => void;
}) {
  const [stage, setStage] = useState<Stage>('choose');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [skippedCredits, setSkippedCredits] = useState(0);
  const [source, setSource] = useState<'csv' | 'screenshot'>('csv');
  const [memory, setMemory] = useState<Record<string, StoreMemory>>({});
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Phone app only: base64 PDF waiting to be read by the hidden WebView.
  const [pdfJob, setPdfJob] = useState<string | null>(null);

  useEffect(() => { getStoreMemory().then(setMemory).catch(() => {}); }, []);

  const catNames = useMemo(() => categories.map(c => c.name), [categories]);
  const catInfo = (name: string | null) => {
    const c = categories.find(x => x.name === name);
    return { emoji: c?.emoji ?? '❔', color: c?.color ?? (name ? CategoryColors[name] : undefined) ?? '#64748B' };
  };

  async function toRows(txns: ParsedTxn[]): Promise<Row[]> {
    // Flag purchases that look already logged (same day, same amount).
    const months = [...new Set(txns.map(t => t.date.slice(0, 7)))];
    const existing = new Set<string>();
    const lists = await Promise.all(months.map(m => getExpenses(m).catch(() => [])));
    for (const e of lists.flat()) existing.add(`${e.date}|${Number(e.amount).toFixed(2)}`);
    return txns
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((t, i) => {
        const duplicate = existing.has(`${t.date}|${t.amount.toFixed(2)}`);
        return {
          id: `${i}-${t.date}-${t.amount}`,
          include: !duplicate,
          date: t.date,
          amount: t.amount.toFixed(2),
          merchant: t.merchant,
          category: guessCategory(t.merchant, catNames, memory, t.bankCategory),
          categoryTouched: false,
          duplicate,
        };
      });
  }

  async function showResults(txns: ParsedTxn[], skipped: number, from: 'csv' | 'screenshot') {
    if (txns.length === 0) {
      setStage('choose');
      setError(from === 'csv'
        ? 'No purchases were found in that file. If it\'s a scanned PDF (a picture, not text), take screenshots of it and use "Scan screenshots".'
        : "Couldn't find any purchases in that screenshot. Try a clearer screenshot of the transactions list, or use a CSV file.");
      return;
    }
    setProgress('Checking for ones you already logged…');
    setRows(await toRows(txns));
    setSkippedCredits(skipped);
    setSource(from);
    setStage('review');
  }

  async function handlePdfLines(lines: string[]) {
    if (lines.length === 0) {
      setStage('choose');
      setError('This PDF has no text in it (it\'s probably a scanned picture). Take screenshots of it and use "Scan screenshots" instead.');
      return;
    }
    const { txns, skippedCredits } = parseStatementPdfLines(lines);
    await showResults(txns, skippedCredits, 'csv');
  }

  async function pickFile() {
    setError(null);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel', 'text/plain', 'public.comma-separated-values-text', 'application/pdf', '*/*'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.length) return;
      setStage('working'); setProgress('Reading file…');
      const asset = res.assets[0];
      const isPdf = /pdf/i.test(asset.mimeType ?? '') || /\.pdf$/i.test(asset.name ?? '');
      if (isPdf) {
        setProgress('Reading PDF statement…');
        if (Platform.OS === 'web') {
          const buf = asset.file ? await asset.file.arrayBuffer() : await (await fetch(asset.uri)).arrayBuffer();
          await handlePdfLines(await extractPdfLinesWeb(buf));
        } else {
          setPdfJob(await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 }));
        }
        return;
      }
      const text = Platform.OS === 'web'
        ? await (asset.file ? asset.file.text() : (await fetch(asset.uri)).text())
        : await FileSystem.readAsStringAsync(asset.uri);
      const { txns, skippedCredits } = parseStatementCsv(text);
      await showResults(txns, skippedCredits, 'csv');
    } catch (e: any) {
      setStage('choose');
      setError(e?.message ?? 'Could not read that file.');
    }
  }

  async function pickScreenshots() {
    setError(null);
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') { setError('Allow photo access to pick a screenshot.'); return; }
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsMultipleSelection: true,
        selectionLimit: 10,
        quality: 1,
      });
      if (res.canceled || !res.assets?.length) return;
      setStage('working');
      const all: ParsedTxn[] = [];
      let skipped = 0;
      for (let i = 0; i < res.assets.length; i++) {
        setProgress(res.assets.length > 1 ? `Reading screenshot ${i + 1} of ${res.assets.length}…` : 'Reading screenshot…');
        const lines = await readTextFromImage(res.assets[i].uri);
        const r = parseScreenshotLines(lines);
        all.push(...r.txns);
        skipped += r.skippedCredits;
      }
      await showResults(dedupeTxns(all), skipped, 'screenshot');
    } catch (e: any) {
      setStage('choose');
      setError(e instanceof OcrUnavailableError ? e.message : (e?.message ?? 'Could not read that screenshot.'));
    }
  }

  function update(id: string, patch: Partial<Row>) {
    setRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  }

  // Choosing a category for one store also fills in the other purchases from
  // that store you haven't set yourself.
  function chooseCategory(id: string, category: string) {
    setRows(prev => {
      const target = prev.find(r => r.id === id);
      const key = target ? storeKey(target.merchant) : '';
      return prev.map(r => {
        if (r.id === id) return { ...r, category, categoryTouched: true };
        if (key && !r.categoryTouched && storeKey(r.merchant) === key) return { ...r, category };
        return r;
      });
    });
    setPickerFor(null);
  }

  const selected = rows.filter(r => r.include);
  const selectedTotal = selected.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
  const missingCategory = selected.filter(r => !r.category).length;
  const allOn = rows.length > 0 && rows.every(r => r.include);

  async function save() {
    setError(null);
    for (const r of selected) {
      const amt = parseFloat(r.amount);
      if (!r.merchant.trim()) { setError('Every selected purchase needs a store name.'); return; }
      if (isNaN(amt) || amt <= 0) { setError(`Check the amount for ${r.merchant}.`); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !parseDate(r.date)) { setError(`Check the date for ${r.merchant} (use YYYY-MM-DD).`); return; }
    }
    if (missingCategory > 0) { setError(`Pick a category for ${missingCategory} purchase${missingCategory === 1 ? '' : 's'} (marked ❔).`); return; }
    setSaving(true);
    try {
      await addExpenses(selected.map(r => ({
        date: r.date,
        amount: Math.round(parseFloat(r.amount) * 100) / 100,
        category: r.category!,
        note: r.merchant.trim(),
        added_by_name: userName,
      })));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onSaved(selected.length);
    } catch (e: any) {
      setError(e?.message ?? 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.root}>
      <KeyboardAvoidingView style={styles.sheet} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.handle} />
        <Text style={styles.title}>{stage === 'review' ? 'Review purchases' : 'Import from statement'}</Text>

        {error ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle-outline" size={16} color={Colors.error} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {stage === 'choose' ? (
          <ScrollView>
            <TouchableOpacity style={styles.option} onPress={pickFile} activeOpacity={0.8}>
              <View style={[styles.optionIcon, { backgroundColor: Colors.primary + '1A' }]}>
                <Ionicons name="document-text-outline" size={24} color={Colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.optionTitle}>Import statement file</Text>
                <Text style={styles.optionText}>Most accurate. Pick a PDF statement or a CSV download from your card's website (transactions → Download).</Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity style={styles.option} onPress={pickScreenshots} activeOpacity={0.8}>
              <View style={[styles.optionIcon, { backgroundColor: Colors.income + '1A' }]}>
                <Ionicons name="scan-outline" size={24} color={Colors.income} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.optionTitle}>Scan screenshots</Text>
                <Text style={styles.optionText}>Pick one or more screenshots of your card app's transactions list. Double-check the amounts — reading images isn't perfect.</Text>
              </View>
            </TouchableOpacity>
            <Text style={styles.footnote}>Read on your device — free, and nothing is saved until you review it. Payments and refunds are skipped.</Text>
            <TouchableOpacity style={[styles.cancelBtn, { marginTop: 8 }]} onPress={onClose}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </ScrollView>
        ) : null}

        {stage === 'working' ? (
          <View style={styles.working}>
            <ActivityIndicator color={Colors.primary} size="large" />
            <Text style={styles.workingText}>{progress}</Text>
            {source === 'screenshot' || progress.startsWith('Reading screenshot') ? (
              <Text style={styles.footnote}>This can take a few seconds per screenshot.</Text>
            ) : null}
          </View>
        ) : null}

        {stage === 'review' ? (
          <>
            <View style={styles.reviewBar}>
              <TouchableOpacity style={styles.selectAll} onPress={() => setRows(prev => prev.map(r => ({ ...r, include: !allOn })))}>
                <Ionicons name={allOn ? 'checkbox' : 'square-outline'} size={20} color={Colors.primary} />
                <Text style={styles.selectAllText}>{allOn ? 'Deselect all' : 'Select all'}</Text>
              </TouchableOpacity>
              <Text style={styles.reviewMeta}>
                {rows.length} found{skippedCredits ? ` · ${skippedCredits} payment${skippedCredits === 1 ? '' : 's'}/credit${skippedCredits === 1 ? '' : 's'} skipped` : ''}
              </Text>
            </View>
            {source === 'screenshot' ? (
              <Text style={styles.checkHint}>Read from a screenshot — check each amount and date before adding.</Text>
            ) : null}

            <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
              {rows.map(r => {
                const cat = catInfo(r.category);
                return (
                  <View key={r.id} style={[styles.row, !r.include && styles.rowOff]}>
                    <TouchableOpacity onPress={() => update(r.id, { include: !r.include })} hitSlop={8} style={{ paddingTop: 10 }}>
                      <Ionicons name={r.include ? 'checkbox' : 'square-outline'} size={22} color={r.include ? Colors.primary : Colors.textMuted} />
                    </TouchableOpacity>
                    <View style={{ flex: 1, gap: 6 }}>
                      <TextInput
                        style={styles.merchantInput}
                        value={r.merchant}
                        onChangeText={t => update(r.id, { merchant: t })}
                        placeholder="Store"
                        placeholderTextColor={Colors.textMuted}
                      />
                      <View style={styles.rowLine}>
                        <TextInput
                          style={[styles.smallInput, { width: 104 }]}
                          value={r.date}
                          onChangeText={t => update(r.id, { date: t })}
                          placeholder="YYYY-MM-DD"
                          placeholderTextColor={Colors.textMuted}
                        />
                        <View style={styles.amountWrap}>
                          <Text style={styles.dollar}>$</Text>
                          <TextInput
                            style={[styles.smallInput, styles.amountInput]}
                            value={r.amount}
                            onChangeText={t => update(r.id, { amount: t })}
                            keyboardType="decimal-pad"
                          />
                        </View>
                        <TouchableOpacity
                          style={[styles.catBtn, { borderColor: r.category ? cat.color : Colors.error }]}
                          onPress={() => setPickerFor(r.id)}
                        >
                          <Text style={styles.catBtnText} numberOfLines={1}>{cat.emoji} {r.category ?? 'Pick'}</Text>
                        </TouchableOpacity>
                      </View>
                      {r.duplicate ? (
                        <Text style={styles.dupText}>Looks already logged (same day and amount) — left unchecked.</Text>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </ScrollView>

            <View style={styles.actions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => { setStage('choose'); setRows([]); setError(null); }}>
                <Text style={styles.cancelText}>Back</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.saveBtn, selected.length === 0 && { opacity: 0.5 }]} onPress={save} disabled={saving || selected.length === 0}>
                {saving ? <ActivityIndicator color="#fff" /> : (
                  <Text style={styles.saveText}>Add {selected.length} · {money(selectedTotal)}</Text>
                )}
              </TouchableOpacity>
            </View>
          </>
        ) : null}
      </KeyboardAvoidingView>

      {pdfJob ? (
        <PdfTextReader
          base64={pdfJob}
          onDone={(lines) => { setPdfJob(null); handlePdfLines(lines).catch((e: any) => { setStage('choose'); setError(e?.message ?? 'Could not read that PDF.'); }); }}
          onError={(msg) => { setPdfJob(null); setStage('choose'); setError(msg); }}
        />
      ) : null}

      {pickerFor ? (
        <View style={styles.pickerOverlay}>
          <View style={styles.pickerBox}>
            <Text style={styles.pickerTitle}>Category for {rows.find(r => r.id === pickerFor)?.merchant}</Text>
            <ScrollView contentContainerStyle={styles.pickerGrid}>
              {categories.map(c => {
                const tint = c.color ?? CategoryColors[c.name] ?? '#64748B';
                return (
                  <TouchableOpacity key={c.name} style={[styles.pickerTile, { borderColor: tint + '55' }]} onPress={() => chooseCategory(pickerFor, c.name)}>
                    <Text style={{ fontSize: 20 }}>{c.emoji}</Text>
                    <Text style={styles.pickerName} numberOfLines={2}>{c.name}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <TouchableOpacity style={[styles.cancelBtn, { flex: 0, marginTop: 12 }]} onPress={() => setPickerFor(null)}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  sheet: { flex: 1, backgroundColor: Colors.background, paddingHorizontal: 16, paddingTop: 12 },
  handle: { width: 40, height: 5, borderRadius: 3, backgroundColor: Colors.border, alignSelf: 'center', marginBottom: 18 },
  title: { fontSize: 22, fontWeight: '800', color: Colors.text, marginBottom: 16, textAlign: 'center' },
  errorBox: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: Colors.error + '14', borderRadius: Radius.md, padding: 12, marginBottom: 12 },
  errorText: { flex: 1, color: Colors.error, fontSize: 13.5, fontWeight: '600', lineHeight: 19 },
  option: { flexDirection: 'row', gap: 14, alignItems: 'center', backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: 16, marginBottom: 12, ...Shadow.card },
  optionIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  optionTitle: { fontSize: 16, fontWeight: '700', color: Colors.text },
  optionText: { fontSize: 13, color: Colors.textSecondary, marginTop: 3, lineHeight: 18 },
  footnote: { fontSize: 12.5, color: Colors.textMuted, textAlign: 'center', marginTop: 6, marginBottom: 8, lineHeight: 17 },
  working: { alignItems: 'center', paddingTop: 60, gap: 14 },
  workingText: { fontSize: 15, fontWeight: '600', color: Colors.text },
  reviewBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  selectAll: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  selectAllText: { fontSize: 14, fontWeight: '700', color: Colors.primary },
  reviewMeta: { fontSize: 12.5, color: Colors.textSecondary, flexShrink: 1, textAlign: 'right' },
  checkHint: { fontSize: 12.5, color: Colors.primaryDark, backgroundColor: Colors.primaryLight, borderRadius: Radius.md, padding: 10, marginBottom: 8, fontWeight: '600' },
  row: { flexDirection: 'row', gap: 10, backgroundColor: Colors.surface, borderRadius: Radius.md, padding: 10, marginBottom: 8, ...Shadow.card },
  rowOff: { opacity: 0.55 },
  rowLine: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  merchantInput: { fontSize: 15, fontWeight: '700', color: Colors.text, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: Colors.background },
  smallInput: { fontSize: 13.5, color: Colors.text, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: Colors.background },
  amountWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.background, borderRadius: 8, paddingLeft: 8 },
  dollar: { fontSize: 13.5, color: Colors.textSecondary, fontWeight: '700' },
  amountInput: { width: 70, paddingLeft: 2, fontWeight: '700' },
  catBtn: { flex: 1, borderWidth: 1.5, borderRadius: Radius.full, paddingVertical: 6, paddingHorizontal: 8, alignItems: 'center' },
  catBtnText: { fontSize: 12.5, fontWeight: '700', color: Colors.text },
  dupText: { fontSize: 12, color: Colors.textSecondary, fontStyle: 'italic' },
  actions: { flexDirection: 'row', gap: 12, paddingTop: 10, paddingBottom: 28 },
  cancelBtn: { flex: 1, backgroundColor: Colors.surfaceHigh, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center' },
  cancelText: { color: Colors.text, fontSize: 16, fontWeight: '700' },
  saveBtn: { flex: 2, backgroundColor: Colors.primary, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center' },
  saveText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  pickerOverlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(24,32,47,0.4)', justifyContent: 'center', padding: 20 },
  pickerBox: { backgroundColor: Colors.surface, borderRadius: Radius.lg, padding: 18, maxHeight: '80%' },
  pickerTitle: { fontSize: 16, fontWeight: '800', color: Colors.text, marginBottom: 12, textAlign: 'center' },
  pickerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pickerTile: { width: '31%', minHeight: 72, borderWidth: 2, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center', padding: 6, gap: 2 },
  pickerName: { fontSize: 12, fontWeight: '700', color: Colors.text, textAlign: 'center' },
});
