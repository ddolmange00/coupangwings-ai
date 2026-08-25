import assert from "node:assert/strict";
import test from "node:test";
import {
  generateCsDraft,
  normalizeCsDraftInput,
  parseCsDraft,
  type CsDraftChat,
} from "../lib/csDraft.ts";

test("CS 초안 입력은 문의가 필수이며 길이 경계를 지킨다", () => {
  assert.throws(() => normalizeCsDraftInput({ productName: "상품", inquiryText: "  " }), /문의 내용/);
  assert.throws(
    () => normalizeCsDraftInput({ productName: "상품", inquiryText: "가".repeat(4_001) }),
    /4,000자/,
  );
  assert.deepEqual(normalizeCsDraftInput({ productName: "  무선  청소기 ", inquiryText: " 배송 되나요? " }), {
    productName: "무선 청소기",
    inquiryText: "배송 되나요?",
  });
});

test("CS 초안 파서는 구조가 깨진 응답을 실패로 드러낸다", () => {
  assert.throws(() => parseCsDraft("답변입니다"), /JSON/);
  assert.throws(
    () => parseCsDraft(JSON.stringify({ draft: "답변", needsReview: false })),
    /주의사항/,
  );
});

test("주의사항이 있으면 모델 표시와 무관하게 판매자 검토가 필요하다", () => {
  const parsed = parseCsDraft(
    "```json\n" +
      JSON.stringify({ draft: "확인 후 안내드리겠습니다.", needsReview: false, warnings: ["재고 확인 필요"] }) +
      "\n```",
  );
  assert.equal(parsed.needsReview, true);
  assert.deepEqual(parsed.warnings, ["재고 확인 필요"]);
});

test("생성기는 구매자 이메일 없이 상품명과 문의만 모델에 전달한다", async () => {
  let sent = "";
  const chat: CsDraftChat = async (_system, messages) => {
    sent = messages[0].content;
    return {
      text: JSON.stringify({ draft: "안녕하세요. 확인 후 안내드리겠습니다.", needsReview: true, warnings: [] }),
      provider: "ollama",
      model: "test-model",
    };
  };
  const result = await generateCsDraft({ productName: "상품 A", inquiryText: "언제 오나요?" }, chat);
  assert.match(sent, /상품 A/);
  assert.match(sent, /언제 오나요/);
  assert.doesNotMatch(sent, /email|buyer/i);
  assert.equal(result.provider, "ollama");
  assert.equal(result.needsReview, true);
});
