export const STYLE_PREVIEW_PROMPT =
  "黄昏时分，靠窗坐在安静咖啡馆里的年轻女孩，半身特写。她微微侧头望向窗外，微卷的黑发披在肩上，穿着米白色针织毛衣，手边放着一杯冒着微弱热气的咖啡。室内暖黄灯光照亮她的脸颊和发丝边缘，窗外是泛着蓝调的微雨街景和柔和光斑，光影细腻，氛围宁静。";

export const GENERAL_STYLE = {
  description: "适合复杂构图与含文字画面",
  id: "qwen21",
  label: "通用全能",
} as const;

export const PREVIEW_STYLES = [
  {
    description: "真实光影与胶片质感人像",
    id: "recipe_a",
    label: "自然写实",
  },
  {
    description: "精致游戏立绘与 CG 质感",
    id: "recipe_b",
    label: "半写实厚涂",
  },
  {
    description: "清晰线条与纯正二次元画风",
    id: "anima",
    label: "经典日漫",
  },
  {
    description: "细腻笔触与情绪光影",
    id: "moss",
    label: "氛围插画",
  },
  {
    description: "柔和色调与高颜值二次元",
    id: "mengyi",
    label: "清透动漫 · 梦伊特调",
  },
  {
    description: "明快色彩与精致细节",
    id: "recipe_c",
    label: "现代质感动漫",
  },
] as const;

export const GENERATION_STYLES = [GENERAL_STYLE, ...PREVIEW_STYLES] as const;

const mockStyleIds = new Map([
  ["mock-general", GENERAL_STYLE.id],
  ["mock-realistic", "recipe_a"],
  ["mock-semi-real", "recipe_b"],
  ["mock-anime", "anima"],
  ["mock-illustration", "moss"],
]);

export function generationStyleId(modelId: string) {
  return mockStyleIds.get(modelId) ?? modelId;
}
