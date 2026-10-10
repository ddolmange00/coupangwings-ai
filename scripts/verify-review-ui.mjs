/** Browser QA against a fresh, local `vite dev --mode mock` server only.
 * Prerequisites: mock server on 127.0.0.1:5181, owned Chrome CDP on 19340.
 * Uses in-memory fixtures, never sends a final registration request.
 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const origin = 'http://127.0.0.1:5181';
const draftId = 'supply:5001@2026-09-21';
const draftUrl = `${origin}/v2/review/${encodeURIComponent(draftId)}`;
const out = fileURLToPath(new URL('../docs/algorithm-audit/review-ui/', import.meta.url));
await mkdir(out, { recursive: true });
const target = (await (await fetch('http://127.0.0.1:19340/json/list')).json()).find(x => x.type === 'page');
assert(target, 'Expected an owned Chrome page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const pending = new Map();
const exceptions = [], requests = [], badResponses = [], checks = [], previewDigests = new Set();
const responseTasks = new Set();
const previewRequests = new Set();
ws.onmessage = event => {
  const message = JSON.parse(event.data);
  if (message.id) {
    const resolve = pending.get(message.id);
    pending.delete(message.id);
    resolve?.(message);
  } else if (message.method === 'Runtime.exceptionThrown') {
    exceptions.push(message.params.exceptionDetails);
  } else if (message.method === 'Network.requestWillBeSent') {
    const r = message.params.request;
    requests.push({ url: r.url, method: r.method });
  } else if (message.method === 'Network.responseReceived') {
    const r = message.params.response;
    if (r.status >= 400) badResponses.push({ url: r.url, status: r.status });
    if (r.url === `${origin}/api/v2/register/preview`) {
      previewRequests.add(message.params.requestId);
    }
  } else if (message.method === 'Network.loadingFinished' && previewRequests.delete(message.params.requestId)) {
    let task;
    task = cdp('Network.getResponseBody', { requestId: message.params.requestId }).then(body => {
      const value = JSON.parse(body.body);
      if (value.ok && value.preview?.htmlDigest) previewDigests.add(value.preview.htmlDigest);
    }).catch(error => badResponses.push({ previewBodyError: error.message })).finally(() => responseTasks.delete(task));
    responseTasks.add(task);
  }
};
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, message => message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result));
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(expression, description) {
  const end = Date.now() + 12_000;
  while (Date.now() < end) {
    if (await evaluate(expression)) return;
    await pause(100);
  }
  throw new Error(`Timed out: ${description}`);
}
async function click(expression) {
  await evaluate(`(${expression})?.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})`);
  // Inline confirmation has a 200ms slide transition; click its settled geometry.
  await pause(250);
  const rect = await evaluate(`(() => { const el = ${expression}; if (!el || el.disabled) return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  assert(rect, `Clickable control missing: ${expression}`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...rect });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...rect });
}
const button = text => `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(text)})`;
const summary = text => `[...document.querySelectorAll('summary')].find(el => el.textContent.includes(${JSON.stringify(text)}))`;
const frameText = `new DOMParser().parseFromString(document.querySelector('iframe').srcdoc,'text/html').body.textContent`;
const compositionText = `(() => { const doc=new DOMParser().parseFromString(document.querySelector('iframe').srcdoc,'text/html');const heading=[...doc.querySelectorAll('h2,h3')].find(el=>el.textContent.includes('판매 구성'));return heading?.parentElement.textContent ?? ''; })()`;
const readDraft = () => evaluate(`fetch('/api/v2/drafts/${encodeURIComponent(draftId)}').then(r=>r.json())`);
async function record(name, expression) {
  assert(await evaluate(expression), name);
  checks.push(name);
}
async function screenshot(name) {
  const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(`${out}/${name}.png`, Buffer.from(r.data, 'base64'));
}
async function layout(width, name) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height: 1080, deviceScaleFactor: 1, mobile: false });
  await evaluate('window.scrollTo(0,0)');
  await pause(180);
  const data = await evaluate(`({width:innerWidth,scroll:document.documentElement.scrollWidth,body:document.body.scrollWidth})`);
  if (data.scroll > width + 1 || data.body > width + 1) {
    const overflow = await evaluate(`[...document.body.querySelectorAll('*')].filter(el=>!el.closest('details:not([open])')&&!el.closest('.scroll')).map(el=>({tag:el.tagName,cl:typeof el.className==='string'?el.className:'',r:el.getBoundingClientRect().right,text:el.textContent.slice(0,65)})).filter(el=>el.r>innerWidth+1)`);
    console.error(JSON.stringify({ name, overflow }, null, 2));
  }
  assert(data.scroll <= width + 1 && data.body <= width + 1, `Body overflow: ${JSON.stringify(data)}`);
  checks.push(`${name}: ${width}px body has no horizontal overflow`);
  await screenshot(name);
}

try {
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Network.enable');
  await cdp('Network.setCookie', { name: 'kaibra_worker', value: encodeURIComponent('검증용'), url: origin });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: draftUrl });
  await until(`document.querySelector('.edit textarea') && document.querySelector('iframe')`, 'initial mock review');
  // Refuse to write unless this is the known in-memory fixture with mock-only markers.
  const fixture = await readDraft();
  assert.equal(fixture.draft.id, draftId);
  assert.equal(fixture.draft.status, 'ai_reviewed', 'Start a fresh mock server for this verification');
  const prepare = await evaluate(`fetch('/api/v2/register/prepare?draftId=${encodeURIComponent(draftId)}').then(r=>r.json())`);
  assert(prepare.prepare?.titleCheck?.supplier.startsWith('[도매라인]최저가* '), 'Not the mock fixture');
  checks.push('Local mock identity verified before writes');
  await record('Editor precedes sourcing evidence', `Boolean(document.querySelector('.edit').compareDocumentPosition(${summary('소싱·가격 근거')}) & Node.DOCUMENT_POSITION_FOLLOWING)`);
  await record('AI warning is visible outside collapsed details', `!!document.querySelector('.lv-warn') && !document.querySelector('.lv-warn').closest('details')`);
  await record('Evidence, tags and history start collapsed', `[...document.querySelectorAll('details.fold')].every(el=>!el.open)`);
  await evaluate(`${summary('소싱·가격 근거')}.focus()`);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r', windowsVirtualKeyCode: 13 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await record('Evidence expands with keyboard', `${summary('소싱·가격 근거')}.parentElement.open`);
  await click(summary('소싱·가격 근거'));
  await layout(1440, 'editor-desktop');
  await layout(390, 'editor-mobile');
  await layout(320, 'editor-narrow');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false });

  const sentence = `브라우저 검증용 — 선택 구성과 상세 본문을 확인한 요가매트 · ${Date.now()}`;
  await evaluate(`(() => {const el=document.querySelector('.edit textarea');el.value=${JSON.stringify(sentence)};el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(`${frameText}.includes(${JSON.stringify(sentence)})`, 'unsaved edit preview');
  assert.notEqual((await readDraft()).edit.summary, sentence);
  checks.push('Unsaved edit updates preview without changing stored fixture');
  await click(button('편집 저장'));
  await until(`document.querySelector('.edit textarea')?.value === ${JSON.stringify(sentence)} && ${button('편집 저장')}?.disabled`, 'edit saved');
  assert.equal((await readDraft()).edit.summary, sentence);
  checks.push('Save persists edited summary');

  await click(button('초안 삭제'));
  await until(`!!${button('휴지통으로 이동')}`, 'trash confirmation');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(`document.activeElement?.textContent.trim() === '초안 삭제'`, 'cancel restores focus');
  assert.equal((await readDraft()).draft.status, 'ai_reviewed');
  checks.push('Trash confirmation cancels with Escape and restores focus');
  await click(button('초안 삭제'));
  await until(`!!${button('휴지통으로 이동')}`, 'trash confirmation reopened');
  await click(button('휴지통으로 이동'));
  await until(`!!${button('초안 복원')}`, 'draft moved to trash');
  assert.equal((await readDraft()).draft.status, 'trashed');
  await record('Trashed draft hides editing and approval', `!document.querySelector('.edit') && !${button('승인')}`);
  await click(button('초안 복원'));
  await until(`!!${button('승인')}`, 'draft restored');
  const restored = await readDraft();
  assert(['draft', 'ai_reviewed'].includes(restored.draft.status));
  assert.equal(restored.edit.summary, sentence);
  checks.push('Restore preserves edited content and requires approval again');

  await click(button('승인'));
  await until(`document.body.innerText.includes('승인됨') || location.href !== ${JSON.stringify(draftUrl)}`, 'approval transition');
  await cdp('Page.navigate', { url: draftUrl });
  await until(`!!${button('등록 정보 불러오기')}`, 'approved registration panel');
  assert.equal((await readDraft()).draft.status, 'approved');
  checks.push('Browser approval opens registration stage');
  await record('Approved content editor starts collapsed', `!${summary('내용 편집')}.parentElement.open`);
  await click(button('등록 정보 불러오기'));
  await until(`document.querySelectorAll('.reg table input[type=checkbox]').length === 6 && document.querySelector('.pv-head').innerText.includes('현재 등록 입력 반영')`, 'registration preparation and preview');
  await record('Shipping explanation follows free customer shipping', `document.querySelector('.reg').innerText.includes('판매자 배송원가') && !document.querySelector('.reg').innerText.includes('이익은 1개 이익') && !document.querySelector('.reg').innerText.includes('구매자 부담')`);
  await click(button('전부 해제'));
  await until(`document.querySelector('.gate').innerText.includes('옵션을 1개 이상') || document.querySelector('.gate').innerText.includes('선택한 옵션이 없습니다') || document.querySelector('.gate').innerText.includes('고른 옵션이 없습니다')`, 'empty option selection gate');
  checks.push('Empty option selection is blocked');
  await click(`document.querySelector('input[aria-label="블루 포함"]')`);
  await click(`document.querySelector('input[aria-label="화이트 포함"]')`);
  await click(`[...document.querySelectorAll('.reg fieldset.checks label.check')].find(el=>el.textContent.trim()==='3개').querySelector('input')`);
  await until(`${compositionText}.includes('블루') && ${compositionText}.includes('화이트') && ${compositionText}.includes('3개') && document.querySelector('.pv-head').innerText.includes('현재 등록 입력 반영')`, 'selected options and bundle preview');
  const composition = await evaluate(compositionText);
  assert(composition?.includes('블루') && composition.includes('화이트') && composition.includes('3개'), `Missing selected composition: ${composition}`);
  assert(!['핑크', '그린', '네이비', '블랙'].some(color => composition.includes(color)), 'Unselected options in composition');
  checks.push('Only the two selected colors and 1/3-unit bundles appear in sale composition');
  await layout(1440, 'registration-desktop');
  await layout(390, 'registration-mobile');
  await layout(320, 'registration-narrow');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false });
  await click(`document.querySelector('input[aria-label="화이트 포함"]')`);
  await until(`document.querySelector('.pv-head').innerText.includes('현재 등록 입력 반영') && !${compositionText}.includes('화이트')`, 'option removal updates preview');
  checks.push('Removing an option updates the rendered preview');
  await Promise.allSettled([...responseTasks]);
  assert(previewDigests.size >= 3, `Expected changed preview digests, got ${previewDigests.size}`);
  checks.push('Changing edited content and sale composition changes preview digests');
  assert.equal(requests.filter(r => r.method === 'POST' && r.url === `${origin}/api/v2/register`).length, 0);
  const external = requests.filter(r => /^https?:/.test(r.url) && !r.url.startsWith(origin + '/'));
  assert.deepEqual(external, []);
  assert.deepEqual(exceptions, []);
  assert.deepEqual(badResponses, []);
  const report = { checkedAt: new Date().toISOString(), environment: 'Vite mock mode; actual Svelte components and shared HTML renderer; in-memory fixture data', checks, checkCount: checks.length, uniquePreviewDigests: previewDigests.size, runtimeExceptions: exceptions, badResponses, externalRequests: external, finalRegistrationRequests: 0, captures: ['editor-desktop', 'editor-mobile', 'editor-narrow', 'registration-desktop', 'registration-mobile', 'registration-narrow'] };
  await writeFile(`${out}/verification.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  ws.close();
}
