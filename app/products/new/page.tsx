import { findPage, STATUS_LABEL, STATUS_STYLE } from "@/lib/nav";
import ProductRegistrar from "./ProductRegistrar";

export const dynamic = "force-dynamic";

export default function Page() {
  const p = findPage("/products/new")!;
  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight">{p.label}</h1>
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE.live}`}>
            {STATUS_LABEL.live}
          </span>
        </div>
        <p className="mt-1 text-sm text-neutral-500">{p.tagline}</p>
      </div>
      <ProductRegistrar />
    </div>
  );
}
