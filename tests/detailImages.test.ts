import assert from "node:assert/strict";
import test from "node:test";

import { classifyDetailImages, MAX_DETAIL_IMAGES, pickDetailImages, sharedImages } from "../lib/detailPage.ts";

const HOST = "http://homenvision.openhost.cafe24.com/item/web/upload";

test("🔴 배너·공지·안내는 상세페이지에 싣지 않는다 — 남의 쇼핑몰 홍보물이다", () => {
  // 실측(2026-09-03, 3키워드 12상품 157장): 공급사 상세설명에 이것들이 섞여 있었다.
  const r = classifyDetailImages([
    `${HOST}/common/event_01.jpg`,
    `${HOST}/common/cafe24_notice.jpg`,
    `${HOST}/common/common_down_01.jpg`,
    `${HOST}/spoon_holder_01.png`,
    `${HOST}/spoon_holder_02.gif`,
  ]);
  assert.deepEqual(r.product, [`${HOST}/spoon_holder_01.png`, `${HOST}/spoon_holder_02.gif`]);
  assert.equal(r.dropped.length, 3);
  assert.ok(r.dropped.every((d) => /배너·공지·안내/.test(d.why)), JSON.stringify(r.dropped));
});

test("이미지가 아닌 것은 뺀다", () => {
  const r = classifyDetailImages([`${HOST}/prod_01.jpg`, "https://example.com/track.js", `${HOST}/p.html`]);
  assert.deepEqual(r.product, [`${HOST}/prod_01.jpg`]);
});

test("순번 파일명(01.jpg)은 상품 사진이다 — 규칙이 과하면 안 된다", () => {
  const urls = ["01.jpg", "02.jpg", "05-1gif.gif", "13-11.jpg"].map((n) => `${HOST}/${n}`);
  assert.deepEqual(classifyDetailImages(urls).product, urls);
});

test("🔴 같은 상품이 두 번 들어와도 자기 사진을 공통 배너로 오판하지 않는다", () => {
  // 실측(2026-09-03): "모벵스턴 …"이 수저통·칼꽂이 양쪽 검색에 잡혀 목록에 두 번 들어갔고,
  // 상품번호 없이 세다가 자기 자신과 겹쳐 19장 전부 탈락해 **남은 것이 0장**이었다.
  const mine = [`${HOST}/a1.jpg`, `${HOST}/a2.jpg`];
  const shared = sharedImages([
    { no: "111", urls: mine },
    { no: "111", urls: mine }, // 같은 상품이 두 번
  ]);
  assert.equal(shared.size, 0, "같은 번호는 한 번만 센다");

  const withOther = sharedImages([
    { no: "111", urls: [...mine, `${HOST}/banner_x.jpg`] },
    { no: "222", urls: [`${HOST}/banner_x.jpg`, `${HOST}/b1.jpg`] },
  ]);
  assert.deepEqual([...withOther], [`${HOST}/banner_x.jpg`], "다른 상품과 겹치는 것만 공통이다");
});

test("공통 판정으로 전멸하면 이름 규칙만으로 되살린다 — 이미지 없는 상세페이지는 등록이 안 된다", () => {
  const urls = [`${HOST}/a1.jpg`, `${HOST}/a2.jpg`];
  const r = classifyDetailImages(urls, new Set(urls));
  assert.deepEqual(r.product, urls);
  assert.match(r.dropped[0].why, /전멸해 이름 규칙만으로 되살렸습니다/);
});

test("되살리기도 배너는 안 되살린다 — 진짜 없으면 없는 것이다", () => {
  const urls = [`${HOST}/common/event_01.jpg`, `${HOST}/common/notice_00.jpg`];
  const r = classifyDetailImages(urls, new Set(urls));
  assert.deepEqual(r.product, []);
});

test("장수 상한을 넘으면 자르되 잘랐다고 남긴다 — 조용히 버리지 않는다", () => {
  const urls = Array.from({ length: 20 }, (_, i) => `${HOST}/p${i}.jpg`);
  const r = classifyDetailImages(urls);
  assert.equal(r.product.length, MAX_DETAIL_IMAGES);
  assert.equal(r.dropped.length, 20 - MAX_DETAIL_IMAGES);
  assert.ok(r.dropped.every((d) => /넘어 뺐습니다/.test(d.why)));
});

test("같은 URL 이 두 번 나오면 한 번만 싣는다", () => {
  const u = `${HOST}/p1.jpg`;
  assert.deepEqual(classifyDetailImages([u, u, u]).product, [u]);
});
