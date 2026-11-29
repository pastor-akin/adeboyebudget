// Turns a card statement (CSV file or the text read off a screenshot) into
// a list of purchases the Import screen can review before saving.
// Everything here runs on the phone / in the browser — no paid services.

import { storeKey, StoreMemory } from './supabase';

export interface ParsedTxn {
  date: string;          // YYYY-MM-DD
  amount: number;        // always positive (a purchase)
  merchant: string;      // cleaned-up store name, saved as the expense note
  bankCategory?: string; // the card's own category, when the CSV has one
}

export interface ParseResult {
  txns: ParsedTxn[];
  skippedCredits: number; // payments, refunds and credits left out
}

// ─── Small helpers ───────────────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function pad(n: number) { return String(n).padStart(2, '0'); }
function iso(y: number, m: number, d: number) { return `${y}-${pad(m)}-${pad(d)}`; }

function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** A date with no year is this year, unless that would put it in the future. */
function guessYear(m: number, d: number): number {
  const now = new Date();
  const y = now.getFullYear();
  return new Date(y, m - 1, d).getTime() > now.getTime() + 86400000 ? y - 1 : y;
}

function todayIso(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** Reads most date styles seen on statements. Returns YYYY-MM-DD or null. */
export function parseDate(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  if (!s) return null;
  if (s === 'today') return todayIso();
  if (s === 'yesterday') return todayIso(-1);

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    return validDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  m = /^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?$/.exec(s);
  if (m) {
    const mo = +m[1], d = +m[2];
    let y = m[3] ? +m[3] : guessYear(mo, d);
    if (y < 100) y += 2000;
    return validDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  // "Nov 25", "November 25, 2026", "Tue, Nov 25 2026", "25 Nov 2026"
  m = /^(?:[a-z]{3,9},?\s+)?([a-z]{3,9})\.?\s+(\d{1,2}),?(?:\s+(\d{4}))?$/.exec(s);
  if (m && MONTHS.includes(m[1].slice(0, 3))) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3)) + 1, d = +m[2];
    const y = m[3] ? +m[3] : guessYear(mo, d);
    return validDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  m = /^(\d{1,2})\s+([a-z]{3,9})\.?,?(?:\s+(\d{4}))?$/.exec(s);
  if (m && MONTHS.includes(m[2].slice(0, 3))) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3)) + 1, d = +m[1];
    const y = m[3] ? +m[3] : guessYear(mo, d);
    return validDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  return null;
}

/** "$1,234.56", "-12.00", "(12.00)", "12.00 CR" → signed number (credits negative). */
export function parseMoney(raw: string): number | null {
  let s = raw.trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\s*cr$/i.test(s)) { neg = true; s = s.replace(/\s*cr$/i, ''); }
  s = s.replace(/[−–—]/g, '-');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s.startsWith('+')) s = s.slice(1);
  s = s.replace(/^\$\s*/, '').replace(/,/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = parseFloat(s);
  return neg ? -n : n;
}

const US_STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY';

/** "SQ *JOE'S CAFE #1234 BOSTON MA" → "Joe's Cafe". */
export function cleanMerchant(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  if (/\bamzn\b|amazon/i.test(s)) return 'Amazon';
  s = s.replace(/^(?:sq|tst|sp|py|in|pp|ck|sqc)\s?\*\s*/i, '');
  s = s.replace(/^paypal\s?\*\s*/i, '');
  s = s.replace(/\s+\(?\d{3}[\s.\-)]*\d{3}[\s.\-]*\d{4}\b.*$/, ''); // phone numbers
  // City + state at the end of raw card descriptors ("... BOSTON MA", "... Boston MA")
  if (s === s.toUpperCase()) s = s.replace(new RegExp(`\\s+[A-Z][A-Z .']{1,20}\\s+(?:${US_STATES})$`), '');
  else s = s.replace(new RegExp(`\\s+[A-Z][a-z.']+(?:\\s[A-Z][a-z.']+)?\\s+(?:${US_STATES})$`), '');
  s = s.replace(new RegExp(`\\s+(?:${US_STATES})$`), '');
  const letters = s.replace(/[^A-Za-z]/g, '');
  const wasUpper = letters.length > 0 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7;
  s = s.replace(/\s*#\s*\d+.*$/, '');         // "#1234 ..."
  s = s.replace(/\s+\d{3,}\b.*$/, '');         // trailing store numbers
  s = s.replace(/\s+store$/i, '');
  s = s.replace(/[*]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (wasUpper && /[A-Z]/.test(s)) {
    s = s.toLowerCase().replace(/(^|[\s\-/&(])([a-z])/g, (_, a, b) => a + b.toUpperCase());
  }
  return s || raw.trim();
}

// ─── Category guessing ───────────────────────────────────────────────────────

// Keyword → preferred category names (first one that exists in the app wins).
const RULES: { words: RegExp; cats: string[] }[] = [
  { words: /starbucks|dunkin|coffee|peet'?s|tim horton|espresso/i, cats: ['Coffee', 'Eating Out'] },
  { words: /mcdonald|burger|pizza|chipotle|wendy|taco bell|chick-?fil|restaurant|grill|diner|panera|subway|kfc|popeyes|domino|doordash|uber ?eats|grubhub|five guys|wingstop|sweetgreen|cafe|kitchen|bistro|sushi|bbq/i, cats: ['Eating Out', 'Food'] },
  { words: /market basket|stop ?(&|and) ?shop|shaw'?s|hannaford|aldi|whole foods|trader joe|star market|price chopper|wegmans|big y|costco|bj'?s|grocery|supermarket|h ?mart|instacart|safeway|kroger|lidl|food ?lion|publix/i, cats: ['Food'] },
  { words: /\bshell\b|exxon|\bmobil\b|sunoco|citgo|\bgulf\b|irving|speedway|\bbp\b|cumberland farms|chevron|valero|marathon|gas station|fuel|\bgas\b/i, cats: ['Gas'] },
  { words: /comcast|xfinity|verizon fios|spectrum|starlink|internet|\bfios\b/i, cats: ['Internet'] },
  { words: /eversource|national grid|electric/i, cats: ['Electric'] },
  { words: /jiffy lube|autozone|advance auto|midas|firestone|pep boys|valvoline|tire|auto repair|o'?reilly auto|napa auto/i, cats: ['Car Repairs'] },
  { words: /geico|progressive|state farm|allstate|liberty mutual|plymouth rock|arbella/i, cats: ['Car Insurance'] },
  { words: /home depot|lowe'?s|ace hardware|hardware|plumb/i, cats: ['Home Repairs', 'Home Supplies'] },
  { words: /target|walmart|amazon|dollar tree|dollar general|cvs|walgreens|bed bath|homegoods|kohl'?s/i, cats: ['Home Supplies'] },
  { words: /propane|amerigas/i, cats: ['Propane'] },
  { words: /heating oil|\boil co/i, cats: ['Heating Oil'] },
];

// The card's own category labels (Chase, Discover, Capital One…).
const BANK_RULES: { words: RegExp; cats: string[] }[] = [
  { words: /gas|fuel/i, cats: ['Gas'] },
  { words: /grocer|supermarket/i, cats: ['Food'] },
  { words: /restaurant|dining|food ?(&|and) ?drink/i, cats: ['Eating Out', 'Food'] },
  { words: /automotive|auto/i, cats: ['Car Repairs'] },
  { words: /home|merchandise|shopping/i, cats: ['Home Supplies'] },
];

function firstExisting(cats: string[], names: string[]): string | null {
  for (const want of cats) {
    const hit = names.find(n => n.toLowerCase() === want.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

/**
 * Picks a category: what you've filed this store under before wins, then
 * store-name keywords, then the card's own category. Null = you choose.
 */
export function guessCategory(
  merchant: string,
  categoryNames: string[],
  memory: Record<string, StoreMemory>,
  bankCategory?: string,
): string | null {
  const mem = memory[storeKey(merchant)];
  if (mem && categoryNames.includes(mem.category)) return mem.category;
  // A category whose name appears in the store name ("Coffee Shop" → Coffee)
  const direct = categoryNames.find(n => n.length > 2 && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(merchant));
  for (const r of RULES) {
    if (r.words.test(merchant)) {
      const c = firstExisting(r.cats, categoryNames);
      if (c) return c;
    }
  }
  if (direct) return direct;
  if (bankCategory) {
    for (const r of BANK_RULES) {
      if (r.words.test(bankCategory)) {
        const c = firstExisting(r.cats, categoryNames);
        if (c) return c;
      }
    }
  }
  return null;
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', inQuotes = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQuotes) {
      if (c === '"') {
        if (t[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f.trim() !== '')) rows.push(row);
  return rows;
}

function findCol(headers: string[], ...patterns: RegExp[]): number {
  for (const p of patterns) {
    const i = headers.findIndex(h => p.test(h));
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * Reads a transactions CSV downloaded from a card or bank website.
 * Works with the common layouts (Chase, Amex, Capital One, Discover, Citi,
 * Bank of America, …) by finding the date / description / amount columns.
 */
export function parseStatementCsv(text: string): ParseResult {
  const rows = parseCsvRows(text);
  const headerAt = rows.findIndex(r => r.some(h => /date/i.test(h)) && r.some(h => /amount|debit|charge/i.test(h)));
  if (headerAt < 0) throw new Error("Couldn't find the Date and Amount columns in this file. Make sure it's the transactions CSV from your card's website.");
  const headers = rows[headerAt].map(h => h.trim().toLowerCase());

  const dateCol = findCol(headers, /trans(action)?\.?\s*date/, /^date$/, /^(?!.*post).*date/, /date/);
  const descCol = findCol(headers, /description/, /payee/, /merchant/, /^name$/, /details/, /memo/);
  const debitCol = findCol(headers, /^debit/, /withdraw/, /^charges?$/);
  const creditCol = findCol(headers, /^credit$/, /^credits?\b/, /deposit/, /^payments?$/);
  const amountCol = findCol(headers, /^amount/, /amount$/);
  const catCol = findCol(headers, /category/);
  if (dateCol < 0 || descCol < 0 || (amountCol < 0 && debitCol < 0)) {
    throw new Error("Couldn't find the Date, Description and Amount columns in this file.");
  }

  type Raw = { date: string; desc: string; signed: number; cat?: string };
  const raws: Raw[] = [];
  for (const r of rows.slice(headerAt + 1)) {
    const date = parseDate(r[dateCol] ?? '');
    const desc = (r[descCol] ?? '').trim();
    if (!date || !desc) continue;
    let signed: number | null = null;
    if (debitCol >= 0 && amountCol < 0) {
      const d = parseMoney(r[debitCol] ?? '');
      const c = creditCol >= 0 ? parseMoney(r[creditCol] ?? '') : null;
      if (d) signed = Math.abs(d);           // purchases positive
      else if (c) signed = -Math.abs(c);     // credits negative
    } else {
      signed = parseMoney(r[amountCol] ?? '');
    }
    if (signed === null || signed === 0) continue;
    raws.push({ date, desc, signed, cat: catCol >= 0 ? r[catCol]?.trim() : undefined });
  }
  return splitPurchases(raws.map(r => ({ date: r.date, desc: r.desc, signed: r.signed, cat: r.cat })));
}

/**
 * Cards disagree on sign: some list purchases as negative (Chase), others
 * as positive (Amex). Most lines on a card statement are purchases, so the
 * more common sign is "purchase"; the rest are payments, refunds, credits.
 */
function splitPurchases(raws: { date: string; desc: string; signed: number; cat?: string }[]): ParseResult {
  const neg = raws.filter(r => r.signed < 0).length;
  const purchaseSign = neg > raws.length / 2 ? -1 : 1;
  const txns: ParsedTxn[] = [];
  let skippedCredits = 0;
  for (const r of raws) {
    const isPurchase = Math.sign(r.signed) === purchaseSign && !/payment.*thank|autopay|online payment|payment received/i.test(r.desc);
    if (!isPurchase) { skippedCredits++; continue; }
    txns.push({ date: r.date, amount: Math.round(Math.abs(r.signed) * 100) / 100, merchant: cleanMerchant(r.desc), bankCategory: r.cat || undefined });
  }
  return { txns, skippedCredits };
}

// ─── Screenshot text ─────────────────────────────────────────────────────────

const AMOUNT_ONLY = /^([+\-−–]?\s*\$?\s*[+\-−–]?\s*\d{1,3}(?:,\d{3})*\.\d{2}|[+\-−–]?\s*\$?\s*\d+\.\d{2})(\s*cr)?$/i;
const AMOUNT_AT_END = /^(.*?[A-Za-z].*?)\s+([+\-−–]?\s*\$\s?\d[\d,]*\.\d{2}|[+\-−–]?\d[\d,]*\.\d{2})(\s*cr)?$/i;
const SUMMARY = /balance|available|credit limit|minimum|payment due|due date|statement|rewards|points|cash back|interest|apr|total|spent this|budget/i;
const NOISE = /^(pending|posted|processing|transactions?|recent( activity| transactions)?|see all|view all|activity|search|filter|sort|done|back|home|accounts?|more|details|show more|\d{1,2}:\d{2}( ?[ap]m)?|[\d%]+|lte|5g|4g|wi-?fi|\W+)$/i;

/**
 * Turns lines of text read from a screenshot of a card app or statement
 * into purchases. Card apps list each purchase as a store name followed by
 * its amount (on the same line or the next), under date headings or with a
 * date line nearby. Summary amounts (balances, limits…) are ignored.
 */
export function parseScreenshotLines(lines: string[]): ParseResult {
  let currentDate: string | null = null;
  let merchant: string | null = null;
  let merchantIsSummary = false;
  let pendingDateForMerchant: string | null = null;
  const raws: { date: string; desc: string; signed: number }[] = [];

  function emit(desc: string | null, money: number | null) {
    if (money === null || !desc) return;
    raws.push({ date: pendingDateForMerchant ?? currentDate ?? todayIso(), desc, signed: money });
  }

  for (const rawLine of lines.flatMap(l => l.split('\n'))) {
    const line = rawLine.replace(/\s+/g, ' ').replace(/[•·|]/g, ' ').trim();
    if (!line) continue;

    // A date on its own line (or a date followed by "Pending"/"Posted")
    const dateHead = line.replace(/\s+(pending|posted|processing)$/i, '');
    const d = parseDate(dateHead);
    if (d) {
      if (merchant) pendingDateForMerchant = d; // date printed under the store name
      else { currentDate = d; pendingDateForMerchant = null; }
      continue;
    }

    if (AMOUNT_ONLY.test(line)) {
      if (merchant && !merchantIsSummary) emit(merchant, parseMoney(line.replace(/\s+/g, '')));
      merchant = null; merchantIsSummary = false;
      if (pendingDateForMerchant) { currentDate = currentDate ?? pendingDateForMerchant; pendingDateForMerchant = null; }
      continue;
    }

    const inline = AMOUNT_AT_END.exec(line);
    if (inline) {
      let desc = inline[1].trim();
      // "Nov 25 Starbucks $4.50" — leading date
      const lead = /^([A-Za-z]{3,9}\.? \d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+(.*)$/.exec(desc);
      if (lead && parseDate(lead[1])) { currentDate = parseDate(lead[1]); desc = lead[2]; }
      if (!SUMMARY.test(desc)) emit(desc, parseMoney(inline[2].replace(/\s+/g, '') + (inline[3] ?? '')));
      merchant = null; merchantIsSummary = false; pendingDateForMerchant = null;
      continue;
    }

    if (NOISE.test(line) || line.length < 2) continue;
    // First text line after the last purchase is the store name; extra
    // lines (category labels, card numbers) are ignored.
    if (!merchant) { merchant = line; merchantIsSummary = SUMMARY.test(line); }
    else if (SUMMARY.test(line)) merchantIsSummary = true;
  }

  return splitPurchases(raws);
}

/** Drops exact repeats, e.g. the same purchase seen in two overlapping screenshots. */
export function dedupeTxns(txns: ParsedTxn[]): ParsedTxn[] {
  const seen = new Set<string>();
  return txns.filter(t => {
    const k = `${t.date}|${t.amount}|${storeKey(t.merchant)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ─── PDF statements ──────────────────────────────────────────────────────────

const PDF_DATE = String.raw`(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|[A-Za-z]{3}\.? \d{1,2}(?:, \d{4})?)`;
const PDF_LINE = new RegExp(
  String.raw`^(${PDF_DATE})(?:\s+(?:${PDF_DATE}))?\s+(.*?[A-Za-z].*?)\s+([+\-−–]?\s?\$?\s?[\d,]+\.\d{2}(?:\s?CR)?|\(\$?[\d,]+\.\d{2}\))\s*[^\w$().-]*$`,
  'i',
);

/**
 * Reads the transaction lines of a PDF card statement. Statement lines
 * start with the transaction date (sometimes also the posting date), then
 * the description, and end with the amount:
 *   "11/25  11/26  MARKET BASKET #12 BURLINGTON MA   84.21"
 * Summary lines (balances, due dates, rewards) don't start with a date and
 * are ignored. If no lines look like that, falls back to the looser
 * screenshot reader.
 */
export function parseStatementPdfLines(lines: string[]): ParseResult {
  const raws: { date: string; desc: string; signed: number }[] = [];
  for (const line of lines) {
    const m = PDF_LINE.exec(line.trim());
    if (!m) continue;
    const date = parseDate(m[1]);
    const signed = parseMoney(m[3].replace(/\s+/g, ' ').replace(/^([+\-−–])\s/, '$1').replace(/\$\s/, '$'));
    if (!date || signed === null || signed === 0) continue;
    const desc = m[2].trim();
    if (SUMMARY.test(desc) && !/interest charge|fee/i.test(desc)) continue;
    raws.push({ date, desc, signed });
  }
  if (raws.length === 0) return parseScreenshotLines(lines);
  return splitPurchases(raws);
}
