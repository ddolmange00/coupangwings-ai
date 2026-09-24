<script lang="ts">
  import type { SettlementRes, TaxRes } from "$lib/api/contract/results";
  import { pct, won } from "./labels";

  /**
   * S12 정산·부가세 — 쿠팡 정산 조회 뷰(서버 캐시 1회, 화면은 보여 주기만).
   * 🔴 비율 옆에 분모 · 정산 일부 월 실패는 따로 적는다 · 부가세는 30일 상한을 적고 "그대로 신고 금지"를 붙인다.
   */
  type SettlementOk = Extract<SettlementRes, { ok: true }>;
  type TaxOk = Extract<TaxRes, { ok: true }>;
  let { settlement = null, tax = null }: { settlement?: SettlementOk | null; tax?: TaxOk | null } = $props();
  const n = (v: number) => v.toLocaleString("ko-KR");
  const ymd = (v: string | null) => v?.slice(0, 10) ?? "—";
</script>

{#if settlement}
  {@const s = settlement}
  <section class="totals" aria-label="최근 30일 매출·수수료">
    {#if s.last30}
      {@const l = s.last30}
      <div class="stat key"><span class="lab">30일 매출</span><b class="val num">{won(l.sales)}</b><span class="sub">매출 인식 {n(l.rows)}행</span></div>
      <div class="stat"><span class="lab">판매수수료</span><b class="num">{won(l.fee)}</b><span class="sub">수수료 부가세 {won(l.feeVat)}</span></div>
      <div class="stat"><span class="lab">정산 예정</span><b class="num">{won(l.settlement)}</b><span class="sub">매출 − 수수료 − 기타 공제</span></div>
      <div class="stat">
        <span class="lab">실효 수수료율</span>
        <b class="num">{pct(l.feeRate)}</b>
        <span class="sub">(수수료 {n(Math.round(l.fee + l.feeVat))} ÷ 매출 {n(Math.round(l.sales))})</span>
      </div>
    {:else}
      <p class="msg danger">최근 30일 매출을 읽지 못했습니다 — {s.last30Reason ?? "사유 모름"}</p>
    {/if}
  </section>

  <section class="card">
    <header class="chead">
      <h3>지급 예정 · 최근 3개월</h3>
      <span class="sub">쿠팡 지급 내역 원문 — 지급일 최신 순</span>
    </header>
    {#if s.payouts.partial}<p class="msg warn inset">일부 월을 읽지 못했습니다 — {s.payouts.partial}</p>{/if}
    {#if s.payouts.reason}
      <p class="msg danger inset">지급 내역을 읽지 못했습니다 — {s.payouts.reason}</p>
    {:else if s.payouts.rows.length === 0}
      <p class="sub pad">최근 3개월 지급 내역이 없습니다 — 첫 매출이 인식되면 다음 정산 주기에 생깁니다.</p>
    {:else}
      <div class="scroll">
        <table>
          <thead><tr><th class="l">매출 인식월</th><th class="l">정산일</th><th class="l">지급일</th><th class="l">유형</th><th>판매액</th><th>수수료</th><th>지급액</th><th class="l">상태</th></tr></thead>
          <tbody>
            {#each s.payouts.rows as p, i (i)}
              <tr>
                <td class="l">{p.month ?? "—"}</td>
                <td class="l">{ymd(p.settlementDate)}</td>
                <td class="l">{ymd(p.paymentDate)}</td>
                <td class="l">{p.type ?? "—"}</td>
                <td class="num">{won(p.sale)}</td>
                <td class="num">{won(p.fee)}</td>
                <td class="num"><b>{won(p.amount)}</b></td>
                <td class="l"><span class="st" class:due={p.status === "지급 예정"}>{p.status}</span></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
  <p class="sub">상품별 실마진은 판매 기록 탭의 "상품" 묶음에 있습니다(같은 산식을 두 번 두지 않습니다).</p>
{/if}

{#if tax}
  {@const t = tax}
  <p class="range">
    {t.rangeLabel}
    {#if t.truncated}<span class="msg warn tight">쿠팡 정산 조회 상한(31일) 때문에 분기 시작부터가 아니라 <b>최근 30일만</b> 들어 있습니다 · 조회 끝은 어제</span>{/if}
  </p>
  {#if t.reason}
    <p class="msg danger">매출을 읽지 못했습니다 — {t.reason}</p>
  {:else}
    <section class="totals" aria-label="부가세 집계">
      <div class="stat key"><span class="lab">매출 부가세</span><b class="val num">{won(t.salesVat)}</b><span class="sub">과세 매출 {won(t.totalSales)} ÷ 11</span></div>
      <div class="stat"><span class="lab">과세 매출</span><b class="num">{won(t.totalSales)}</b><span class="sub">공급대가(부가세 포함)</span></div>
      <div class="stat"><span class="lab">매입세액(수수료)</span><b class="num">{won(t.inputVat)}</b><span class="sub">쿠팡 수수료 세금계산서</span></div>
      <div class="stat"><span class="lab">차감 후</span><b class="num">{won(t.salesVat - t.inputVat)}</b><span class="sub">매출 부가세 − 매입세액</span></div>
    </section>
    <section class="card">
      <header class="chead"><h3>분기별</h3><span class="sub">{t.from} ~ {t.to}</span></header>
      {#if t.quarters.length === 0}
        <p class="sub pad">집계할 매출이 없습니다 — 판매가 시작되면 분기별 신고 자료가 쌓입니다.</p>
      {:else}
        <div class="scroll">
          <table>
            <thead><tr><th class="l">분기</th><th>건수</th><th>과세 매출</th><th>판매수수료</th><th>수수료 부가세</th></tr></thead>
            <tbody>
              {#each t.quarters as r (r.quarter)}
                <tr><td class="l">{r.quarter}</td><td class="num">{n(r.rows)}</td><td class="num">{won(r.sales)}</td><td class="num">{won(r.fee)}</td><td class="num">{won(r.feeVat)}</td></tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  {/if}
  <section class="caution" aria-label="신고 주의">
    <h3>이 숫자를 그대로 신고하지 마십시오</h3>
    <ul>
      <li>쿠팡 매출만 집계했습니다 — 다른 채널 매출은 없습니다.</li>
      <li>매입세액은 쿠팡 수수료분만입니다 — 상품 매입·광고비 등은 별도입니다.</li>
      <li>세금계산서는 셀러가 끊는 것이 아니라 쿠팡에서 받는 문서입니다.</li>
      <li>최종 신고는 세무사 확인을 거치십시오. 이 화면은 자료 정리 도구입니다.</li>
    </ul>
  </section>
{/if}

<style>
  .sub {
    margin: 0;
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 400;
  }
  .msg {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .msg.warn {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .msg.danger {
    background: var(--danger-tint);
    color: var(--danger);
  }
  .msg.inset {
    margin: 8px 16px 0;
  }
  .msg.tight {
    display: inline-block;
    margin-top: 4px;
    padding: 4px 8px;
  }
  .range {
    margin: 0;
    color: var(--ink-2);
    font-size: 13px;
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-top: var(--line);
    border-bottom: var(--line);
  }
  .totals > .msg {
    grid-column: 1 / -1;
    margin: 12px 0;
  }
  .stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 12px 12px 12px 0;
    min-width: 0;
  }
  .stat + .stat {
    padding-left: 12px;
    border-left: var(--line);
  }
  .lab {
    color: var(--ink-2);
    font-size: var(--fs-aux);
  }
  .stat b {
    font-size: 15px;
  }
  .stat.key .val {
    font-size: 22px;
    font-weight: 700;
  }
  .card {
    border: var(--line);
    border-radius: var(--radius-md);
    background: var(--surface);
  }
  .chead {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px var(--sp-1);
    padding: 12px 16px 0;
  }
  h3 {
    margin: 0;
    font-size: var(--fs-section);
    line-height: var(--lh-section);
  }
  .pad {
    padding: 16px;
  }
  .scroll {
    overflow-x: auto;
    padding-bottom: 4px;
  }
  table {
    width: 100%;
    min-width: 640px;
    border-collapse: collapse;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    padding: 8px 12px 8px 0;
    text-align: right;
    white-space: nowrap;
  }
  th:first-child,
  td:first-child {
    padding-left: 16px;
  }
  th {
    color: var(--ink-3);
    font-size: var(--fs-aux);
    font-weight: 500;
  }
  tbody tr {
    border-top: var(--line);
  }
  tbody tr:hover {
    background: var(--hover);
  }
  .l {
    text-align: left;
  }
  .st {
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--ok-tint);
    color: var(--ok);
    font-size: var(--fs-aux);
    font-weight: 600;
  }
  .st.due {
    background: var(--warn-tint);
    color: var(--warn);
  }
  .caution {
    padding: 12px 16px;
    border-radius: var(--radius-md);
    background: var(--warn-tint);
    color: var(--warn);
    font-size: 13px;
  }
  .caution ul {
    margin: 6px 0 0;
    padding-left: 18px;
  }
  @media (max-width: 767.98px) {
    .totals {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .stat:nth-child(odd) {
      padding-left: 0;
      border-left: 0;
    }
    .stat:nth-child(n + 3) {
      border-top: var(--line);
    }
  }
</style>
