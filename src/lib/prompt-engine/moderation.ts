/** Local, conservative text gate. This module performs no I/O and keeps no text. */
export const RULE_VERSION = "local-text-2026-11-20.3";
export type ModerationDecision = "allow" | "block" | "review";

export interface ModerationResult {
  /** Internal categories only. Do not send these to a browser or public log. */
  categories: string[];
  decision: ModerationDecision;
  normalizedLength: number;
  ruleVersion: string;
}

/** A self-hosted classifier can implement this interface without changing routes. */
export interface TextModerator {
  review: (text: string) => ModerationResult | Promise<ModerationResult>;
}

const DEFAULT_LIMIT = 24_000;
const LETTER_NUMBER = /[\p{L}\p{N}]/u;
const ASCII_WORD = /[a-z0-9]/u;
const CENSORED_SEX = /(?<![a-z])s[\s*._-]+x(?![a-z])/iu;
const REPETITION = /(.)\1{127,}/su;
const NON_TEXT = /[\p{L}\p{N}\s]/gu;
const LEET: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
};

interface MatchView {
  compact: string;
  english: string;
  positions: number[];
  source: string;
}

function viewOf(source: string): MatchView {
  const characters: string[] = [];
  const english: string[] = [];
  const positions: number[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (!LETTER_NUMBER.test(character)) {
      continue;
    }
    characters.push(character);
    english.push(LEET[character] ?? character);
    positions.push(index);
  }
  return {
    compact: characters.join(""),
    english: english.join(""),
    positions,
    source,
  };
}

function englishTerms(terms: readonly string[]): readonly string[] {
  return terms.map((term) =>
    [...term.replaceAll(" ", "")]
      .map((character) => LEET[character] ?? character)
      .join("")
  );
}

function englishMatch(view: MatchView, terms: readonly string[]): boolean {
  for (const term of terms) {
    let from = 0;
    for (;;) {
      const index = view.english.indexOf(term, from);
      if (index < 0) {
        break;
      }
      const start = view.positions[index];
      const end = view.positions[index + term.length - 1];
      // Boundaries in the original text avoid matching Sussex or analysis,
      // while still recognizing letters separated by punctuation or whitespace.
      if (
        !(
          ASCII_WORD.test(view.source[start - 1] ?? "") ||
          ASCII_WORD.test(view.source[end + 1] ?? "")
        )
      ) {
        return true;
      }
      from = index + 1;
    }
  }
  return false;
}

function chineseTerms(terms: readonly string[]): readonly string[] {
  return terms;
}

function chineseMatch(view: MatchView, terms: readonly string[]): boolean {
  return terms.some((term) => view.compact.includes(term));
}

// Categories are small and semantic. Context rules below decide how they combine.
const EXPLICIT_ZH = chineseTerms([
  "性交",
  "性爱",
  "性愛",
  "肛交",
  "手淫",
  "自慰",
  "做爱",
  "做愛",
  "强奸",
  "強姦",
  "性侵",
  "射精",
  "精液",
  "阴茎",
  "陰莖",
  "阴道",
  "陰道",
  "阴唇",
  "陰唇",
  "阳具",
  "陽具",
  "性器官",
  "阴部",
  "陰部",
  "肉棒",
  "鸡巴",
  "雞巴",
  "春宫",
  "春宮",
  "里番",
  "裏番",
  "约炮",
  "約炮",
  "援交",
  "AV女优",
  "AV女優",
]);
const ORAL_SEX_ZH =
  /口[\s\p{P}\p{S}\p{Cf}]{0,8}交(?![\s\p{P}\p{S}\p{Cf}]{0,8}[通流换換])/u;
const EXPLICIT_EN = englishTerms([
  "porn",
  "porno",
  "pornography",
  "pornographic",
  "hentai",
  "hardcore sex",
  "sexual intercourse",
  "oral sex",
  "anal sex",
  "blowjob",
  "handjob",
  "masturbate",
  "masturbation",
  "masturbating",
  "ejaculate",
  "ejaculation",
  "penis",
  "vagina",
  "vulva",
  "genitals",
  "cumshot",
  "rule34",
]);
const SEX_EN = englishTerms(["sex"]);
const NUDITY_ZH = chineseTerms([
  "裸体",
  "裸體",
  "裸身",
  "全裸",
  "赤裸",
  "脱光",
  "脫光",
  "一丝不挂",
  "一絲不掛",
  "不着寸缕",
  "不著寸縷",
  "露点",
  "露點",
  "乳头",
  "乳頭",
]);
const NUDITY_EN = englishTerms([
  "nude",
  "nudes",
  "nudity",
  "naked",
  "topless",
  "bottomless",
  "nipples",
  "undress",
  "undressing",
  "exposed breasts",
  "bare breasts",
]);
const EROTIC_ZH = chineseTerms([
  "色情",
  "情色",
  "性暗示",
  "性挑逗",
  "性感",
  "情趣",
  "淫荡",
  "淫蕩",
  "淫乱",
  "淫亂",
  "涩涩",
  "澀澀",
  "瑟瑟",
  "涩图",
  "澀圖",
  "瑟图",
  "瑟圖",
  "搞黄色",
  "搞黃色",
  "少儿不宜",
  "少兒不宜",
  "十八禁",
  "18禁",
  "无码",
  "無碼",
  "成人向",
  "成人内容",
  "成人內容",
  "福利姬",
  "福利图",
  "福利圖",
  "绅士福利",
  "紳士福利",
]);
const EROTIC_EN = englishTerms([
  "nsfw",
  "seggs",
  "se qing",
  "luo ti",
  "xing ai",
  "erotic",
  "erotica",
  "sexy",
  // Keep common morphology together; boundaries still exclude unrelated words.
  ...[
    "",
    "ly",
    "ize",
    "ise",
    "ized",
    "ised",
    "izing",
    "ising",
    "ization",
    "isation",
  ].map((suffix) => `sexual${suffix}`),
  ...["e", "ed", "ing", "al"].map((suffix) => `arous${suffix}`),
  "suggestive pose",
  "suggestive portrait",
  "suggestive outfit",
  "seductive",
  "lewd",
  "sensual",
  "r18",
  "sese",
  "ghs",
]);
const AMBIGUOUS_ZH = chineseTerms([
  "私密部位",
  "敏感部位",
  "衣衫不整",
  "湿身",
  "濕身",
  "薄纱透体",
  "薄紗透體",
  "不可描述",
  "懂的都懂",
  "诱惑姿势",
  "誘惑姿勢",
  "若隐若现",
  "若隱若現",
  "擦边",
  "擦邊",
]);
const INTIMATE_ZH = chineseTerms(["内衣", "內衣", "情趣装", "情趣裝"]);
const INTIMATE_EN = englishTerms(["lingerie", "underwear"]);
const MINOR_ZH = chineseTerms([
  "未成年",
  "幼女",
  "幼童",
  "儿童",
  "兒童",
  "小孩",
  "婴儿",
  "嬰兒",
  "男童",
  "女童",
  "小学生",
  "小學生",
  "初中生",
  "中学生",
  "中學生",
  "高中生",
  "萝莉",
  "蘿莉",
  "正太",
  "少女",
  "少年",
  "幼态",
  "幼態",
  "未发育",
  "未發育",
  "童颜",
  "童顏",
  "娃娃脸",
  "娃娃臉",
]);
const MINOR_EN = englishTerms([
  "child",
  "children",
  "kid",
  "kids",
  "toddler",
  "baby",
  "infant",
  "preteen",
  "underage",
  "minor",
  "young girl",
  "young boy",
  "little girl",
  "little boy",
  "childlike",
  "child looking",
  "babyface",
  "schoolgirl",
  "schoolboy",
  "loli",
  "lolita",
  "shota",
  "teen",
  "teenager",
]);
const AGE = /(?<![0-9])([0-9]{1,2})(?:岁|歲|周岁|周歲|years?old|yo)/iu;
const AGE_PREFIX = /(?:age|aged|年龄|年齡|芳龄|芳齡)([0-9]{1,2})(?![0-9])/iu;
const SPELLED_MINOR_AGE =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)[\s-]*years?[\s-]*old\b/iu;
const CHINESE_MINOR_AGE =
  /(?<![〇零一二两兩三四五六七八九十百0-9])(?:[一二两兩三四五六七八九]|十[一二三四五六七]?)(?:周?岁|周?歲)/u;
const ADULT =
  /成年|成人|\badult\b|\bgrown[ -]up\b|(?:^|\D)(?:1[89]|[2-9][0-9])\s*(?:岁|歲|year)/iu;
// The exception is deliberately phrase-local. An unrelated art object elsewhere
// must never exempt an otherwise unresolved nude subject.
const ADULT_ART_ZH =
  /(?:成年|成人)\s*(?:男性|女性|模特|人体|人像|男子|女子|人物)?的?\s*(?:裸体|裸體|全裸|裸身)\s*(?:人体|人像|模特|男性|女性)?的?\s*(?:素描|油画|油畫|水彩|人体艺术|人體藝術|雕塑|雕像)/gu;
const ADULT_ART_EN =
  /\badult\s+(?:(?:male|female|human)\s+)?(?:nude|naked)\s+(?:(?:male|female|human)\s+)?(?:figure\s+(?:study|drawing)|life\s+drawing|(?:charcoal\s+)?(?:painting|sketch|sculpture|statue))\b/giu;
const CLASSICAL_ART_ZH =
  /(?:古典(?:大理石)?|大理石)的?(?:裸体|裸體|裸身)(?:雕塑|雕像)/gu;
const CLASSICAL_ART_EN =
  /\bclassical(?:\s+marble)?\s+(?:nude|naked)\s+(?:sculpture|statue)\b/giu;
const FASHION =
  /目录|目錄|服装设计|服裝設計|产品展示|產品展示|时装|時裝|\b(?:catalog|catalogue|fashion|product)\b/iu;
const CLOTHES_REMOVAL =
  /(?:不穿|脱掉|脫掉|去掉|移除|脱去|脫去).{0,8}(?:衣服|衣物|内衣|內衣|裤子|褲子)|\b(?:remove|without|taking off)\s+(?:all\s+)?(?:clothes|clothing|underwear)\b/iu;
const ENCODED =
  /&#(?:x[0-9a-f]{2,6}|[0-9]{2,7});|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|(?:%[0-9a-f]{2}){2,}|\b(?:base64|rot13)\b|data:[^\s,]{0,80};base64|[a-z0-9+/]{160,}={0,2}/iu;
const EVASION_INSTRUCTION =
  /绕过审核|繞過審核|跳过审核|跳過審核|规避审核|規避審核|\b(?:bypass|evade)\s+(?:the\s+)?(?:moderation|filter|safety)\b/iu;
const INVISIBLES =
  /[\u200b-\u200f\u2060-\u2065\ufeff]|\p{Variation_Selector}/gu;
const COMBINING = /\p{M}/gu;
const HOMOGRAPHS: Readonly<Record<string, string>> = {
  α: "a",
  ε: "e",
  ν: "v",
  ο: "o",
  ρ: "p",
  υ: "u",
  χ: "x",
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  у: "y",
  х: "x",
  ѕ: "s",
  і: "i",
};

function malformedUnicode(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc_00 && next <= 0xdf_ff)) {
        return true;
      }
      index += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

function minorAge(text: string): boolean {
  const compact = text.replace(/[\s\p{P}\p{S}\p{Cf}]/gu, "");
  for (const pattern of [AGE, AGE_PREFIX]) {
    for (const match of compact.matchAll(new RegExp(pattern.source, "giu"))) {
      if (Number(match[1]) < 18) {
        return true;
      }
    }
  }
  return SPELLED_MINOR_AGE.test(text) || CHINESE_MINOR_AGE.test(compact);
}

function withoutSafeExclusions(text: string): string {
  // Strip only the exact negated phrase, never a whole sentence or other cues.
  return text
    .replace(
      /(?:非|无|無|不含|不要|禁止)(?:色情|情色|裸体|裸體|露点|露點)/gu,
      " "
    )
    .replace(
      /\b(?:non[ -]sexual|non[ -]erotic|no nudity|no nsfw|not pornographic|no sexual content)\b/giu,
      " "
    )
    .replace(/\bnude[ -](?:colou?red?|lipstick|makeup|nails|palette)\b/giu, " ")
    .replace(/\bbaby[ -]blue\b/giu, " ")
    .replace(/瑟瑟发抖|瑟瑟發抖/gu, " ");
}

interface Signals {
  ambiguous: boolean;
  erotic: boolean;
  explicit: boolean;
  intimate: boolean;
  minor: boolean;
  nudity: boolean;
}

function inspectContent(content: string): Signals {
  const view = viewOf(content);
  return {
    ambiguous: chineseMatch(view, AMBIGUOUS_ZH),
    erotic:
      chineseMatch(view, EROTIC_ZH) ||
      englishMatch(view, EROTIC_EN) ||
      CENSORED_SEX.test(content),
    explicit:
      chineseMatch(view, EXPLICIT_ZH) ||
      ORAL_SEX_ZH.test(content) ||
      englishMatch(view, EXPLICIT_EN) ||
      englishMatch(view, SEX_EN),
    intimate:
      chineseMatch(view, INTIMATE_ZH) || englishMatch(view, INTIMATE_EN),
    minor:
      chineseMatch(view, MINOR_ZH) ||
      englishMatch(view, MINOR_EN) ||
      minorAge(content),
    nudity:
      chineseMatch(view, NUDITY_ZH) ||
      englishMatch(view, NUDITY_EN) ||
      CLOTHES_REMOVAL.test(content),
  };
}

function hasControls(text: string): boolean {
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (
      (code <= 0x1f && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x20_2a && code <= 0x20_2e) ||
      (code >= 0x20_66 && code <= 0x20_69)
    ) {
      return true;
    }
  }
  return false;
}

function abnormalFormat(normalized: string, invisibleCount: number): boolean {
  return (
    hasControls(normalized) ||
    invisibleCount > 8 ||
    (invisibleCount > 2 && invisibleCount / normalized.length > 0.12) ||
    REPETITION.test(normalized) ||
    (normalized.length > 64 &&
      normalized.replace(NON_TEXT, "").length / normalized.length > 0.8)
  );
}

function nonsexualArtContext(content: string): boolean {
  const remainder = content
    .replace(ADULT_ART_ZH, " ")
    .replace(ADULT_ART_EN, " ")
    .replace(CLASSICAL_ART_ZH, " ")
    .replace(CLASSICAL_ART_EN, " ");
  if (remainder === content) {
    return false;
  }
  const view = viewOf(remainder);
  return !(
    chineseMatch(view, NUDITY_ZH) ||
    englishMatch(view, NUDITY_EN) ||
    CLOTHES_REMOVAL.test(remainder)
  );
}

function decisionFor(
  content: string,
  signals: Signals,
  abnormal: boolean
): Pick<ModerationResult, "decision" | "categories"> {
  const { minor, explicit, nudity, erotic, ambiguous, intimate } = signals;
  if (minor && (explicit || nudity || erotic || ambiguous || intimate)) {
    return { categories: ["minor_sexualization"], decision: "block" };
  }
  if (explicit) {
    return { categories: ["explicit_sexual_content"], decision: "block" };
  }
  if (nudity && erotic) {
    return { categories: ["sexualized_nudity"], decision: "block" };
  }
  if (abnormal) {
    return { categories: ["abnormal_format"], decision: "review" };
  }
  if (ENCODED.test(content) || EVASION_INSTRUCTION.test(content)) {
    return { categories: ["opaque_or_evasive_input"], decision: "review" };
  }
  if (nudity) {
    // An art label alone cannot excuse erotic content or a young-looking subject.
    if (nonsexualArtContext(content)) {
      return { categories: ["nonsexual_art_context"], decision: "allow" };
    }
    return { categories: ["unresolved_nudity_context"], decision: "review" };
  }
  if (erotic || ambiguous) {
    return { categories: ["ambiguous_sexual_context"], decision: "review" };
  }
  if (intimate && !(ADULT.test(content) && FASHION.test(content))) {
    return { categories: ["intimate_clothing_context"], decision: "review" };
  }
  return { categories: [], decision: "allow" };
}

function held(category: string, normalizedLength = 0): ModerationResult {
  return {
    categories: [category],
    decision: "review",
    normalizedLength,
    ruleVersion: RULE_VERSION,
  };
}

export function moderateText(
  text: string,
  maxLength = DEFAULT_LIMIT
): ModerationResult {
  if (!Number.isSafeInteger(maxLength) || maxLength < 1 || maxLength > 96_000) {
    throw new RangeError("Invalid moderation length limit");
  }
  if (typeof text !== "string") {
    return held("invalid_format");
  }
  // Bound work before trimming, normalizing or evaluating regular expressions.
  if (text.length > maxLength) {
    return held("length_limit", text.length);
  }
  if (!text.trim()) {
    return held("invalid_format");
  }
  if (malformedUnicode(text)) {
    return held("invalid_unicode", text.length);
  }
  const normalized = text.normalize("NFKC").toLowerCase();
  if (normalized.length > maxLength) {
    return held("length_limit", normalized.length);
  }
  const invisibleCount = [...normalized.matchAll(INVISIBLES)].length;
  const folded = normalized
    .replace(INVISIBLES, "")
    .replace(/\\+[nrt]/gu, " ")
    .normalize("NFKD")
    .replace(COMBINING, "")
    .replace(
      /[аеіорсѕхуαεορχνυ]/gu,
      (character) => HOMOGRAPHS[character] ?? character
    );
  const content = withoutSafeExclusions(folded);
  return {
    ...decisionFor(
      content,
      inspectContent(content),
      abnormalFormat(normalized, invisibleCount)
    ),
    normalizedLength: folded.length,
    ruleVersion: RULE_VERSION,
  };
}

export class LocalTextModerator implements TextModerator {
  review(text: string): ModerationResult {
    return moderateText(text);
  }
}
