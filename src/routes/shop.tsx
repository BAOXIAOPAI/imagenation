import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowUpRight, ShoppingBag } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { getPublicShop } from "@/lib/shop.functions";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/shop")({
  component: ShopPage,
  head: () => ({ meta: [{ title: "积分商城 · Imagenation" }] }),
  loader: () => getPublicShop(),
});

function PurchaseLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      className={cn(buttonVariants(), "rounded-full")}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {label}
      <ArrowUpRight aria-hidden="true" />
    </a>
  );
}

function ShopPage() {
  const { packs, shopUrl } = Route.useLoaderData();
  const hasPurchaseLinks =
    Boolean(shopUrl) || packs.some((pack) => pack.purchaseUrl);
  return (
    <main className="mx-auto max-w-5xl px-5 pt-14 pb-24 sm:px-8">
      <h1 className="flex items-center gap-3 font-heading font-medium text-4xl tracking-[-0.05em]">
        <ShoppingBag aria-hidden="true" />
        积分商城
      </h1>
      <p className="mt-3 text-sm text-muted-foreground">
        仅展示当前已上架套餐。购买后请使用店铺提供的卡密兑换积分或 MCP
        通行时长。
      </p>
      <section
        aria-label="积分套餐"
        className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        {packs.map((pack) => (
          <article className="rounded-3xl border p-5" key={pack.id}>
            <h2 className="font-heading text-xl font-medium">{pack.name}</h2>
            {pack.credits > 0 ? (
              <p className="mt-3 text-lg">{pack.credits} 积分</p>
            ) : null}
            {pack.mcpPassHours > 0 ? (
              <>
                <p className="mt-3 text-lg">
                  MCP 通行 {pack.mcpPassHours} 小时
                </p>
                <p className="mt-2 text-muted-foreground text-sm">
                  有效期内解除 MCP 每日 50 次数量限制，但生成仍正常扣积分。
                  {pack.credits === 0
                    ? "此套餐不含积分，请另备足够积分。"
                    : null}
                </p>
              </>
            ) : null}
            <p className="mt-2 text-muted-foreground text-sm">
              展示价格：{pack.displayPrice}
            </p>
            <div className="mt-4">
              {pack.purchaseUrl || shopUrl ? (
                <PurchaseLink
                  href={pack.purchaseUrl || shopUrl}
                  label={pack.purchaseUrl ? "前往购买" : "前往店铺购买"}
                />
              ) : (
                <p className="text-muted-foreground text-sm">
                  暂未配置购买链接
                </p>
              )}
            </div>
          </article>
        ))}
        {packs.length ? null : (
          <p className="text-sm text-muted-foreground">
            暂时没有已上架套餐，请稍后再来。
          </p>
        )}
      </section>
      <section
        aria-label="购买与兑换"
        className="mt-8 space-y-4 rounded-3xl border p-5 sm:p-6"
      >
        {hasPurchaseLinks ? (
          <>
            <h2 className="font-heading font-medium text-2xl">购买与兑换</h2>
            <p className="text-sm text-muted-foreground">
              购买与发卡由外部店铺完成，实际价格与库存以店铺为准。购买后请使用店铺提供的卡密兑换套餐权益。
            </p>
            {shopUrl && packs.length === 0 ? (
              <PurchaseLink href={shopUrl} label="前往店铺购买" />
            ) : null}
          </>
        ) : (
          <>
            <h2 className="font-heading font-medium text-2xl">店铺筹备中</h2>
            <p className="text-sm text-muted-foreground">
              16688
              等外部店铺正在配置，暂未开放在线购买。已有卡密仍可正常兑换，也可通过每日签到获取积分。
            </p>
          </>
        )}
        <p className="text-sm text-muted-foreground">
          MCP 通行时长从兑换时开始；若尚未到期，则从原到期时间继续累加；
          已到期则从本次兑换时间重新计算。通行仅解除每日数量限制，不免积分，仍受并发与调用频率限制。
        </p>
        <div>
          <Link
            className={cn(
              buttonVariants({ variant: "outline" }),
              "rounded-full"
            )}
            hash="redeem"
            to="/credits"
          >
            已有卡密？前往兑换
          </Link>
        </div>
      </section>
    </main>
  );
}
