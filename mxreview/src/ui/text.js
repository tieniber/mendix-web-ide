// Translatable text (Texts$Text) in one language everywhere: the app's default language (from its
// project settings, set once the review loads), else English, else the first translation. Every
// view reads text through here, so the Preview, Structure and Steps show the same words.
let language = 'en_US';
export const setLanguage = (code) => { if (code) language = code; };

export function textOf(t) {
  if (typeof t === 'string') return t;
  const items = t && typeof t === 'object' && Array.isArray(t.Items) ? t.Items.filter((i) => i && typeof i === 'object') : null;
  if (!items?.length) return '';
  return (items.find((i) => i.LanguageCode === language) || items.find((i) => i.LanguageCode === 'en_US') || items[0]).Text ?? '';
}
