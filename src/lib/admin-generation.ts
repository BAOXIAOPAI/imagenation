import type { GenerationRow } from "@/lib/generation";
import { toGenerationView } from "@/lib/generation.functions";

export function toAdminGenerationView(row: GenerationRow) {
  const view = toGenerationView(row);
  return {
    ...view,
    imageUrl: view.imageUrl
      ? `/api/admin/images/${encodeURIComponent(row.id)}`
      : null,
    userId: row.userId,
  };
}
