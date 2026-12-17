export const STYLE_PREVIEW_SCENES = [
  {
    enPrompt:
      "1girl, solo, upper body, looking back at viewer, standing outside a warm-lit convenience store window on a rainy Tokyo street at night, holding a clear transparent umbrella with raindrops, damp long black hair, dark blue trench coat over white shirt, wet reflective asphalt road and glowing neon signs bokeh in background, warm orange and cool blue lighting contrast, masterpiece, anime illustration",
    id: "01",
    label: "雨夜霓虹",
    prompt:
      "雨后的东京街头夜晚，站在便利店暖光橱窗前的年轻少女，半身中景。她手里撑着一把透明雨伞，微湿的长发垂在肩头，身穿深蓝色风衣与白色衬衫，侧身回眸看向镜头。背景是湿漉漉反光的柏油路和朦胧的霓虹灯牌，冷蓝雨夜与暖橙灯光交错在她的脸庞和雨伞水珠上，细节清晰，电影感构图。",
  },
  {
    enPrompt:
      "1girl, solo, upper body, standing by the railing of a seaside train station platform on a bright summer afternoon, sea breeze blowing her long black hair and light blue and white sailor-style summer dress, gently holding her straw hat while gazing out at the sparkling ocean, bright blue sky with fluffy cumulus clouds above, silhouette of a vintage train in the distance, crisp sunlight, airy atmosphere, clean vivid colors, masterpiece, anime illustration",
    id: "02",
    label: "夏日海边",
    prompt:
      "晴朗盛夏的午后，站在海边小站月台栏杆旁的年轻女孩，半身视角。海风吹起她的黑色长发和浅蓝白色水手风连衣裙衣角，她轻扶着草帽望向远方闪闪发光的海面。头顶是明亮的蓝天与蓬松积云，远处有驶过的复古列车轮廓，阳光清透，空气感强，色彩明快干净。",
  },
  {
    enPrompt:
      "1girl, solo, upper body close-up, leaning against tall wooden bookshelves in a quiet antique bookstore corner, reading a hardcover art book, wearing thin-rimmed glasses and a dark green knit cardigan, afternoon sunlight slanting through the window illuminating stray strands of hair with golden Tyndall light beams and floating dust motes, blurred stacked old books and warm desk lamp in background, peaceful soft mood, fine textures, masterpiece, anime illustration",
    id: "03",
    label: "旧书店",
    prompt:
      "午后阳光斜射进古老木质书店的角落，靠在满墙书架旁翻看精装画册的年轻女孩，半身特写。她戴着细框眼镜，穿着深绿色针织开衫，几缕碎发被金色的丁达尔光线照亮，空气中漂浮着细微尘埃。背景是层叠虚化的旧书与暖色台灯，画面柔和安静，材质细腻。",
  },
  {
    enPrompt:
      "1girl, solo, upper body, standing among hanging vines and white climbing roses inside a misty glasshouse conservatory in the early morning, wearing a light cream-white lace dress, gently holding a freshly cut bouquet of flowers, looking warmly at viewer, soft morning sunlight filtering through the glass roof onto petals, dewdrops on leaves and her hair, shallow depth of field, layered depth, elegant luminous atmosphere, masterpiece, anime illustration",
    id: "04",
    label: "花房玻璃屋",
    prompt:
      "清晨薄雾中的玻璃温室花房，站在垂落藤蔓与白色蔷薇之间的年轻少女，半身中景。她身穿轻盈的米白色蕾丝长裙，手中轻捧一束刚剪下的鲜花，神情温柔地望向镜头。柔和的晨光透过玻璃屋顶洒在花瓣、叶片露珠和她的发丝上，浅景深，层次丰富，画面优雅通透。",
  },
] as const;

export const STYLE_PREVIEW_PROMPT = STYLE_PREVIEW_SCENES[0].prompt;

export const GENERAL_STYLE = {
  description: "通用全能 · 支持文生图与改图",
  id: "qwen21",
  label: "通用全能",
  supportsEdit: true,
} as const;

export const PREVIEW_STYLES = [
  GENERAL_STYLE,
  {
    description: "真实光影与胶片质感人像",
    id: "recipe_a",
    label: "自然写实",
  },
  {
    description: "精致立绘与厚涂 CG 质感",
    id: "recipe_b",
    label: "半写实厚涂",
  },
  {
    description: "清晰线条与纯正二次元画风 · 建议使用英文提示词",
    id: "anima",
    label: "经典日漫",
    preferEnglish: true,
  },
  {
    description: "细腻笔触与情绪光影",
    id: "moss",
    label: "氛围插画",
  },
  {
    description: "柔和色调与清透二次元 · 建议使用英文提示词",
    id: "mengyi",
    label: "清透动漫",
    preferEnglish: true,
  },
  {
    description: "明快色彩与精致细节",
    id: "recipe_c",
    label: "现代动漫",
  },
] as const;

export const EDIT_ONLY_STYLES = [
  {
    description: "多图参考编辑 · 需上传参考图（最多 16 张）",
    editOnly: true,
    id: "h3img",
    label: "智能改图",
  },
] as const;

export const GENERATION_STYLES = [
  ...PREVIEW_STYLES,
  ...EDIT_ONLY_STYLES,
] as const;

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

export function prefersEnglishPrompt(modelId: string | undefined) {
  if (!modelId) {
    return false;
  }
  const canonicalId = generationStyleId(modelId);
  const style = GENERATION_STYLES.find(({ id }) => id === canonicalId);
  return Boolean(style && "preferEnglish" in style && style.preferEnglish);
}
