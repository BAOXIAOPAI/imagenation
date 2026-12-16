export function formatMoment(timestamp: number) {
  return new Intl.DateTimeFormat("zh-CN", {
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Shanghai",
    year: "numeric",
  }).format(timestamp);
}

export const taskStatus = {
  failed: "失败",
  queued: "排队中",
  running: "生成中",
  succeeded: "已完成",
};
