// @ts-check
import { createInstance } from "./i18next.js";
import en from "./locales/en.json" with { type: "json" };
import es from "./locales/es.json" with { type: "json" };
import fr from "./locales/fr.json" with { type: "json" };
import zhHans from "./locales/zh-Hans.json" with { type: "json" };

// What the user reads, in their language. Each key starts with the name of the
// file that uses it. No DOM.

/**
 * The languages that the page uses. Add one only once a fluent speaker has
 * checked it, because a mistake could lead someone to approve the wrong thing.
 *
 * @type {Translations}
 */
export const TRANSLATIONS = { en, es, fr, "zh-Hans": zhHans };

/** @typedef {Record<string, Record<string, string>>} Translation */
/** @typedef {{ en: Translation } & Record<string, Translation>} Translations */
/**
 * @template {string} K
 * @typedef {K extends `${infer Base}_${"one" | "other"}` ? Base : K} WithoutPlural
 */
/** @typedef {{ [F in keyof typeof en]: `${F}.${WithoutPlural<keyof typeof en[F] & string>}` }[keyof typeof en]} Key */
/** @typedef {ReturnType<typeof createTexts>} Texts */

/** The copy has no types of its own. */
const create = /** @type {typeof import("i18next").createInstance} */ (
  createInstance
);

const PLURAL = /_(zero|one|two|few|many|other)$/;
const PLACEHOLDER = /\{\{(\w+)\}\}/;

/** A problem to tell the user about in their language. */
export class TextError extends Error {
  /** @param {Key} key */
  constructor(key) {
    super(key);
    this.key = key;
  }
}

/** Such as "zh-Hans" for "zh-CN". Null if it isn't a language tag. @param {string} tag */
function written(tag) {
  try {
    const { language, script } = new Intl.Locale(tag).maximize();
    return `${language}-${script}`;
  } catch {
    return null;
  }
}

/**
 * Whether it has everything that English has. A phone can keep an older file
 * for a while, and a warning must never be half translated.
 *
 * @param {string} language @param {Translation} texts @param {Translation} english
 */
function isComplete(language, texts, english) {
  const forms = new Intl.PluralRules(language).resolvedOptions()
    .pluralCategories;
  return Object.entries(english).every(([file, entries]) =>
    Object.keys(entries).every((key) => {
      const base = key.replace(PLURAL, "");
      const wanted =
        base === key ? [key] : forms.map((form) => `${base}_${form}`);
      return wanted.every((each) => texts[file]?.[each]);
    }),
  );
}

/**
 * The first language that has a translation, or else English. The script has to
 * match too, so that nobody gets Simplified Chinese for Traditional.
 *
 * @param {readonly string[]} preferred
 * @param {string[]} translated
 */
function chooseLanguage(preferred, translated) {
  for (const tag of preferred) {
    const wanted = written(tag);
    const translation = translated.find((each) => written(each) === wanted);
    if (wanted !== null && translation) {
      // Dates need a region. If lata doesn't say which, the phone may.
      const regional = [tag, ...preferred].find(
        (each) => written(each) === wanted && new Intl.Locale(each).region,
      );
      // Without the rest of the tag, which could change the calendar.
      const { baseName } = new Intl.Locale(regional ?? tag);
      return { language: baseName, translation };
    }
  }
  return { language: "en", translation: "en" };
}

/**
 * @param {readonly string[]} preferred Language tags, the preferred one first. They only pick from the list above.
 * @param {Translations} [translations] For tests.
 */
export function createTexts(preferred, translations = TRANSLATIONS) {
  const complete = Object.keys(translations).filter(
    (name) =>
      name === "en" ||
      isComplete(name, translations[name] ?? {}, translations.en),
  );
  const { language, translation } = chooseLanguage(preferred, complete);
  const i18n = create();
  // The default writes to the console.
  i18n.use({ type: "logger", log() {}, warn() {}, error() {} });
  // It has everything it needs, so this is done when it returns.
  void i18n.init({
    lng: translation,
    fallbackLng: false,
    resources: {
      [translation]: { translation: translations[translation] ?? {} },
    },
    initAsync: false,
    nsSeparator: false,
    // Otherwise the user would see the key.
    parseMissingKeyHandler: (key) => {
      throw new Error(`No text for ${key}`);
    },
  });

  /**
   * A sentence in parts, so that a name can be an element of its own. The values
   * go in only after the translation was taken apart, so nothing in them can
   * pass for a part of it.
   *
   * @template T
   * @param {Key} key
   * @param {Record<string, T | string | number>} [values] `count` chooses the plural form.
   * @returns {(T | string)[]}
   */
  const sentence = (key, values = {}) => {
    const { count } = values;
    const text = i18n.t(key, {
      skipInterpolation: true,
      ...(typeof count === "number" ? { count } : {}),
    });
    return `${text}`.split(PLACEHOLDER).map((part, index) => {
      if (index % 2 === 0) return part;
      const value = values[part];
      if (value === undefined) throw new Error(`No ${part} for ${key}`);
      return typeof value === "number" ? `${value}` : value;
    });
  };

  return {
    /** The language of the texts, with the user's region if it is known. */
    language,
    sentence,
    /** @param {Key} key @param {Record<string, string | number>} [values] */
    t: (key, values) => sentence(key, values).join(""),
  };
}
