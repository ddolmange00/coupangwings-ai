/* Standalone design fixtures. No operational API, network fetch, or persistence. */
"use strict";
const Lab = (() => {
  const icons = { search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>', explore:'<circle cx="12" cy="12" r="9"/><path d="m16 8-3 5-5 3 3-5z"/>', sku:'<path d="m3 7 9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10M7 5l10 4"/>', edit:'<path d="M13 5H5v16h14v-8M11 13l8-10 3 3-8 10-4 1z"/>', arrow:'<path d="m8 4 8 8-8 8"/>', back:'<path d="m14 4-8 8 8 8"/>', check:'<path d="m4 12 5 5L20 6"/>', more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>', trash:'<path d="M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>', clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>', filter:'<path d="M3 6h18M6 12h12M9 18h6"/>', plus:'<path d="M12 4v16M4 12h16"/>' };
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.sku}</svg>`;
  const escape = value => String(value).replace(/[&<>"']/g, x => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
  const money = n => n == null || !Number.isFinite(n) ? '미확인' : `${Math.round(n).toLocaleString('ko-KR')}원`;
  function drawing(kind='box') {
    return `<svg viewBox="0 0 180 140" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M27 48 87 24l64 24-61 25z" fill="currentColor" fill-opacity=".08"/><path d="m27 48 6 61 57 19 56-20 5-60M90 73v55M47 62l3 37M65 68l2 38M112 67l-2 38M133 60l-3 39"/><path d="m28 46 59-24 65 25M53 38l59 24"/>${kind==='stack'?'<path d="M34 14 87 3l52 12M20 121l70 18 68-17"/>':''}${kind==='dimension'?'<path d="M12 48v60M7 48h10M7 108h10M32 134h112" stroke-dasharray="3 3"/>':''}</svg>`;
  }
  function shell(page,title){
    const links=[['explore','소싱 탐색'],['sku','SKU 분석'],['editor','검수·편집']];
    document.getElementById('chrome').innerHTML=`<a class="skip" href="#main">본문으로</a><div class="lab-ribbon"><span><b>디자인 목업</b>예시 데이터 · 운영 연결 없음<span class="ribbon-secondary"> · 저장·삭제는 새로고침 시 초기화</span></span><a href="index.html">시안 모아보기</a></div><div class="frame"><aside class="rail"><div class="brand"><span class="brand-mark">k</span>kaibra</div><nav aria-label="목업 화면">${links.map(([p,t])=>`<a href="${p}.html" ${p===page?'aria-current="page"':''}>${icon(p==='editor'?'edit':p)}${t}</a>`).join('')}</nav><div class="rail-foot"><span class="fine">데스크 디자인 검토실</span><button class="theme-button" data-theme-toggle>다크 모드</button><a class="fine" href="SCREENS.md">화면 명세·참조</a></div></aside><div class="workspace"><header class="topbar"><div class="topbar-title">${title}<span>/ 예시 작업공간</span></div><div class="topbar-tools"><label class="state-control">강조색<select id="accent-select" aria-label="목업 강조색"><option value="plum">현행 자두 보라</option><option value="teal">청록 비교안</option></select></label><button class="button quiet tiny" data-theme-toggle>다크 모드</button></div></header><main class="page" id="main" tabindex="-1"></main></div></div><div id="toast" class="toast" role="status" hidden></div><dialog id="info-dialog" class="dialog" aria-labelledby="info-title"><h2 id="info-title"></h2><div id="info-content"></div><div class="actions"><button class="button primary" id="info-close">닫기</button></div></dialog>`;
    document.querySelectorAll('[data-theme-toggle]').forEach(b=>b.addEventListener('click',()=>{
      const dark=document.documentElement.dataset.theme!=='dark';
      document.documentElement.dataset.theme=dark?'dark':'light';
      document.querySelectorAll('[data-theme-toggle]').forEach(x=>x.textContent=dark?'라이트 모드':'다크 모드');
    }));
    document.getElementById('accent-select').addEventListener('change',e=>document.documentElement.dataset.accent=e.target.value);
    document.getElementById('info-close').addEventListener('click',()=>document.getElementById('info-dialog').close());
  }
  let toastTimer;
  function toast(text){clearTimeout(toastTimer);const el=document.getElementById('toast');el.textContent=text;el.hidden=false;toastTimer=setTimeout(()=>el.hidden=true,5500);}
  function info(title,html){document.getElementById('info-title').textContent=title;document.getElementById('info-content').innerHTML=html;document.getElementById('info-dialog').showModal();}
  function tabs(root,callback){
    const buttons=[...root.querySelectorAll('[role=tab]')];
    const activate=button=>{buttons.forEach(b=>{const active=b===button;b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;const panel=document.getElementById(b.getAttribute('aria-controls'));if(panel)panel.hidden=!active;});callback?.(button.dataset.tab);};
    buttons.forEach((button,i)=>{button.addEventListener('click',()=>activate(button));button.addEventListener('keydown',event=>{let n;if(event.key==='ArrowRight')n=(i+1)%buttons.length;if(event.key==='ArrowLeft')n=(i-1+buttons.length)%buttons.length;if(event.key==='Home')n=0;if(event.key==='End')n=buttons.length-1;if(n!==undefined){event.preventDefault();buttons[n].focus();activate(buttons[n]);}});});
    return activate;
  }
  function shortcutSearch(input){document.addEventListener('keydown',e=>{if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)&&!e.target.isContentEditable){e.preventDefault();input.focus();}});}
  function stateOptions(){return '<option value="ready">정상</option><option value="loading">로딩</option><option value="partial">일부 누락</option><option value="empty">결과 0건</option><option value="error">조회 오류</option><option value="offline">오프라인</option><option value="forbidden">권한 없음</option>';}
  return {icon,escape,money,drawing,shell,toast,info,tabs,shortcutSearch,stateOptions};
})();
