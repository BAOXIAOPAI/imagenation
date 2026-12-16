export interface TagResult {
  text: string;
  warnings: string[];
}

const NUMERIC_WEIGHT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u;
const SCOPE_SEPARATOR = /[;；|]/u;
const TAG_SEPARATOR = /[,，\r\n]/u;
const STRUCTURAL_CHAR = /[()[\]{}"“:]/u;
const HAN = /\p{Script=Han}/u;

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: A single ordered scan preserves quotes, nested brackets, and numeric weight groups.
function splitTags(text: string): {
  tags: string[];
  balanced: boolean;
  scoped: boolean;
} {
  const tags: string[] = [];
  const brackets: string[] = [];
  const closing: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  let start = 0;
  let numericWeight = false;
  let scoped = false;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = undefined;
      }
      continue;
    }
    if (char === '"' || char === "“") {
      quote = char === "“" ? "”" : char;
      continue;
    }
    if (numericWeight && text.startsWith("::", i)) {
      numericWeight = false;
      i += 1;
      continue;
    }
    if (
      !numericWeight &&
      text.startsWith("::", i) &&
      NUMERIC_WEIGHT.test(text.slice(start, i).trim())
    ) {
      numericWeight = true;
      i += 1;
      continue;
    }
    if (closing[char]) {
      brackets.push(closing[char]);
    } else if (")]}".includes(char) && brackets.pop() !== char) {
      return { balanced: false, scoped, tags: [] };
    }
    if (!numericWeight && brackets.length === 0 && SCOPE_SEPARATOR.test(char)) {
      scoped = true;
    }
    if (!numericWeight && brackets.length === 0 && TAG_SEPARATOR.test(char)) {
      tags.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  tags.push(text.slice(start).trim());
  return {
    balanced: !(quote || numericWeight || brackets.length),
    scoped,
    tags: tags.filter(Boolean),
  };
}

const CONFLICTS = [
  ["indoors", "outdoors"],
  ["day", "night"],
  ["looking at viewer", "looking away"],
  ["close-up", "wide shot"],
] as const;

const normalize = (tag: string) =>
  tag.toLowerCase().replace(/_/gu, " ").replace(/\s+/gu, " ");

const isPlain = (tag: string) =>
  !(STRUCTURAL_CHAR.test(tag) || tag.includes("\\"));

export function organizeTags(text: string): TagResult {
  const { tags, balanced, scoped } = splitTags(text);
  if (!balanced) {
    return {
      text: text.trim(),
      warnings: ["标签的括号、引号或权重标记不匹配，已保留原文。"],
    };
  }

  if (scoped) {
    return {
      text: text.trim(),
      warnings: ["检测到可能的角色或场景分组，已保留原文。"],
    };
  }

  const warnings: string[] = [];
  const plain = new Set<string>();
  const result = tags.filter((tag) => {
    // Weighted groups and quoted text remain opaque and keep their order.
    if (!isPlain(tag)) {
      return true;
    }
    const key = normalize(tag);
    if (plain.has(key)) {
      return false;
    }
    plain.add(key);
    return true;
  });
  for (const [a, b] of CONFLICTS) {
    if (plain.has(a) && plain.has(b)) {
      warnings.push(`请确认两个标签是否都需要：${a} / ${b}。`);
    }
  }
  if (HAN.test(result.join(", "))) {
    warnings.push("标签含中文，请确认目标模型能按预期理解。");
  }
  return { text: result.join(", "), warnings };
}
