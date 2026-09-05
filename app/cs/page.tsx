import {
  fetchInquiries,
  fetchReturns,
  unwrap,
  type Inquiry,
  type ReturnRequest,
} from "@/lib/coupangOps";
import { cachedCall } from "@/lib/coupangCache";
import { PageHead, Stat, Card, Table, LoadState, Note } from "@/app/Panels";
import CacheStamp from "@/app/CacheStamp";
import CsDraftRow from "./CsDraftRow";
import ReturnActions from "./ReturnActions";

export const dynamic = "force-dynamic";

export default async function CS() {
  // 캐시 경유(scope='cs')
  const [inqRaw, retRes] = await Promise.all([
    cachedCall("cs:inquiries:NOANSWER", () => fetchInquiries("NOANSWER")).then((r) => r.data),
    cachedCall("cs:returns:7", () => fetchReturns()).then((r) => r.data),
  ]);

  // 문의는 {data:{content:[...]}} 구조라 별도로 푼다
  const inquiries: Inquiry[] = inqRaw.ok ? (inqRaw.data.data?.content ?? []) : [];
  const inqError = inqRaw.ok ? undefined : `${inqRaw.status ?? "-"} ${inqRaw.reason}`;
  const returns = unwrap<ReturnRequest>(retRes);

  const pending = returns.rows.filter((r) => r.receiptStatus !== "RETURNS_COMPLETED");

  return (
    <div className="space-y-6">
      <PageHead
        title="문의·반품"
        tagline="24시간 답변 점수를 대신 지킨다"
        right={<CacheStamp scope="cs" />}
      />

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="미답변 문의"
          value={inqError ? "—" : inquiries.length}
          sub="24시간 내 답변 = 판매자 점수 항목"
          tone={inquiries.length > 0 ? "danger" : "good"}
        />
        <Stat
          label="반품·취소 요청"
          value={returns.error ? "—" : returns.rows.length}
          sub="최근 7일"
          tone={pending.length > 0 ? "warn" : "plain"}
        />
        <Stat label="처리 대기" value={returns.error ? "—" : pending.length} />
      </section>

      <Card title="미답변 문의">
        <LoadState
          error={inqError}
          empty={inquiries.length === 0}
          emptyHint="미답변 문의가 없습니다. 문의가 들어오면 AI 답변 초안과 함께 여기에 표시됩니다."
        />
        {inquiries.length > 0 && (
          <Table head={["문의일시", "상품", "내용", ""]}>
            {inquiries.map((q) => (
              <tr key={q.inquiryId}>
                <td className="px-4 py-2.5 text-xs whitespace-nowrap text-neutral-500">
                  {q.inquiryAt?.replace("T", " ").slice(0, 16)}
                </td>
                <td className="max-w-48 truncate px-4 py-2.5 text-xs">
                  {q.sellerProductName ?? "—"}
                </td>
                <td className="px-4 py-2.5">{q.content}</td>
                <td className="px-4 py-2.5 text-right">
                  <CsDraftRow
                    inquiryId={q.inquiryId ?? null}
                    productName={q.sellerProductName ?? ""}
                    inquiryText={q.content ?? ""}
                  />
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title="반품·취소 요청">
        <LoadState
          error={returns.error}
          empty={returns.rows.length === 0}
          emptyHint="최근 7일 내 반품·취소 요청이 없습니다."
        />
        {returns.rows.length > 0 && (
          <Table head={["접수번호", "접수일", "유형", "요청자", "사유", "상태", "처리"]}>
            {returns.rows.map((r) => (
              <tr key={r.receiptId}>
                <td className="px-4 py-2.5 font-mono text-xs">{r.receiptId}</td>
                <td className="px-4 py-2.5 text-xs text-neutral-500">
                  {r.createdAt?.replace("T", " ").slice(0, 16)}
                </td>
                <td className="px-4 py-2.5 text-xs">{r.receiptType ?? "—"}</td>
                <td className="px-4 py-2.5">{r.requesterName ?? "—"}</td>
                <td className="max-w-48 truncate px-4 py-2.5 text-xs">
                  {r.cancelReasonCategory1 ?? r.reasonCode ?? "—"}
                </td>
                <td className="px-4 py-2.5 text-xs">{r.receiptStatus ?? "—"}</td>
                <td className="px-4 py-2.5">
                  <ReturnActions
                    receiptId={r.receiptId ?? null}
                    receiptStatus={r.receiptStatus ?? null}
                    count={(r.returnItems ?? []).reduce((n, it) => n + (it.purchaseCount ?? 0), 0) || 1}
                  />
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <section className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm dark:border-neutral-700">
        <h2 className="font-semibold">사람이 누르는 것만 나갑니다</h2>
        <ul className="mt-2 space-y-1 text-neutral-600 dark:text-neutral-400">
          <li>· 문의 답변: AI 초안을 고쳐 [쿠팡에 전송] — 한 문의에 1회, 되돌릴 수 없습니다(공식 명세)</li>
          <li>· 반품: 반품접수 → [입고 확인] → 입고완료 → [승인(환불)] — 승인은 환불 실행이라 확인 창을 거칩니다</li>
          <li>· 반복 유형 자동 승격·반품 규칙 엔진은 실표본(문의·반품 0건)이 쌓인 뒤에 넣습니다 — 지금 넣으면 근거 없는 자동 환불입니다</li>
        </ul>
        <p className="mt-2 text-xs text-neutral-500">
          전송·승인은 전부 <code className="font-mono text-xs">data/approvals.log</code> 에 전/후 기록이 남습니다. 실호출은 미검증(문의·반품 0건)입니다.
        </p>
      </section>

      <Note>
        고객문의 조회는 기간이 <b>7일을 넘으면 400</b> 이 납니다(경계 포함). 반품 조회는 발주서와 달리{" "}
        <code className="font-mono">yyyy-MM-ddTHH:mm</code> — 타임존 없이 보내야 합니다. 둘 다 실측으로
        확인해 흡수했습니다.
      </Note>
    </div>
  );
}
