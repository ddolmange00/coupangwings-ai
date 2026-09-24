<script lang="ts">
  import { resolve } from "$app/paths";
  import { setPage } from "$lib/shell/pageMeta.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";

  /**
   * 동업자가 주인 전용 화면(설정·작업 기록)으로 오면 공개 포트 게이트웨이가 여기로 보낸다(303 → /v2/denied).
   * 메뉴에는 설정이 없고, 주소를 직접 쳐도 서버가 403 이다 — 이 화면은 그 사실을 사람 말로 알려 줄 뿐이다.
   */
  setPage("설정", null, "주인 전용");
</script>

<section class="denied">
  <span class="mark" aria-hidden="true"><Icon name="lock" size={24} /></span>
  <h2>설정은 대표님만 볼 수 있습니다</h2>
  <p class="lead">
    API 키 · 연결 · 기준값 · 작업 기록은 주인 계정에서만 열립니다. 주소를 직접 쳐서 들어와도 서버가 막습니다. 바꿔야 할 게
    있으면 대표님께 말해 주십시오.
  </p>
  <div class="actions">
    <Button kind="primary" href={resolve("/")}>오늘로 돌아가기</Button>
  </div>
  <div class="can">
    <p class="can-title">동업자 계정으로 할 수 있는 것</p>
    <p>키워드 검색·추천 · 소싱 조회 · 상세페이지 검수·수정·쿠팡 등록 · 내 상품 수정 · 주문·문의·반품 처리 · 성과·정산 보기 · AI 상담</p>
    <p class="fine">하는 일은 모두 내 이름으로 기록되고, 기록은 대표님만 봅니다.</p>
  </div>
</section>

<style>
  .denied {
    display: flex;
    max-width: 560px;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    margin: var(--sp-3) auto;
  }
  .mark {
    display: inline-flex;
    width: 52px;
    height: 52px;
    align-items: center;
    justify-content: center;
    border-radius: var(--radius-pill);
    box-shadow: inset 0 0 0 2px var(--ink);
  }
  h2 {
    font-size: 24px;
    font-weight: 700;
    line-height: var(--lh-title);
  }
  .lead {
    color: var(--ink-2);
    line-height: 1.65;
  }
  .can {
    display: flex;
    width: 100%;
    flex-direction: column;
    gap: var(--sp-1);
    margin-top: var(--sp-2);
    padding-top: var(--sp-2);
    border-top: var(--line);
    font-size: var(--fs-table);
    line-height: 1.7;
  }
  .can-title {
    font-weight: 600;
  }
  .fine {
    color: var(--ink-3);
    font-size: var(--fs-aux);
  }
</style>
