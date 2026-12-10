// Haggle Street shared data: tuning, categories, the 120-item collection,
// shopper types and stall tiers. Read by the server and every client.

// ---- Phase lengths (seconds). Autoplay shortens them so a run fits ~90 s.
export const PHASE_NAMES = ['Delivery', 'Set up', 'Trading', 'Close'];
export const PHASE_SECONDS = [30, 30, 180, 60];
export const AUTOPLAY_PHASE_SECONDS = [10, 8, 55, 14];

export const STALL_COUNT = 8;
export const MAX_STOCK = 6;
export const START_COINS = 60;
export const OFFER_COUNT = 8;

// Stall positions: four on each side of one straight street running along Z.
// Left stalls (0-3) face +X, right stalls (4-7) face -X. Index 0/4 nearest the camera end.
export const STALL_Z = [6, -2, -10, -18];
export const STALL_X = 5.6;
export function stallPos(i: number): {x: number; z: number; facing: number} {
  const left = i < 4;
  return {x: left ? -STALL_X : STALL_X, z: STALL_Z[i % 4], facing: left ? 1 : -1};
}
/** The stall across the street is never a neighbour: neighbours are the stalls beside it on the same side. */
export function neighbours(i: number): number[] {
  const side = i < 4 ? 0 : 4;
  const k = i % 4;
  const out: number[] = [];
  if (k > 0) out.push(side + k - 1);
  if (k < 3) out.push(side + k + 1);
  return out;
}

// ---- Stall tiers, unlocked by reputation and bought with coins.
export const TIER_NAMES = ['Blanket', 'Trestle table', 'Covered stall', 'Corner shop', 'Emporium'];
export const TIER_MODEL = ['Blanket', 'Trestle', 'Covered', 'Corner', 'Emporium'];
export const TIER_REP = [0, 10, 30, 60, 100];
export const TIER_COST = [0, 60, 140, 260, 420];
/** How strongly a tier pulls passing shoppers in (cosmetics never change this). */
export const TIER_PULL = [1.0, 1.25, 1.5, 1.8, 2.2];
/** Counter-top height of each tier, for goods placement. */
export const TIER_TOP = [0.08, 0.9, 0.9, 1.08, 1.19];

// ---- Cosmetic decorations: look only, never change haggling or progression.
export const DECOR_NAMES = ['Flower planter', 'Oak barrel', 'Shade tree'];
export const DECOR_COST = [25, 60, 90];

// ---- The collection book: 6 categories x 20 quirky second-hand items.
export const CATEGORIES = ['Garden', 'Kitchen', 'Retro Lights', 'Music', 'Toys', 'Fashion'];
export const CATEGORY_MODEL = ['Garden', 'Kitchen', 'Lights', 'Music', 'Toys', 'Fashion'];
export const CATEGORY_COLOR = ['#3F9A4A', '#B9C0C9', '#FF6A3D', '#3D6FD1', '#D6453D', '#FF5D8F'];
export const ITEM_NAMES: string[][] = [
  ['One-armed garden gnome', 'Fishing gnome', 'Concrete frog', 'Rusty watering can', 'Plastic flamingo', 'Wind-up sprinkler',
   'Mossy birdbath', 'Gnome with sunglasses', 'Cracked sundial', 'Solar fairy lamp', 'Tin rooster vane', 'Squeaky wheelbarrow',
   'Hedgehog boot scraper', 'Stone owl', 'Giant novelty trowel', 'Mushroom stool', 'Retired lawn jockey hat', 'Bonsai in a teacup',
   'Haunted scarecrow head', 'Golden gnome king'],
  ['Haunted toaster', 'Singing kettle', 'Egg cup army', 'Fondue set (1970s)', 'Spoon that bends', 'Chipped teapot',
   'Pineapple ice bucket', 'Robot blender', 'Cuckoo egg timer', 'Avocado slicer duo', 'Novelty cheese grater', 'Ghostly gravy boat',
   'Cocktail shaker', 'Wobbly cake stand', 'Lobster oven mitt', 'Copper jelly mould', 'Talking fridge magnet', 'Rainbow pasta maker',
   'Cursed cookie jar', 'Chef-signed rolling pin'],
  ['Lava lamp', 'Disco ball', 'Plasma globe', 'Neon flamingo sign', 'Fibre-optic flower', 'Mushroom desk lamp',
   'Glitter motion lamp', 'Lighthouse nightlight', 'Moon lamp', 'Flickering candelabra', 'Traffic light lamp', 'Star projector',
   'Jellyfish lamp', 'Tiffany-ish shade', 'Lightbulb aquarium', 'Rocket lamp', 'Glow cube', 'Paper lantern stack',
   'Haunted chandelier', 'Gold lava lamp'],
  ['Boombox', 'Scratched vinyl record', 'Cassette mixtape', 'Kazoo choir set', 'Bongo drums', 'Ukulele with 3 strings',
   'Karaoke microphone', 'Accordion (wheezy)', 'Cowbell', 'Theremin kit', 'Walkman', 'Tambourine',
   'Gramophone horn', 'Recorder (pre-loved)', 'Triangle of destiny', 'Singing fish plaque', 'Jukebox selector', 'Harmonica belt',
   'Signed golden record', 'Platinum boombox'],
  ['Wind-up tin robot', 'Bouncy ball pyramid', 'Rubber duck captain', 'Yo-yo champion', 'Jigsaw (one piece missing)', 'Toy rocket',
   'Marble bag', 'Snow globe', 'Spinning top', 'Slinky (tangled)', 'Puppet with one eye', 'Kite shaped like a fish',
   'Board game: Haggle!', 'Toy dinosaur', 'Magic 8-ball', 'Clockwork mouse', 'Puzzle cube', 'Ventriloquist dummy',
   'Haunted teddy bear', 'Golden robot'],
  ['Sequin cowboy boots', 'Feather fedora', 'Neon leg warmers', 'Tie-dye bucket hat', 'Shoulder-pad blazer', 'Glitter platform shoes',
   'Fake fur stole', 'Monocle (spare)', 'Bowling shirt', 'Velvet cape', 'Alien sunglasses', 'Knitted tie',
   'Pirate tricorn', 'Tuxedo T-shirt', 'Moon boots', 'Bow tie that spins', 'Top hat (dented)', 'Rhinestone belt',
   'Ghost bedsheet costume', 'Gilded crown'],
];
export const ITEMS_PER_CATEGORY = 20;
export const ITEM_TOTAL = CATEGORIES.length * ITEMS_PER_CATEGORY; // 120

/** Retail value of an item: rarer items (higher index) are worth more. */
export function itemValue(cat: number, idx: number): number {
  return Math.round(6 + idx * 1.6 + (idx >= 18 ? 18 : 0) + cat * 0.5);
}
export function wholesale(cat: number, idx: number): number {
  return Math.max(2, Math.round(itemValue(cat, idx) * 0.5));
}
export function itemName(cat: number, idx: number): string {
  return ITEM_NAMES[cat][idx];
}

// ---- Shopper types. maxMul: hidden max = value * maxMul (with spread).
export interface ShopperType {
  key: string;
  label: string;
  maxMul: number;
  open: number; // opening offer as a fraction of hidden max
  patienceMin: number;
  patienceMax: number;
  pitch: number; // how much a Pitch raises the hidden max
  bundle: number; // multiplier on the second item for a bundle
  weight: number; // spawn weight
}
export const SHOPPERS: ShopperType[] = [
  {key: 'Pensioner', label: 'Bargain Pensioner', maxMul: 0.95, open: 0.35, patienceMin: 4, patienceMax: 5, pitch: 0.04, bundle: 0.9, weight: 3},
  {key: 'Collector', label: 'Collector', maxMul: 0.8, open: 0.5, patienceMin: 3, patienceMax: 4, pitch: 0.1, bundle: 0.8, weight: 2},
  {key: 'Student', label: 'Broke Student', maxMul: 0, open: 0.4, patienceMin: 3, patienceMax: 3, pitch: 0, bundle: 0, weight: 2},
  {key: 'Tourist', label: 'Tourist', maxMul: 1.6, open: 0.55, patienceMin: 4, patienceMax: 5, pitch: 0.15, bundle: 1.0, weight: 3},
  {key: 'Reseller', label: 'Reseller', maxMul: 1.0, open: 0.45, patienceMin: 3, patienceMax: 4, pitch: 0.05, bundle: 1.6, weight: 2},
];
// ---- Haggle tuning.
/**
 * A shopper only negotiates while the ask is within this multiple of their hidden
 * maximum. Above it they think the price is silly: their offer does not move, and
 * the only ways forward are to drop the price, win them over with a Pitch, or take
 * what they have already offered. Without this, pricing everything sky-high and
 * pressing Hold then Accept won every haggle.
 */
export const HAGGLE_RANGE = 1.25;
/** How far a shopper's offer moves toward their hidden maximum after each kind of move, while the ask is in range. */
export const RAISE_DROP = 0.35; // you gave ground, so they do too
export const RAISE_HOLD = 0.15; // standing firm earns a little
export const RAISE_OTHER = 0.25; // pitch or bundle
export const COLLECTOR_FAV_MUL = 2.1;
export const STUDENT_COINS = 3;
export const VIP_MUL = 2.6;
export const POOL_PER_TYPE = 4;

// ---- Daily quests (three are drawn each day).
export interface QuestDef { key: string; text: string; goal: number; reward: number; }
export const QUESTS: QuestDef[] = [
  {key: 'sell', text: 'Sell 4 items', goal: 4, reward: 30},
  {key: 'profit', text: 'Make 40 coins profit', goal: 40, reward: 35},
  {key: 'bundle', text: 'Close a bundle deal', goal: 1, reward: 25},
  {key: 'collector', text: 'Sell to the Collector', goal: 1, reward: 25},
  {key: 'student', text: 'Sell to the Broke Student', goal: 1, reward: 20},
  {key: 'fair', text: 'Make 3 fair deals', goal: 3, reward: 30},
  {key: 'pitch', text: 'Win a deal after a Pitch', goal: 1, reward: 20},
  {key: 'vip', text: 'Win the VIP sale', goal: 1, reward: 50},
  {key: 'tourist', text: 'Sell to a Tourist for 2x value', goal: 1, reward: 30},
];

// ---- Saved progress: one player variable (PVar) per player holding a small JSON object.
/** The save slot. Renaming it starts every player from scratch. */
export const SAVE_VARIABLE = 'haggle_street_save';
export const SAVE_VERSION = 1;
/** A stall with nothing to sell and too few coins to restock is topped up to this at Delivery, so nobody is ever stuck. */
export const STALL_FLOAT = 20;
export interface SaveData {
  v: number;
  /** Coins, with any unsold stock counted at what was paid for it (stock itself is not saved). */
  coins: number;
  rep: number;
  tier: number;
  decor: number;
  /** The collection book: one '0' or '1' per item, ITEM_TOTAL characters. */
  book: string;
  /** Week the weekly total belongs to (see weekNumber). */
  week: number;
  weekTotal: number;
}
export function encodeBook(book: Set<number>): string {
  let out = '';
  for (let id = 0; id < ITEM_TOTAL; id++) out += book.has(id) ? '1' : '0';
  return out;
}
export function decodeBook(s: unknown): Set<number> {
  const out = new Set<number>();
  if (typeof s !== 'string') return out;
  for (let id = 0; id < ITEM_TOTAL && id < s.length; id++) if (s[id] === '1') out.add(id);
  return out;
}
/** Weeks since 1970 counted from Monday 00:00 UTC, so the weekly total restarts each Monday. */
export function weekNumber(nowMs: number): number {
  return Math.floor((Math.floor(nowMs / 86400000) + 3) / 7);
}
/** Turns whatever the backend returned into a clean save, or null when the player has none (or it is not one of ours). */
export function readSave(raw: unknown): SaveData | null {
  if (raw == null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const int = (x: unknown, lo: number, hi: number): number => (typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : lo);
  if (r.v !== SAVE_VERSION || typeof r.coins !== 'number' || !Number.isFinite(r.coins)) return null;
  return {
    v: SAVE_VERSION,
    coins: int(r.coins, 0, 1e9),
    rep: int(r.rep, 0, 1e9),
    tier: int(r.tier, 0, TIER_NAMES.length - 1),
    decor: int(r.decor, 0, DECOR_NAMES.length),
    book: encodeBook(decodeBook(r.book)),
    week: int(r.week, 0, 1e9),
    weekTotal: int(r.weekTotal, 0, 1e9),
  };
}

// ---- UI palette (shared with XAML colours).
export const PALETTE = {
  sunGold: '#F2C14E',
  awningRed: '#D6453D',
  cream: '#F3E6C8',
  teal: '#2F8F83',
  violet: '#5B2D8A',
  ink: '#2B2230',
  leaf: '#3F9A4A',
};
