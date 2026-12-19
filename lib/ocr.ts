// Caption-less reels (build 17): the name is often burned into a
// frame, but CravePing is link-only — the reel video is never
// downloaded and frames are never extracted from it, and Instagram
// oEmbed no longer returns a thumbnail (removed Nov 2025; oEmbed
// data is display-only anyway). The allowed route: the USER
// screenshots the frame showing the name and shares that screenshot
// to CravePing; Apple Vision OCR reads it on-device. The image
// never leaves the phone and is deleted with the share payload.

export type SharedPayloadLike = {
  value?: string; shareType?: string; mimeType?: string;
};

export function screenshotPayload(
  payloads: SharedPayloadLike[] | null | undefined,
): string | null {
  for (const p of payloads ?? []) {
    if (!p?.value) continue;
    if (p.shareType === 'image'
      || (p.mimeType ?? '').startsWith('image/')
      || /\.(png|jpe?g|heic|webp)(\?|$)/i.test(p.value)) return p.value;
  }
  return null;
}

const UI_JUNK = /^(instagram|reels?|follow|following|share|save|saved|like|likes|comment|comments|send|message|profile|home|search|explore|original audio|see translation|view all|add a comment|liked by|and others|more|less|shop now|learn more|sign up|log in|get the app|open app|watch more|up next|now playing|\d+(\.\d+)?[km]?|\d+:\d+|@[\w.]+|#\w+)$/i;

// OCR lines -> a hint the matcher can use: drop Instagram chrome,
// keep the lines that look like a place name / address, longest
// name-like line first. User still confirms before anything pins.
export function ocrLinesToHint(lines: string[] | null | undefined): string {
  const clean = (lines ?? [])
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 3 && l.length <= 90)
    .filter((l) => !UI_JUNK.test(l))
    .filter((l) => /[A-Za-zÀ-ÿ]/.test(l));
  const unique = [...new Map(clean.map((l) => [l.toLowerCase(), l])).values()];
  // Name-like: capitalised words, few digits. Address-like lines
  // (postcode/street words) are kept after, they disambiguate city.
  const nameLike = unique.filter((l) => /^[A-ZÀ-Þ]/.test(l)
    && (l.match(/\d/g) ?? []).length <= 2);
  const rest = unique.filter((l) => !nameLike.includes(l));
  return [...nameLike, ...rest].slice(0, 4).join(' · ');
}
