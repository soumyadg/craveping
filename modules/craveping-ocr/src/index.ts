import { requireOptionalNativeModule } from 'expo';

type CravePingOcrNative = {
  recognizeText(uri: string, languages: string[]): Promise<string[]>;
};

// Absent in old binaries / Android: null, never a crash.
const native = requireOptionalNativeModule<CravePingOcrNative>('CravePingOcr');

export const ocrAvailable = !!native;

export async function recognizeScreenshotText(
  uri: string,
  language?: string,
): Promise<string[]> {
  if (!native) return [];
  const languages = language ? [language, 'en'] : ['en'];
  return native.recognizeText(uri, [...new Set(languages)]);
}
