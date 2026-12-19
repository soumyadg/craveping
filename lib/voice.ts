// Device-voice fallback selection (cloud voice stays first and is
// unchanged). Build 15: the device's own locale wins — a Stockholm
// phone (sv-SE) gets its Swedish voice, an LA phone (en-US) its
// American voice, a Kolkata phone (en-IN) its Indian voice — instead
// of every phone being scored en-GB > en-US > en-IN. Only when no
// voice matches the device language does the English ranking apply.
// No native dependency: Intl carries the device locale.

export type NavVoice = {
  identifier: string; name: string; language: string; quality?: string;
};

export function deviceLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en';
  } catch {
    return 'en';
  }
}

const normLang = (s: string | null | undefined) =>
  (s ?? '').toLowerCase().replace(/_/g, '-');

const FEMALE = ['serena', 'stephanie', 'kate', 'martha', 'samantha', 'ava',
  'allison', 'susan', 'zoe', 'veena', 'heera', 'priya', 'female'];

export function scoreNavVoice(v: NavVoice, locale: string): number {
  const lang = normLang(v.language);
  const want = normLang(locale) || 'en';
  const wantLang = want.split('-')[0];
  const id = `${v.identifier} ${v.name}`.toLowerCase();
  let n = 0;
  if (lang === want) n += 400; // exact device locale, e.g. sv-SE
  else if (lang.split('-')[0] === wantLang) n += 320; // same language
  else if (lang.startsWith('en-gb')) n += 100;
  else if (lang.startsWith('en-us')) n += 70;
  else if (lang.startsWith('en-in')) n += 40;
  else if (lang.startsWith('en')) n += 20;
  else return -100; // unrelated language: never read nav text in it
  if (id.includes('premium')) n += 60;
  if (v.quality === 'Enhanced') n += 50;
  if (id.includes('enhanced') || id.includes('network')) n += 40;
  if (FEMALE.some((f) => id.includes(f))) n += 25;
  if (id.includes('compact') || id.includes('eloquence') || id.includes('default')) n -= 80;
  return n;
}

export function pickNavVoice(
  voices: NavVoice[], locale: string = deviceLocale(),
): NavVoice | null {
  const best = [...(voices ?? [])]
    .sort((a, b) => scoreNavVoice(b, locale) - scoreNavVoice(a, locale))[0];
  return best && scoreNavVoice(best, locale) > 0 ? best : null;
}
