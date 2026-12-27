// Picks one meal idea from what is really in the kitchen. No AI, no cost.
export type Item = { name: string; place: string; category: string; qty: number; level: number | null; track: string; best_by: string | null; stocked_at: string };
export type Place = { id: string; site: string; name: string; kind: string; parent: string | null };
export type Idea = { key: string; title: string; body: string; place: string; weight: number };

const PASTA = /spaghetti|macaroni|penne|^pasta$/i;
const SAUCE = /tomato sauce|pasta sauce/i;
const TOMATO = /tomato/i;
const RICE = /^(white|jasmine|basmati|parboiled|brown) rice$/i;
const CHICKEN = /^chicken (breast|thighs|drumsticks|wings)$|^whole chicken$/i;
const EGGS = /^eggs$/i;
const BREAD = /^(sliced|homemade|white|wheat) bread$/i;
const CHEESE = /^(cheese|shredded cheese|sliced cheese)$/i;
const VEG = /^mixed vegetables|^carrots$|^bell peppers$|broccoli|green beans|frozen peas/i;
const MINCE = /^ground (beef|turkey)$/i;
const BEANS = /^(black-eyed peas|dry beans|canned beans)$/i;

// Every ingredient listed must be in the same home. First match wins the mention.
const MEALS: { key: string; need: RegExp[]; ask: string }[] = [
  { key: 'pasta-sauce', need: [SAUCE, PASTA], ask: 'Is it a good night for pasta and tomato sauce?' },
  { key: 'sauce', need: [SAUCE], ask: 'Is it a good night for pasta and tomato?' },
  { key: 'bolognese', need: [MINCE, PASTA], ask: 'How about spaghetti and meat sauce tonight?' },
  { key: 'jollof', need: [RICE, TOMATO], ask: 'Sounds like a jollof night?' },
  { key: 'fried-rice', need: [RICE, EGGS, VEG], ask: 'Fried rice tonight?' },
  { key: 'chicken-rice', need: [CHICKEN, RICE], ask: 'Chicken and rice tonight?' },
  { key: 'chicken-veg', need: [CHICKEN, VEG], ask: 'How about a one-pan chicken and vegetable dinner?' },
  { key: 'chicken-pasta', need: [CHICKEN, PASTA], ask: 'Chicken pasta, maybe?' },
  { key: 'omelette', need: [EGGS, CHEESE], ask: 'Omelettes would be quick tonight.' },
  { key: 'french-toast', need: [EGGS, BREAD], ask: 'Breakfast for dinner? French toast is easy.' },
  { key: 'yam-egg', need: [/^yam$/i, EGGS], ask: 'Yam and egg sauce tonight?' },
  { key: 'plantain-egg', need: [/plantain/i, EGGS], ask: 'Fried plantain and eggs tonight?' },
  { key: 'beans-plantain', need: [BEANS, /plantain/i], ask: 'Beans and plantain sounds good, right?' },
  { key: 'grilled-cheese', need: [BREAD, CHEESE], ask: 'Grilled cheese is an easy one tonight.' },
  { key: 'mac', need: [/mac and cheese/i], ask: 'The kids might vote for mac and cheese tonight.' },
  { key: 'tacos', need: [/^tortillas$/i, MINCE], ask: 'Taco night?' },
  { key: 'quesadillas', need: [/^tortillas$/i, CHEESE], ask: 'Quesadillas take ten minutes.' },
  { key: 'burgers', need: [/burger buns/i, MINCE], ask: 'Burger night?' },
  { key: 'fish-rice', need: [/^(salmon|tilapia|mackerel|cod)$/i, RICE], ask: 'Fish and rice tonight?' },
  { key: 'shrimp', need: [/^shrimp$/i, PASTA], ask: 'Shrimp pasta tonight?' },
  { key: 'stew-rice', need: [/stew beef|goat meat/i, TOMATO], ask: 'A good day to make a pot of stew?' },
  { key: 'swallow', need: [/pounded yam flour|garri|semolina/i, /spinach/i], ask: 'Swallow and soup tonight?' },
  { key: 'frozen-pizza', need: [/frozen pizza/i], ask: 'If tonight is busy, pizza is ready to go.' },
  { key: 'squash', need: [/squash/i], ask: 'Squash soup would be nice tonight.' },
  { key: 'pancakes', need: [/pancake mix/i], ask: 'Pancakes for dinner? Nobody will complain.' },
  { key: 'smoothie', need: [/^frozen (mixed berries|strawberries|blueberries|mango|bananas)$/i, /^yogurt/i], ask: 'Smoothies would be an easy treat.' },
];

const has = (i: Item) => (i.track === 'level' ? i.qty > 0 && (i.qty > 1 || (i.level ?? 100) > 10) : i.qty > 0);
const low = (n: string) => (/^(BBQ|Jollof|Nigerian)/.test(n) ? n : n[0].toLowerCase() + n.slice(1));
const and = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const feeds = (i: Item) => (i.track !== 'serves' ? '' : i.qty <= 1 ? ', enough for 1 person' : i.qty <= 3 ? ', enough for 2–3 people' : ', enough for 4 or more');

export function ideas(items: Item[], places: Place[], now: Date): Idea[] {
  const P = Object.fromEntries(places.map((p) => [p.id, p]));
  const top = (id: string) => (P[id]?.parent ? P[P[id].parent!] : P[id]);
  const where = (id: string) => `${/^(fridge|freezer|pantry)$/i.test(top(id).name) ? 'the ' + top(id).name.toLowerCase() : top(id).name}${P[id].parent ? "'s freezer" : ''} at ${top(id).site}`;
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const live = items.filter((i) => has(i) && P[i.place]);
  // Never build a meal around something past its date.
  const good = live.filter((i) => !i.best_by || i.best_by >= today);
  const out: Idea[] = [];

  for (const i of live) {
    if (i.category === 'Leftovers & meals') {
      if (P[i.place].kind !== 'fridge') continue;
      const age = (now.getTime() - Date.parse(i.stocked_at)) / 864e5;
      // Cooked food keeps about 3 to 4 days in a fridge (USDA), so after 3 we say check, not eat.
      if (age >= 3) out.push({ key: 'old:' + i.name, title: 'Check the leftovers', body: `The ${low(i.name)} in ${where(i.place)} has been there about ${Math.floor(age)} days. Time to check it or toss it.`, place: i.place, weight: 4 });
      else if (good.includes(i)) out.push({ key: 'left:' + i.name, title: 'No cooking tonight?', body: `You have ${low(i.name)} in ${where(i.place)}${feeds(i)}. A good night to finish it?`, place: i.place, weight: 2 });
    } else if (i.best_by && P[i.place].kind !== 'freezer') {
      const days = Math.round((Date.parse(i.best_by) - Date.parse(today)) / 864e5);
      if (days >= 0 && days <= 3) out.push({ key: 'soon:' + i.name, title: 'Use it soon', body: `The ${low(i.name)} in ${where(i.place)} is best ${days === 0 ? 'by today' : days === 1 ? 'by tomorrow' : `within ${days} days`}. Can it go in dinner tonight?`, place: i.place, weight: 4 });
    }
  }
  const raw = good.filter((i) => i.category !== 'Leftovers & meals' || P[i.place].kind === 'freezer');
  for (const site of new Set(places.filter((p) => !p.parent).map((p) => p.site))) {
    const here = raw.filter((i) => top(i.place).site === site);
    for (const m of MEALS) {
      const got: Item[] = [];
      for (const r of m.need) { const x = here.find((i) => r.test(i.name) && !got.includes(i)); if (x) got.push(x); }
      if (got.length < m.need.length) continue;
      const one = got.every((i) => i.place === got[0].place);
      out.push({ key: `${m.key}@${site}`, title: 'Dinner idea', body: `You have ${and(got.map((i) => low(i.name)))} ${one ? 'in ' + where(got[0].place) : 'at ' + site}. ${m.ask}`, place: got[0].place, weight: m.need.length > 1 ? 2 : 1 });
    }
  }
  return out;
}

/** Weighted random pick that avoids the last few ideas when it can. */
export function choose(list: Idea[], recent: string[], rnd: () => number = Math.random): Idea | null {
  const fresh = list.filter((i) => !recent.includes(i.key)), pool = fresh.length ? fresh : list;
  let n = rnd() * pool.reduce((s, i) => s + i.weight, 0);
  for (const i of pool) if ((n -= i.weight) < 0) return i;
  return pool[pool.length - 1] ?? null;
}
