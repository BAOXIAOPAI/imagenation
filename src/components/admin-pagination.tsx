import { Button } from "@/components/ui/button";

export function AdminPagination({
  page,
  hasMore,
  onPage,
}: {
  page: number;
  hasMore: boolean;
  onPage: (page: number) => void;
}) {
  return (
    <nav
      aria-label="列表分页"
      className="mt-5 flex flex-wrap items-center justify-between gap-3"
    >
      <span className="text-sm text-muted-foreground">第 {page} 页</span>
      <div className="flex gap-2">
        <Button
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          size="sm"
          type="button"
          variant="outline"
        >
          上一页
        </Button>
        <Button
          disabled={!hasMore}
          onClick={() => onPage(page + 1)}
          size="sm"
          type="button"
          variant="outline"
        >
          下一页
        </Button>
      </div>
    </nav>
  );
}
